/* ============================================================
   Ariel AI Hub — who writes the answer, and how few tokens it costs

   Order (Ruby, 1.1.2027: "Cloudflare first, the API as a backup"):
     1. Workers AI (free daily allocation of 10,000 neurons, about 100 answers)
     2. the external API (OpenAI-compatible /chat/completions), inside a monthly
        token budget, only when Workers AI is out of quota or fails
     3. nothing: the caller shows the nearest pages instead of a written answer

   Saving tokens:
     - the caller answers without any model where it can (greetings, verified answers,
       questions back) and keeps written answers in a cache (cache.js below)
     - once Workers AI reports its daily quota spent, it is not asked again until the
       quota resets (00:00 UTC), so no call is wasted on a known "no"
     - the external API gets a shorter prompt: 4 passages of up to 500 characters,
       the last two turns only, and at most 350 output tokens
     - the API budget is kept in KV per month and per day: never above
       LLM_API_MONTHLY tokens a month (default 1,000,000; it stops at 95%),
       and never more than twice an even daily share, so one busy day cannot spend the month

   Settings (wrangler.toml [vars] + one secret):
     LLM_API_URL      base URL, e.g. https://api.groq.com/openai/v1
     LLM_API_MODEL    model name at that provider
     LLM_API_MONTHLY  monthly token budget (default 1000000)
     LLM_API_KEY      secret: wrangler secret put LLM_API_KEY  (never in the repo)
     USAGE            KV namespace binding: the budget counters and the answer cache
   Without LLM_API_URL, LLM_API_KEY or USAGE the API is simply not used.
   Author: Reuven Kazorer (ראובן קזורר)
   ============================================================ */

export const isQuota = e => /4006|neurons|allocation|quota/i.test(String(e && (e.message || e)));

const API_DEADLINE_MS = 15000;
const API_MAX_OUT = 350;
const BUDGET_STOP = 0.95;

let cfDownUntil = 0;           // per isolate; KV carries it across isolates
const nextUtcMidnight = () => { const d = new Date(); d.setUTCHours(24, 0, 0, 0); return d.getTime(); };
const month = () => new Date().toISOString().slice(0, 7);
const day = () => new Date().toISOString().slice(0, 10);

export async function cfIsDown(env) {
  if (Date.now() < cfDownUntil) return true;
  if (!env.USAGE) return false;
  const until = +(await env.USAGE.get('cf-down')) || 0;
  if (Date.now() < until) { cfDownUntil = until; return true; }
  return false;
}
export async function markCfDown(env, ctx) {
  cfDownUntil = nextUtcMidnight();
  if (env.USAGE) {
    const ttl = Math.max(60, Math.ceil((cfDownUntil - Date.now()) / 1000));
    const p = env.USAGE.put('cf-down', String(cfDownUntil), { expirationTtl: ttl });
    ctx && ctx.waitUntil ? ctx.waitUntil(p) : await p;
  }
}

export const apiReady = env => !!(env.LLM_API_URL && env.LLM_API_KEY && env.LLM_API_MODEL && env.USAGE);

export async function budget(env) {
  const limit = +env.LLM_API_MONTHLY || 1_000_000;
  const [m, d] = await Promise.all([env.USAGE.get('api:' + month()), env.USAGE.get('api:' + day())]);
  const usedMonth = +m || 0, usedDay = +d || 0;
  const daysInMonth = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() + 1, 0)).getUTCDate();
  const dayCap = Math.round(2 * limit / daysInMonth);
  return { limit, usedMonth, usedDay, dayCap, left: Math.min(limit * BUDGET_STOP - usedMonth, dayCap - usedDay) };
}
async function spend(env, tokens) {
  // read-add-write: KV is not atomic, so two answers in the same second can both count from
  // the same number. At this site's traffic the error is a few hundred tokens a month.
  const km = 'api:' + month(), kd = 'api:' + day();
  const [m, d] = await Promise.all([env.USAGE.get(km), env.USAGE.get(kd)]);
  await Promise.all([
    env.USAGE.put(km, String((+m || 0) + tokens), { expirationTtl: 60 * 60 * 24 * 40 }),
    env.USAGE.put(kd, String((+d || 0) + tokens), { expirationTtl: 60 * 60 * 24 * 3 }),
  ]);
}

// rough size in tokens for Hebrew and English text: about 2.5 characters a token
const estTokens = s => Math.ceil(String(s).length / 2.5);

async function callApi(env, messages, maxTokens) {
  const base = String(env.LLM_API_URL).replace(/\/+$/, '');
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), API_DEADLINE_MS);
  try {
    const r = await fetch(base + '/chat/completions', {
      method: 'POST', signal: ctl.signal,
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + env.LLM_API_KEY },
      body: JSON.stringify({ model: env.LLM_API_MODEL, messages, max_tokens: maxTokens, temperature: 0.2 }),
    });
    if (!r.ok) throw new Error('api ' + r.status);
    const j = await r.json();
    const text = String(j.choices?.[0]?.message?.content ?? '').trim();
    const u = j.usage || {};
    const tokens = u.total_tokens || ((u.prompt_tokens || 0) + (u.completion_tokens || 0)) || estTokens(JSON.stringify(messages)) + estTokens(text);
    return { text, tokens };
  } finally { clearTimeout(t); }
}

/* write(env, ctx, { full, short, withDeadline, deadline })
   full:  { model, system, msgs }            the Workers AI request, as before
   short: { system, msgs }                   the compact request for the external API
   → { text, via: 'cf'|'api', tokens? }  or  { text: null, reason: 'quota'|'budget'|'error'|'timeout' } */
export async function write(env, ctx, { full, short, withDeadline, deadline }) {
  let reason = 'error';
  if (!(await cfIsDown(env))) {
    try {
      const out = await withDeadline(env.AI.run(full.model, { messages: [{ role: 'system', content: full.system }, ...full.msgs], max_tokens: 700, temperature: 0.2 }), deadline);
      const text = String(out.response ?? out.choices?.[0]?.message?.content ?? out.output_text ?? '').trim();
      return { text, via: 'cf' };
    } catch (e) {
      if (isQuota(e)) { reason = 'quota'; await markCfDown(env, ctx); }
      else reason = /deadline/.test(String(e)) ? 'timeout' : 'error';
    }
  } else reason = 'quota';

  if (!apiReady(env)) return { text: null, reason };
  const messages = [{ role: 'system', content: short.system }, ...short.msgs];
  const b = await budget(env);
  if (b.left < estTokens(JSON.stringify(messages)) + API_MAX_OUT) return { text: null, reason: 'budget' };
  try {
    const { text, tokens } = await callApi(env, messages, API_MAX_OUT);
    const p = spend(env, tokens);
    ctx && ctx.waitUntil ? ctx.waitUntil(p) : await p;
    return { text, via: 'api', tokens };
  } catch (e) {
    return { text: null, reason: /abort/i.test(String(e)) ? 'timeout' : 'error' };
  }
}

/* ---- the answer cache: the same question about the same site gets the same answer ----
   Exact match only, after spelling correction and normalising; "similar" is not "same"
   (Trove ai-engineering p6 RULE 1). The key holds the index hash and the verified answers'
   hash, so a changed page or a newly approved answer is never hidden behind an old answer.
   Only single questions (no conversation before them) and found answers are kept, 7 days. */
const CACHE_TTL = 60 * 60 * 24 * 7;
export async function cacheKey(parts) {
  const data = new TextEncoder().encode(parts.join('\u0001'));
  const h = await crypto.subtle.digest('SHA-256', data);
  return 'ans:' + [...new Uint8Array(h)].slice(0, 16).map(b => b.toString(16).padStart(2, '0')).join('');
}
export async function cacheGet(env, key) {
  if (!env.USAGE || !key) return null;
  try { const v = await env.USAGE.get(key, 'json'); return v || null; } catch { return null; }
}
export function cachePut(env, ctx, key, value) {
  if (!env.USAGE || !key) return;
  const p = env.USAGE.put(key, JSON.stringify(value), { expirationTtl: CACHE_TTL }).catch(() => {});
  ctx && ctx.waitUntil ? ctx.waitUntil(p) : p;
}
