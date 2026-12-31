/* ============================================================
   Ariel AI Hub — search engine (runs in the browser, no server)
   Reads search-index.json (built by tools/build_search_index.py)
   and ranks its chunks with BM25, tuned for Hebrew:
     · normalisation: niqqud, geresh/gershayim, final letters
     · prefixes: ו ה ב ל מ ש כ (up to two) are tried off the front
     · plural suffixes: ים / ות
     · synonyms: Hebrew ↔ English names of the same thing
     · prefix match on the word being typed, typo tolerance on Latin words
   The same file runs in Node for the test set (tools/search-eval.mjs).
   Author: Reuven Kazorer (ראובן קזורר)
   ============================================================ */
(function (root) {
  'use strict';

  const FINALS = { 'ך': 'כ', 'ם': 'מ', 'ן': 'נ', 'ף': 'פ', 'ץ': 'צ' };
  const PREFIX = 'והבלמשכ';
  let STOP;  // filled after norm() exists
  const STOP_WORDS = ['של', 'את', 'על', 'עם', 'זה', 'זו', 'הוא', 'היא', 'אם', 'או', 'גם', 'כל', 'לא', 'יש', 'אין',
    'מה', 'איך', 'כמה', 'למה', 'מי', 'אני', 'אנחנו', 'אתם', 'הם', 'כי', 'רק', 'עוד', 'אז', 'כך', 'שלא', 'אל', 'בין',
    'לפי', 'אחרי', 'לפני', 'כדי', 'אבל', 'the', 'a', 'an', 'to', 'of', 'and', 'or', 'in', 'on', 'for', 'is', 'how', 'what'];

  /* Each line is one concept: every term on it finds the others.
     Multi-word entries are matched as a phrase in the query. */
  const SYNONYMS = [
    ['power bi', 'פאוור בי', 'פאואר בי', 'פאוור ביאי', 'פאואר ביאי', 'פאוורבי', 'pbi'],
    ['סוכן', 'agent', 'agents', 'סוכנים'],
    ['סקיל', 'skill', 'skills', 'סקילים', 'מיומנות'],
    ['גיטהאב', 'github', 'גיט', 'git', 'גיטהב'],
    ['התקנה', 'install', 'להתקין', 'מתקינים', 'התקנת', 'מתקין', 'installation'],
    ['אבטחה', 'security', 'מאובטח', 'פרצה', 'פרצות', 'סודות'],
    ['מצגת', 'deck', 'שקפים', 'שקף', 'slides', 'presentation'],
    ['דשבורד', 'dashboard', 'דשבורדים', 'לוח מחוונים'],
    ['ויזואל', 'visual', 'ויזואלים', 'visuals', 'גרף', 'תרשים'],
    ['קלוד', 'claude'],
    ['mcp', 'אם סי פי', 'אמסיפי'],
    ['דוח', 'report', 'reports', 'דוחות', 'דו"ח'],
    ['ענף', 'branch', 'בראנץ', 'ענפים'],
    ['pull request', 'pr', 'בקשת משיכה', 'פול ריקווסט'],
    ['vs code', 'vscode', 'וי אס קוד', 'visual studio code'],
    ['dax', 'דקס', 'נוסחה', 'מדד', 'measure'],
    ['הקשר', 'context', 'קונטקסט'],
    ['סורק', 'scanner', 'סריקה', 'סקירה', 'review', 'reviewer'],
    ['תבנית', 'template', 'טמפלייט'],
    ['שימור ידע', 'תיעוד', 'תיק תיעוד', 'documentation'],
    ['skillspector', 'סקילספקטור', 'סקיל ספקטור', 'סקילספקטר'],
    ['נוהל', 'נהלים', 'נהלי', 'procedure'],
    ['ניקוד', 'ציון', 'score'],
    ['מנהלים', 'הנהלה', 'מנהל', 'management'],
    ['עדכון', 'עדכונים', 'חדש', 'חדשות', 'update', 'updates'],
    ['אדמין', 'admin', 'הרשאות מנהל', 'administrator'],
    ['node', 'nodejs', 'נוד'],
    ['ריפו', 'repo', 'repository', 'מאגר'],
    ['וידאו', 'סרטון', 'סרטונים', 'video', 'דמו', 'demo'],
  ];

  function norm(s) {
    return String(s || '')
      .toLowerCase()
      .replace(/[\u0591-\u05C7]/g, '')            // niqqud and cantillation
      .replace(/[״"׳'`’‘]/g, '')                    // gershayim/geresh/quotes vanish: דו"ח → דוח
      .replace(/[ךםןףץ]/g, c => FINALS[c])
      .replace(/[^0-9a-z\u05D0-\u05EA]+/g, ' ')
      .trim();
  }
  const tokens = s => norm(s).split(' ').filter(Boolean);
  STOP = new Set(STOP_WORDS.map(norm));     // stored normalised: איך → איכ
  const isHeb = w => /[\u05D0-\u05EA]/.test(w);

  /* Hebrew surface forms → candidate stems. The word itself always comes first. */
  function variants(w) {
    const out = [w];
    if (!isHeb(w)) {
      if (w.length > 4 && w.endsWith('s')) out.push(w.slice(0, -1));
      return out;
    }
    const bases = [w];
    for (let i = 0; i < 2; i++) {
      const b = bases[bases.length - 1];
      if (b.length > 3 && PREFIX.includes(b[0])) bases.push(b.slice(1)); else break;
    }
    for (const b of bases) {
      if (b !== w) out.push(b);
      if (b.length > 4 && (b.endsWith('ימ') || b.endsWith('ות'))) out.push(b.slice(0, -2));
      if (b.length > 3 && b.endsWith('ה')) out.push(b.slice(0, -1));
    }
    return [...new Set(out)];
  }

  function lev1(a, b) {          // edit distance ≤ 1 ?
    if (Math.abs(a.length - b.length) > 1) return false;
    let i = 0, j = 0, d = 0;
    while (i < a.length && j < b.length) {
      if (a[i] === b[j]) { i++; j++; continue; }
      if (++d > 1) return false;
      if (a.length > b.length) i++; else if (b.length > a.length) j++; else { i++; j++; }
    }
    return d + (a.length - i) + (b.length - j) <= 1;
  }
  function swap1(a, b) {         // the same letters with two neighbours swapped ("אבתחה" ↔ "אבטחה" is lev1; "פאוור" ↔ "פואור" is this)
    if (a.length !== b.length) return false;
    let k = 0; while (k < a.length && a[k] === b[k]) k++;
    return k < a.length - 1 && a[k] === b[k + 1] && a[k + 1] === b[k] && a.slice(k + 2) === b.slice(k + 2);
  }

  const SYN = new Map();         // normalised term → list of normalised phrases (each a token array)
  const SYN_PHRASES = [];        // multi-token synonyms to find inside a query
  for (const line of SYNONYMS) {
    const group = line.map(tokens).filter(t => t.length);
    for (const g of group) {
      if (g.length > 1) SYN_PHRASES.push({ g, group });
      else SYN.set(g[0], group);
    }
  }

  function build(data) {
    const docs = data.docs;
    const post = new Map();      // stem → Map(docIndex → weighted tf)
    const lens = new Float32Array(docs.length);
    docs.forEach((d, i) => {
      const page = data.pages[d.p] || {};
      const fields = [[d.t, 1], [d.h, 3], [page.title, d.card ? 3 : 1.2]];
      let len = 0;
      for (const [text, w] of fields) {
        for (const tk of tokens(text)) {
          if (STOP.has(tk)) continue;
          len += 1;
          for (const [k, v] of variants(tk).entries()) {
            const vw = k === 0 ? w : w * 0.85;
            let m = post.get(v); if (!m) post.set(v, m = new Map());
            m.set(i, (m.get(i) || 0) + vw);
          }
        }
      }
      lens[i] = len;
    });
    const avg = lens.reduce((a, b) => a + b, 0) / Math.max(1, docs.length);
    const vocab = [...post.keys()].sort();
    return { data, docs, post, lens, avg, vocab, N: docs.length };
  }

  /* query → list of { alts: [ [stem, weight], ... ], raw } — one group per concept */
  function parse(ix, q, live) {
    let toks = tokens(q).filter(t => !STOP.has(t) || tokens(q).length === 1);
    const groups = [];
    // multi-word synonyms first ("power bi", "pull request")
    for (const { g, group } of SYN_PHRASES) {
      for (let i = 0; i + g.length <= toks.length; i++) {
        // the first word may carry a prefix: "בוי אס קוד" = ב + "וי אס קוד"
        if (g.every((x, k) => k === 0 ? withPrefix(toks[i], x) : toks[i + k] === x)) {
          groups.push({ raw: g.join(' '), alts: synAlts(group, g), phrase: true });
          toks = toks.slice(0, i).concat(toks.slice(i + g.length));
          break;
        }
      }
    }
    toks.forEach((tk, idx) => {
      const alts = new Map();
      const add = (s, w) => { if (s && (alts.get(s) || 0) < w) alts.set(s, w); };
      variants(tk).forEach((v, k) => add(v, k === 0 ? 1 : 0.8));
      for (const v of variants(tk)) {
        const group = SYN.get(v);
        if (group) synAlts(group, [v]).forEach(([s, w]) => add(s, w));
      }
      const last = live && idx === toks.length - 1;
      if (last && tk.length >= 2) {            // the word being typed: prefix match
        let lo = 0, hi = ix.vocab.length;
        while (lo < hi) { const m = (lo + hi) >> 1; if (ix.vocab[m] < tk) lo = m + 1; else hi = m; }
        for (let k = lo, n = 0; k < ix.vocab.length && ix.vocab[k].startsWith(tk) && n < 40; k++, n++) add(ix.vocab[k], 0.7);
      }
      groups.push({ raw: tk, alts: [...alts] });
    });
    return groups;
  }
  /* ---- spelling: a word the site never uses (and no synonym knows) is probably a typo.
     It is replaced by the site's word one edit away, or with two neighbouring letters
     swapped, when there are at most 3 such words (more = a guess). The corrected text is
     what gets searched AND embedded, since bge-m3 is thrown off by typos too
     ("גיטהב פול ריקוסט": cosine 0.31 before, measured 31.12.2026). ---- */
  const FINAL_OF = { 'כ': 'ך', 'מ': 'ם', 'נ': 'ן', 'פ': 'ף', 'צ': 'ץ' };
  const SYN_WORDS = new Set(SYNONYMS.flat().flatMap(tokens));
  function nearWords(ix, tk) {
    const heb = isHeb(tk), out = [];
    for (const v of ix.pool) {
      if (isHeb(v) !== heb || v.length < 4 || Math.abs(v.length - tk.length) > 1) continue;
      if (lev1(tk, v) || swap1(tk, v)) out.push(v);
    }
    return out;
  }
  function correct(ix, q, opts = {}) {
    // corrections go only toward the site's topic words: page titles, descriptions, section
    // headings and the synonym list. Body text holds everyday words, and a typo "fixed" into
    // one of those is a different question ("לעוגת" → "לעומת").
    if (!ix.pool) {
      const topic = new Set(SYN_WORDS);
      for (const pg of Object.values(ix.data.pages)) for (const t of tokens((pg.title || '') + ' ' + (pg.desc || ''))) topic.add(t);
      for (const d of ix.docs) for (const t of tokens(d.h)) topic.add(t);
      ix.pool = [...topic].filter(t => !STOP.has(t));
    }
    const words = String(q || '').split(/(\s+)/), fixed = [];
    let lastWord = -1; words.forEach((w, k) => { if (/\S/.test(w)) lastWord = k; });
    const out = words.map((raw, k) => {
      if (!/\S/.test(raw) || (opts.live && k === lastWord)) return raw;
      const m = raw.match(/^([^\p{L}\p{N}]*)(.*?)([^\p{L}\p{N}]*)$/u);
      const tks = tokens(m[2]); if (tks.length !== 1) return raw;
      const tk = tks[0];
      // Hebrew from 5 letters: a 4-letter Hebrew word has too many real neighbours ("אביב" → "סביב")
      if (tk.length < (isHeb(tk) ? 5 : 4) || STOP.has(tk) || variants(tk).some(v => ix.post.has(v) || SYN_WORDS.has(v))) return raw;
      // try the word as is, then without one prefix letter (ב/ה/ל/…), which goes back in front
      for (const [pre, core] of [['', tk], ...(isHeb(tk) && PREFIX.includes(tk[0]) ? [[tk[0], tk.slice(1)]] : [])]) {
        if (core.length < (isHeb(core) ? 5 : 4)) continue;
        const near = nearWords(ix, core);
        if (!near.length || near.length > 3) continue;
        const best = near.sort((a, b) => ((ix.post.get(b) || { size: 0 }).size) - ((ix.post.get(a) || { size: 0 }).size))[0];
        let disp = pre + best;
        if (isHeb(disp) && FINAL_OF[disp[disp.length - 1]]) disp = disp.slice(0, -1) + FINAL_OF[disp[disp.length - 1]];
        fixed.push([m[2], disp]);
        return m[1] + disp + m[3];
      }
      return raw;
    });
    return { text: out.join(''), fixed };
  }

  function withPrefix(tok, x) {   // tok is x, or x behind one or two prefix letters
    if (tok === x) return true;
    for (let n = 1; n <= 2; n++) {
      if (tok.length === x.length + n && tok.endsWith(x) && [...tok.slice(0, n)].every(c => PREFIX.includes(c))) return true;
    }
    return false;
  }
  function synAlts(group, self) {
    const out = [];
    for (const g of group) {
      const w = g.join(' ') === self.join(' ') ? 1 : 0.8;
      if (g.length === 1) variants(g[0]).forEach((v, k) => out.push([v, k === 0 ? w : w * 0.8]));
      else g.forEach(x => out.push([x, w * 0.6]));     // a phrase synonym: each word counts a little
    }
    return out;
  }

  function search(ix, q, opts = {}) {
    const live = opts.live !== false;
    if (opts.correct !== false) q = correct(ix, q, { live }).text;
    const groups = parse(ix, q, live);
    if (!groups.length && !opts.qvec) return [];
    const k1 = 1.2, b = 0.75;
    const scores = new Map(), hits = new Map();
    groups.forEach((g, gi) => {
      const best = new Map();                    // per doc, best-scoring alternative of this concept
      for (const [stem, w] of g.alts) {
        const m = ix.post.get(stem); if (!m) continue;
        const idf = Math.log(1 + (ix.N - m.size + 0.5) / (m.size + 0.5));
        for (const [i, tf] of m) {
          const s = w * idf * (tf * (k1 + 1)) / (tf + k1 * (1 - b + b * ix.lens[i] / ix.avg));
          if (s > (best.get(i) || 0)) best.set(i, s);
        }
      }
      for (const [i, s] of best) {
        scores.set(i, (scores.get(i) || 0) + s);
        hits.set(i, (hits.get(i) || 0) | (1 << gi));
      }
    });
    const full = (1 << groups.length) - 1;
    const nq = norm(q);
    const ranked = [...scores].map(([i, s]) => {
      const d = ix.docs[i];
      const covered = popcount(hits.get(i));
      s *= 0.5 + 0.5 * (covered / groups.length) ** 2;      // all concepts present beats one repeated
      if (hits.get(i) === full && groups.length > 1) s *= 1.25;
      const phrase = nq.length > 3 && norm(d.t + ' ' + d.h).includes(nq);
      if (phrase) s *= 1.4;                                                 // exact phrase
      if (d.card) s *= 1.15;                                                // the page itself, when it ties a section
      return { i, s, d, phrase, lex: s };
    }).sort((a, b) => b.s - a.s);
    const fusedList = opts.qvec && ix.vec ? fuse(ix, ranked, opts.qvec, opts) : ranked;

    // at most `perPage` hits per page, so one long guide does not take every row
    const perPage = opts.perPage || 3, limit = opts.limit || 12, seen = new Map(), out = [];
    for (const r of fusedList) {
      const n = seen.get(r.d.p) || 0;
      if (n >= perPage) continue;
      seen.set(r.d.p, n + 1);
      out.push({ ...r.d, score: r.s, cos: r.cos, lex: r.lex, nq: Math.max(1, groups.length), page: ix.data.pages[r.d.p], terms: termSet(groups) });
      if (out.length >= limit) break;
    }
    return out;
  }
  /* ---- meaning: chunk vectors (bge-m3 on Workers AI) ----
     search-vectors.bin: int8, one row of `dim` per doc, each row unit length × 127.
     The query vector comes from the Worker as floats. */
  function attachVectors(ix, buf) {
    const head = new DataView(buf, 0, 16);
    if (head.getUint32(0, true) !== 0x48564543) throw new Error('not a hub vector file');   // "CEVH"
    const n = head.getUint32(4, true), dim = head.getUint32(8, true);
    if (n !== ix.N) throw new Error(`vectors (${n}) do not match the index (${ix.N})`);
    ix.vec = { n, dim, data: new Int8Array(buf, 16, n * dim) };
    return ix;
  }
  function cosines(ix, qvec) {
    const { n, dim, data } = ix.vec;
    let qn = 0; for (let k = 0; k < dim; k++) qn += qvec[k] * qvec[k];
    qn = Math.sqrt(qn) * 127 || 1;
    const out = new Float32Array(n);
    for (let i = 0, o = 0; i < n; i++, o += dim) {
      let dot = 0; for (let k = 0; k < dim; k++) dot += data[o + k] * qvec[k];
      out[i] = dot / qn;
    }
    return out;
  }
  /* Reciprocal-rank fusion of the word ranking and the meaning ranking.
     A chunk enters on meaning alone only when it is close to the best match
     and above an absolute floor, so a question the site cannot answer stays quiet. */
  function fuse(ix, lexRanked, qvec, opts) {
    const cos = cosines(ix, qvec);
    // tuned on tools/search-eval.mjs (31.12.2026): meaning weighs 0.6 of words
    const K = opts.rrfK || 10, wL = opts.wLex ?? 1, wS = opts.wSem ?? 0.6;
    const floor = opts.semFloor ?? 0.5, band = opts.semBand ?? 0.12;
    let best = 0; for (const c of cos) if (c > best) best = c;
    const sem = [...cos.keys()].filter(i => cos[i] >= floor && cos[i] >= best - band).sort((a, b) => cos[b] - cos[a]);
    const score = new Map();
    // the exact words of the question, in order, outweigh a near meaning (names like "HTML Content")
    const lex = new Map(lexRanked.map(r => [r.i, r.lex]));
    lexRanked.forEach((r, rank) => score.set(r.i, wL / (K + rank) + (r.phrase ? wL / K : 0)));
    sem.forEach((i, rank) => score.set(i, (score.get(i) || 0) + wS / (K + rank)));
    return [...score].map(([i, s]) => ({ i, s, d: ix.docs[i], cos: cos[i], lex: lex.get(i) || 0 })).sort((a, b) => b.s - a.s);
  }

  const popcount = n => { let c = 0; while (n) { c += n & 1; n >>= 1; } return c; };
  const termSet = groups => new Set(groups.flatMap(g => g.alts.filter(([, w]) => w >= 0.6).map(([s]) => s)));

  /* Snippet: the window of the chunk with the most matched words, with <mark>. */
  function snippet(text, terms, width = 26) {
    const words = String(text || '').split(/\s+/).filter(Boolean);
    const hit = words.map(w => tokens(w).some(t => variants(t).some(v => terms.has(v))));
    let best = 0, bestAt = 0;
    for (let i = 0; i < words.length; i++) {
      let c = 0; for (let k = i; k < Math.min(words.length, i + width); k++) c += hit[k];
      if (c > best) { best = c; bestAt = i; }
    }
    const from = Math.max(0, bestAt - 4), to = Math.min(words.length, from + width);
    const esc = s => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    const body = words.slice(from, to).map((w, k) => hit[from + k] ? `<mark>${esc(w)}</mark>` : esc(w)).join(' ');
    return (from > 0 ? '… ' : '') + body + (to < words.length ? ' …' : '');
  }
  const highlight = (text, terms) => snippet(text, terms, 1e6);

  /* Is this hit worth showing? Words that match well for each idea in the question,
     or a meaning close enough. Set on tools/search-eval.mjs (31.12.2026): questions the
     site cannot answer reached 1.6 words-per-idea and 0.41 meaning at most. */
  const strong = r => r.cos === undefined
    ? (r.lex || 0) / (r.nq || 1) >= 1        // words only (Worker unreachable): stay lenient
    : (r.lex || 0) / (r.nq || 1) >= 2.5 || r.cos >= 0.45;

  const api = { strong, build, search, correct, snippet, highlight, norm, tokens, variants, attachVectors, cosines };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.HubSearch = api;
})(typeof window !== 'undefined' ? window : globalThis);
