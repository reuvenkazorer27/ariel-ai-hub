/* ============================================================
   Ariel AI Hub — site chat (the floating "שאלו את ה-Hub" bubble)
   Sends the conversation to the hub-search Worker (/chat), which answers
   only from the site and returns the pages it used. Questions stay in this
   tab's memory only: nothing is stored, and usage counting never sends text.
   Author: Reuven Kazorer (ראובן קזורר)
   ============================================================ */
(function () {
  // the "something else" chip of a question back. Its style lives here, not in index.html:
  // index.html feeds the search index, and a style change there should not force a rebuild
  const st = document.createElement('style');
  st.textContent = '.ch-other{all:unset;box-sizing:border-box;cursor:pointer;align-self:flex-start;padding:6px 12px;border-radius:999px;'
    + 'font:500 13.5px/1.4 var(--font-ui);color:var(--d-body);border:1px dashed var(--d-line)}'
    + '.ch-other:hover{color:var(--d-title);border-color:rgba(255,255,255,.3)}'
    + '.ch-other:focus-visible{outline:2px solid var(--d-accent);outline-offset:1px}'
    + '.ch-other:disabled{cursor:default;opacity:.45}';
  document.head.append(st);
  const $ = id => document.getElementById(id);
  const pill = $('chOpen'), box = $('ch'), log = $('chLog'), form = $('chForm'), input = $('chInput'),
        send = $('chSend'), btnNew = $('chNew'), btnClose = $('chClose');
  if (!pill || !box) return;

  const SUGGEST = ['איך מתחברים ל-MCP של Power BI?', 'מה זה SkillSpector?', 'מה צריך להכין לפני מפגש הסוכנים?'];
  const MAX_TURNS = 6;
  let worker = null, msgs = [], busy = false, opened = false;

  const svg = (d, w = 17) => `<svg viewBox="0 0 24 24" width="${w}" height="${w}" aria-hidden="true">${d}</svg>`;
  const ICON_CHECK = '<path d="M5 12l5 5 9-10"/>';
  const ICON_PAGE = '<path d="M7 3h7l5 5v13H7z"/><path d="M14 3v5h5M10 13h6M10 17h4"/>';
  const ICON_LIST = '<path d="M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01"/>';

  function config() {
    if (!worker) worker = fetch('search-config.json', { cache: 'no-cache' }).then(r => r.json()).then(c => (c.worker || '').replace(/\/$/, '')).catch(() => '');
    return worker;
  }
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
  const toEnd = () => { log.scrollTop = log.scrollHeight; };

  function intro() {
    log.textContent = '';
    const a = el('div', 'ch-a dim');
    a.append(el('p', null, 'אפשר לשאול על המדריכים, הכלים, הנהלים והמפגשים באתר. התשובה קצרה, ובסופה הדפים שהיא נשענת עליהם.'));
    const chips = el('div', 'ch-chips');
    for (const q of SUGGEST) {
      const c = el('button', 'ch-chip', q); c.type = 'button';
      c.addEventListener('click', () => ask(q));
      chips.append(c);
    }
    a.append(chips); log.append(a);
    btnNew.hidden = true;
  }

  function open() {
    if (!opened) { opened = true; intro(); config(); }
    box.hidden = false; box.classList.remove('in'); void box.offsetWidth; box.classList.add('in');
    pill.setAttribute('aria-expanded', 'true');
    if (typeof track === 'function') track('chat/open', 'פתיחת הצ\'אט');
    setTimeout(() => input.focus(), 30);
  }
  function close(focusPill = true) {
    box.hidden = true;
    pill.setAttribute('aria-expanded', 'false');
    if (focusPill) pill.focus();
  }

  function renderAnswer(j) {
    const a = el('div', 'ch-a' + (j.found ? '' : ' dim'));
    if (j.verified) {
      const v = el('span', 'ch-ver'); v.innerHTML = svg(ICON_CHECK, 15); v.append('תשובה מאומתת'); a.append(v);
    }
    if (j.searched) a.append(el('span', 'ch-fix', 'חיפשתי: ' + j.searched));
    for (const para of String(j.answer || '').split(/\n+/).filter(Boolean)) a.append(el('p', null, para.trim()));
    for (const o of j.options || []) {          // a clarifying question: each option answers from that page
      const b = el('button', 'ch-link ch-opt'); b.type = 'button';
      const ic = el('span', 'ic'); ic.innerHTML = svg(o.p.startsWith('_proc') ? ICON_LIST : ICON_PAGE);
      const t = el('span'); t.append(el('b', null, o.title || o.p)); if (o.desc) t.append(el('small', null, o.desc));
      b.append(ic, t);
      b.addEventListener('click', () => {
        a.querySelectorAll('.ch-opt, .ch-other').forEach(x => { x.disabled = true; if (x !== b) x.classList.add('off'); });
        if (typeof track === 'function') track('chat/clarify/' + o.p + (o.focus ? '/need' : ''), 'בחירה בשאלה חוזרת: ' + (o.title || o.p));
        ask(null, o);
      });
      a.append(b);
    }
    if (j.other && (j.options || []).length) {   // none of these: write it in your own words
      const o = el('button', 'ch-other', 'משהו אחר? כתבו במילים שלכם'); o.type = 'button';
      o.addEventListener('click', () => {
        a.querySelectorAll('.ch-opt').forEach(x => { x.disabled = true; x.classList.add('off'); });
        o.disabled = true;
        input.placeholder = j.clarify === 'need' ? 'מה בדיוק צריך? למשל: איך מריצים סריקה ראשונה' : 'באיזה כלי, ומה רוצים לעשות?';
        input.focus();
        if (typeof track === 'function') track('chat/clarify/other', 'בחירה: משהו אחר');
      });
      a.append(o);
    }
    for (const l of j.links || []) {
      const b = el('button', 'ch-link'); b.type = 'button';
      const ic = el('span', 'ic'); ic.innerHTML = svg(l.p.startsWith('_proc') ? ICON_LIST : ICON_PAGE);
      const t = el('span'); t.append(el('b', null, l.title || l.p));
      const sub = l.h && l.h !== l.title ? l.h : l.desc;
      if (sub) t.append(el('small', null, sub));
      b.append(ic, t);
      b.addEventListener('click', () => {
        if (typeof track === 'function') track('chat/link/' + l.p, 'קישור מהצ\'אט: ' + (l.title || l.p));
        if (window.hubOpenPage) window.hubOpenPage(l);
        if (matchMedia('(max-width:640px)').matches) close(false);
      });
      a.append(b);
    }
    return a;
  }

  // ask(q): a new question. ask(null, page): answer the last question from that page only
  async function ask(q, page) {
    if (busy) return;
    if (page) { if (!msgs.length) return; }
    else { q = String(q || '').trim().slice(0, 600); if (!q) return; }
    if (!msgs.length) log.textContent = '';
    busy = true; send.disabled = true; btnNew.hidden = false;
    if (page) log.append(el('div', 'ch-q', page.title || page.p));
    else {
      log.querySelectorAll('.ch-opt:not(:disabled), .ch-other:not(:disabled)').forEach(x => { x.disabled = true; x.classList.add('off'); });   // a new question replaces an open choice
      input.value = ''; input.placeholder = 'שאלה על האתר'; log.append(el('div', 'ch-q', q)); msgs.push({ role: 'user', content: q });
    }
    const wait = el('div', 'ch-wait'); wait.innerHTML = '<i></i><i></i><i></i>'; wait.append(el('span', null, 'מחפש באתר…'));
    log.append(wait); toEnd();
    if (typeof track === 'function') track('chat/ask', 'שאלה בצ\'אט');

    let j;
    try {
      const url = await config();
      if (!url) throw new Error('no worker');
      const ctl = new AbortController(); const timer = setTimeout(() => ctl.abort(), 30000);
      const r = await fetch(url + '/chat', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ messages: msgs.slice(-MAX_TURNS), ...(page ? { page: page.p } : {}), ...(page && page.focus ? { focus: page.focus } : {}) }), signal: ctl.signal });
      clearTimeout(timer);
      if (r.status === 429) j = { answer: 'יותר מדי שאלות בדקה האחרונה. אפשר לנסות שוב עוד רגע.', links: [], found: false };
      else if (!r.ok) throw new Error('http ' + r.status);
      else j = await r.json();
    } catch {
      j = { answer: 'לא הצלחתי להגיע לשירות התשובות כרגע. אפשר לנסות שוב, או לחפש בחלון החיפוש (Ctrl+K).', links: [], found: false, failed: true };
    }
    wait.remove();
    // where the answer came from, for the admin dashboard: never the question itself
    const src = j.cached ? 'cache' : j.via || j.noModel || (j.verified ? 'verified' : j.clarify ? 'clarify' : j.gate ? 'gate' : j.found ? 'other' : 'none');
    if (typeof track === 'function' && !j.failed) track('chat/src/' + src, 'מקור תשובה בצ\'אט: ' + src);
    log.append(renderAnswer(j)); toEnd();
    if (j.failed) { if (!page) msgs.pop(); }
    else if (!j.clarify) msgs.push({ role: 'assistant', content: j.answer || '' });
    busy = false; send.disabled = false;
    if (!box.hidden) input.focus();
  }

  pill.addEventListener('click', open);
  btnClose.addEventListener('click', () => close());
  btnNew.addEventListener('click', () => { msgs = []; intro(); input.focus(); });
  form.addEventListener('submit', e => { e.preventDefault(); ask(input.value); });
  box.addEventListener('keydown', e => { if (e.key === 'Escape') { e.stopPropagation(); close(); } });
})();
