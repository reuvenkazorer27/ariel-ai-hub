// Test set for the site search: each question names the page that must come back.
// Run:  node site/tools/search-eval.mjs [-v]      (after build_search_index.py)
// Mix per Trove [agent-knowledge p5 R3]: names, synonyms / other language,
// spelling variants, questions worded unlike the page (PARA), and questions
// the site has no answer to (NONE).
// Two modes are measured side by side: words only, and words + meaning
// (bge-m3 vectors). Query vectors are cached in eval-query-vectors.json so the
// pre-push hook needs no network unless a question was added.
// Author: Reuven Kazorer (ראובן קזורר)
import { createRequire } from 'node:module';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { homedir } from 'node:os';

const here = dirname(fileURLToPath(import.meta.url));
const site = join(here, '..');
const S = createRequire(import.meta.url)(join(site, 'search-engine.js'));
const ix = S.build(JSON.parse(readFileSync(join(site, 'search-index.json'), 'utf8')));
const vecFile = join(site, 'search-vectors.bin');
if (existsSync(vecFile)) { const b = readFileSync(vecFile); S.attachVectors(ix, b.buffer.slice(b.byteOffset, b.byteOffset + b.length)); }
const verbose = process.argv.includes('-v');

// [question, expected page(s) separated by |, group]
const CASES = [
  // names
  ['SkillSpector', 'skillspector'],
  ['שומר הסף', 'security-agent'],
  ['Power Viz', 'power-viz'],
  ['Trove', 'ai-session'],
  ['Hindsight', 'ai-session'],
  ['MCP בלי Node', 'mcp-guide'],
  ['HTML Content', 'pbi-agent|data-ai-corner'],   // the corner has its own section on the visual (widened 31.12)
  // synonyms and the other language
  ['איך מתקינים סוכן אבטחה', 'security-agent'],
  ['security agent', 'security-agent'],
  ['פול ריקווסט', 'github-guide'],
  ['מה זה ענף בגיט', 'github-guide'],
  ['מצגת על הקשר', 'ai-session'],
  ['פאוור בי בוי אס קוד', 'power-viz'],
  ['סורק דוחות', 'scanner-guide'],
  ['ויזואל כרטיס KPI', 'html-catalog'],
  ['שימור ידע', 'knowledge-retention'],
  ['תבנית אפיון למפגש', 'meeting-brief'],
  ['הצגת הסוכנים', 'agent-prep'],
  ['להתקין בלי הרשאות אדמין', 'mcp-guide|skillspector|power-viz|security-agent'],
  ['claude data', 'claude-data'],
  // spelling variants / morphology
  ['דו"ח', 'scanner-guide|_proc|html-catalog|pbi-agent'],
  ['בדוחות', 'scanner-guide|_proc|html-catalog|pbi-agent'],
  ['skilspector', 'skillspector'],
  ['github actions', 'github-guide'],
  // procedures on the home screen
  ['מפגש מנהלים', '_proc|meeting-brief'],
  ['theme json', '_proc'],
  // weekly corner
  ['עדכון Power BI דצמבר', 'data-ai-corner'],
  ['superpowers', 'data-ai-corner'],
  // worded unlike the page: what meaning search is for
  ['איך שומרים על סודות בקוד לפני שמעלים לאוויר', 'security-agent', 'para'],
  ['לבדוק אם תוסף לסוכן בטוח לפני שמתקינים אותו', 'skillspector', 'para'],
  ['לחבר את Claude למודל הנתונים של הדוח', 'mcp-guide|claude-data|pbi-agent', 'para'],
  ['לערוך דוח בלי לפתוח את התוכנה של מיקרוסופט', 'power-viz', 'para'],
  ['לתעד מערכת שבניתי כדי שהידע לא ילך לאיבוד', 'knowledge-retention|_proc', 'para'],
  ['מה עושים כששני אנשים שינו את אותה שורה בקובץ', 'github-guide', 'para'],
  ['דוגמה לגרף עוגה עם נתונים', 'html-catalog', 'para'],
  ['למה המודל עונה טוב יותר כשנותנים לו הגדרות', 'ai-session', 'para'],
  ['מה חדש השבוע בכלי בינה מלאכותית', 'data-ai-corner', 'para'],
  ['טופס למילוי תוך כדי פגישה עם יחידה', 'meeting-brief', 'para'],
  ['שכל הדוחות ביחידה ייראו אותו דבר', '_proc', 'para'],
  ['סוכן שבונה לי עמוד דשבורד שלם לבד', 'pbi-agent', 'para'],
  ['לבדוק דוח לפני שמציגים אותו למנהלים', 'scanner-guide|_proc', 'para'],
  ['מה הצוות צריך להכין להצגה', 'agent-prep', 'para'],
  ['להחזיר גרסה קודמת של קובץ שמחקתי', 'github-guide', 'para'],
  ['איזה ויזואלים יש ב-Power BI ואיך הם נראים', 'html-catalog', 'para'],
  // spelling mistakes as people type them (group TYPO, added 31.12.2026): Hebrew and English,
  // a letter swapped, dropped or doubled, and a product name written in Hebrew letters
  ['סקילספקטור', 'skillspector', 'typo'],
  ['skilspector', 'skillspector', 'typo'],
  ['איך מתקינם את השרת של פאואר בי', 'mcp-guide', 'typo'],
  ['גיטהב פול ריקוסט', 'github-guide', 'typo'],
  ['סוכן אבתחה לפרויקט', 'security-agent', 'typo'],
  ['קטלוג ויזואלים פואר בי', 'html-catalog', 'typo'],
  ['שימור ידה ארגוני', 'knowledge-retention|_proc', 'typo'],
  ['דשבורד עם HTML contnet', 'pbi-agent|html-catalog', 'typo'],
  ['claud data', 'claude-data', 'typo'],
  ['pwer viz', 'power-viz', 'typo'],
  ['תבנית אפיון לפגשה', 'meeting-brief', 'typo'],
  ['סורק דוחת', 'scanner-guide', 'typo'],
  ['מפגש הסוכנמים הכנה', 'agent-prep', 'typo'],
  ['פינת דאטה', 'data-ai-corner', 'typo'],
  // no answer on the site: a strong hit is a false hit
  ['מתכון לעוגת שוקולד', 'NONE'],
  ['מחיר דירה בתל אביב', 'NONE'],
  ['מזג האוויר מחר בירושלים', 'NONE'],
  ['שעות פתיחה של הספרייה', 'NONE'],
];

// the dialog and the chat embed the spell-corrected question, so the test does too
const fixq = q => S.correct(ix, q).text;

/* ---- query vectors: cached int8, fetched from the Worker only when missing ---- */
const cacheFile = join(here, 'eval-query-vectors.json');
const cache = existsSync(cacheFile) ? JSON.parse(readFileSync(cacheFile, 'utf8')) : {};
async function queryVectors() {
  if (!ix.vec) return null;
  const missing = [...new Set(CASES.map(c => fixq(c[0])))].filter(q => !cache[q]);
  if (missing.length) {
    const cfg = JSON.parse(readFileSync(join(site, 'search-config.json'), 'utf8'));
    const url = (process.env.HUB_SEARCH_URL || cfg.worker).replace(/\/$/, '');
    const keyFile = join(homedir(), '.hub-search-key');
    const key = process.env.HUB_SEARCH_KEY || (existsSync(keyFile) ? readFileSync(keyFile, 'utf8').trim() : '');
    try {
      const r = await fetch(url + '/embed-batch', { method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Build-Key': key }, body: JSON.stringify({ texts: missing }) });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const { vectors } = await r.json();
      missing.forEach((q, k) => {
        const v = vectors[k], n = Math.hypot(...v) || 1;
        cache[q] = Buffer.from(Int8Array.from(v, x => Math.round(x / n * 127)).buffer).toString('base64');
      });
      writeFileSync(cacheFile, JSON.stringify(cache, null, 0));
    } catch (e) {
      console.log(`  (meaning search not measured: ${missing.length} questions have no cached vector and the Worker did not answer: ${e.message})`);
      return null;
    }
  }
  // copy out of Node's shared buffer pool before viewing the bytes as int8
  return q => { q = fixq(q); const b = Buffer.from(cache[q], 'base64'); return Float32Array.from(new Int8Array(b.buffer, b.byteOffset, b.length)); };
}

function run(label, qv) {
  const g = { core: [0, 0, 0], para: [0, 0, 0], typo: [0, 0, 0] }, none = [0, 0], fails = [];
  for (const [q, want, group = 'core'] of CASES) {
    const r = S.search(ix, q, { live: false, limit: 8, perPage: 1, qvec: qv ? qv(q) : null });
    const pages = r.filter(S.strong).map(x => x.p);   // as the dialog shows them
    if (want === 'NONE') {
      none[1]++;
      // what the dialog would show: lexical score > 6, or a meaning hit above the floor
      const strong = r.filter(S.strong);   // exactly what the dialog lets through
      if (!strong.length) none[0]++; else fails.push(`  NONE  "${q}" → ${strong.slice(0, 3).map(x => x.p).join(', ')}`);
      continue;
    }
    const ok = p => want.split('|').some(w => p === w || (w === '_proc' && /^_proc\d+$/.test(p || '')));
    const t = g[group]; t[2]++;
    if (ok(pages[0])) t[0]++; else if (verbose) fails.push(`  not-1st [${group}] "${q}" want ${want} → ${pages.slice(0, 3).join(', ')}`);
    if (pages.slice(0, 3).some(ok)) t[1]++; else fails.push(`  MISS [${group}] "${q}" want ${want} → ${pages.slice(0, 3).join(', ') || '—'}`);
  }
  console.log(`${label.padEnd(16)} core hit@1 ${g.core[0]}/${g.core[2]} hit@3 ${g.core[1]}/${g.core[2]} · reworded hit@1 ${g.para[0]}/${g.para[2]} hit@3 ${g.para[1]}/${g.para[2]} · typos hit@1 ${g.typo[0]}/${g.typo[2]} hit@3 ${g.typo[1]}/${g.typo[2]} · no-answer quiet ${none[0]}/${none[1]}`);
  if (fails.length && (verbose || label.startsWith('words + meaning') || !qv)) console.log(fails.join('\n'));
  return { g, none };
}

const qv = await queryVectors();
const lex = run('words only', null);
const shipped = qv ? run('words + meaning', qv) : lex;
// the hook's gate: every core question in the top 3, and no strong hit for a question with no answer
const pass = shipped.g.core[1] === shipped.g.core[2] && shipped.none[0] === shipped.none[1];
console.log(pass ? '\nPASS' : '\nFAIL');
process.exitCode = pass ? 0 : 1;
