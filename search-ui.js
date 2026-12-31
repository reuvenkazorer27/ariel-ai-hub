/* ============================================================
   Ariel AI Hub — search dialog
   Opens from the rail field, the mobile top bar, Ctrl+K or "/".
   The index (search-index.json) loads on first open only.
   A result names the page and says in one line what it is (its card
   description); it does not show the matched text. Opening it lands on
   the section that matched best.
   Usage is counted without the query text (queries may hold names).
   Author: Reuven Kazorer (ראובן קזורר)
   ============================================================ */
(function () {
  'use strict';
  const dlg = document.getElementById('sx');
  const input = document.getElementById('sxInput');
  const list = document.getElementById('sxList');
  const status = document.getElementById('sxStatus');
  let ix = null, loading = null, results = [], active = -1, timer = 0, semTimer = 0;
  /* meaning search: the Worker turns the question into a vector; the site ranks
     its own chunks against search-vectors.bin. Any failure leaves word search as is. */
  let worker = '', semOn = false;
  const qvecs = new Map();      // question → vector, so retyping costs no new call

  const esc = s => String(s || '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const ico = (n, px) => `<i data-lucide="${n}" style="width:${px}px;height:${px}px"></i>`;
  const SUGGEST = ['התקנת MCP בלי Node', 'סוכן אבטחה', 'Pull Request', 'משתמש פעיל', 'ויזואל KPI', 'נוהל מפגש מנהלים'];

  function load() {
    if (ix) return Promise.resolve(ix);
    if (!loading) {
      loading = fetch('search-index.json', { cache: 'no-cache' })
        .then(r => { if (!r.ok) throw new Error(r.status); return r.json(); })
        .then(data => {
          ix = HubSearch.build(data);
          loadMeaning(data.hash);
          return ix;
        })
        .catch(err => { loading = null; throw err; });
    }
    return loading;
  }

  function loadMeaning(hash) {
    Promise.all([
      fetch('search-config.json', { cache: 'no-cache' }).then(r => r.ok ? r.json() : {}),
      fetch('search-vectors.bin?v=' + hash).then(r => { if (!r.ok) throw new Error(r.status); return r.arrayBuffer(); }),
    ]).then(([cfg, buf]) => {
      HubSearch.attachVectors(ix, buf);
      worker = (cfg.worker || '').replace(/\/$/, '');
      semOn = !!worker;
      if (semOn && input.value.trim()) askMeaning();
    }).catch(() => { semOn = false; });
  }

  function askMeaning() {
    const q = input.value.trim();
    if (!semOn || q.length < 3 || q.length > 300) return;
    if (qvecs.has(q)) { if (qvecs.get(q)) run(); return; }
    qvecs.set(q, null);
    // the meaning of the spell-corrected question: bge-m3 is thrown off by typos too
    fetch(worker + '/embed', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ q: HubSearch.correct(ix, q).text }) })
      .then(r => { if (r.status === 503) semOn = false;   // AI down or out of quota: words only, stop asking
        if (!r.ok) throw new Error(r.status); return r.json(); })
      .then(({ v }) => { qvecs.set(q, Float32Array.from(v)); if (input.value.trim() === q) run(); })
      .catch(() => { qvecs.delete(q); });
  }

  function open() {
    if (typeof closeDrawer === 'function') closeDrawer();
    if (!dlg.open) dlg.showModal();
    input.select();
    track('search/open', 'פתיחת החיפוש');
    if (!input.value) renderEmpty();
    load().then(() => { if (input.value) run(); })
      .catch(() => { status.textContent = 'לא הצלחנו לטעון את החיפוש. נסו לרענן את הדף.'; });
  }
  function close() { if (dlg.open) dlg.close(); }

  function renderEmpty() {
    results = []; active = -1;
    list.innerHTML = '';
    status.innerHTML = `<span class="sx-try">נסו:</span> ` +
      SUGGEST.map(s => `<button type="button" class="sx-chip">${esc(s)}</button>`).join('');
  }

  function run() {
    const q = input.value.trim();
    if (!q) return renderEmpty();
    if (!ix) { status.textContent = 'טוען…'; return; }
    const qvec = qvecs.get(q) || null;
    const fix = HubSearch.correct(ix, q);      // typos toward the site's own topic words
    results = HubSearch.search(ix, fix.text, { live: true, correct: false, limit: 8, perPage: 1, qvec });   // one row per page
    // point to the pages that really fit: drop the long tail far below the best match
    // and anything with weak evidence: a question the site cannot answer shows nothing
    results = results.filter(HubSearch.strong);
    if (results.length) { const top = results[0].score; results = results.filter(r => r.score >= top * (qvec ? 0.55 : 0.35)); }
    active = results.length ? 0 : -1;
    if (!results.length) {
      list.innerHTML = '';
      status.innerHTML = `לא נמצא באתר דבר על <b>${esc(fix.text)}</b>. נסו מילה אחרת, או שם הכלי.`;
      return;
    }
    status.innerHTML = (results.length === 1 ? 'דף אחד מתאים' : `${results.length} דפים מתאימים`) +
      (fix.fixed.length ? ` · חיפשתי: <b>${esc(fix.text)}</b>` : '');
    list.innerHTML = results.map((r, k) => {
      const page = r.page || {};
      return `<li role="option" id="sx-o${k}" class="sx-item" aria-selected="${k === active}" data-k="${k}">
        <span class="sx-ic">${ico(page.ic || 'file-text', 16)}</span>
        <span class="sx-body">
          <b class="sx-title">${esc(page.title)}</b>
          <span class="sx-desc">${esc(page.desc)}</span>
        </span>
        <span class="sx-tag">${esc(page.tag)}</span>
      </li>`;
    }).join('');
    input.setAttribute('aria-activedescendant', 'sx-o0');
    if (window.lucide) lucide.createIcons({ root: list });
  }

  function move(d) {
    if (!results.length) return;
    active = (active + d + results.length) % results.length;
    list.querySelectorAll('.sx-item').forEach((el, k) => el.setAttribute('aria-selected', k === active));
    const el = document.getElementById('sx-o' + active);
    input.setAttribute('aria-activedescendant', el.id);
    el.scrollIntoView({ block: 'nearest' });
  }

  function go(k) {
    const r = results[k]; if (!r) return;
    track('search/result/' + r.p, 'תוצאת חיפוש: ' + ((r.page || {}).title || r.p));
    close();
    if (r.p.startsWith('_proc')) return openProcedure((r.page || {}).title);
    const t = byId(r.p); if (!t) return;
    openTool(t, r.card ? null : { anchor: r.a, heading: r.h });
  }

  /* the chat opens the pages it links to the same way a search result does */
  window.hubOpenPage = function (l) {
    if (l.p.startsWith('_proc')) return openProcedure(l.title);
    const t = byId(l.p); if (!t) return;
    openTool(t, l.a || l.h ? { anchor: l.a, heading: l.h } : null);
  };

  /* procedures live on the home screen: scroll to the list and open that one */
  function openProcedure(title) {
    showDash();
    const li = [...document.querySelectorAll('#procList > li')].find(li => li.querySelector('h3').textContent.trim() === title);
    scrollDashTo('proc');
    if (li) {
      const d = li.querySelector('details'); if (d) d.open = true;
      flash(li);
    }
  }
  function flash(el) {
    el.classList.remove('sx-flash'); void el.offsetWidth; el.classList.add('sx-flash');
    setTimeout(() => el.classList.remove('sx-flash'), 2400);
  }

  /* called by openTool once the framed page has loaded */
  window.sxScrollFrameTo = function (frame, target) {
    let doc; try { doc = frame.contentDocument; } catch (e) { return; }
    if (!doc || !target || (target.anchor || '').startsWith('#')) return;
    let el = target.anchor ? doc.getElementById(target.anchor) : null;
    if (!el && target.heading) {
      const want = target.heading.replace(/\s+/g, ' ').trim();
      el = [...doc.querySelectorAll('h1,h2,h3,h4')].find(h => h.textContent.replace(/\s+/g, ' ').trim() === want);
    }
    if (!el) return;
    // closed <details> around the section would hide it
    for (let p = el.parentElement; p; p = p.parentElement) if (p.tagName === 'DETAILS') p.open = true;
    el.scrollIntoView({ block: 'start', behavior: 'auto' });
    el.style.transition = 'background-color 1.6s ease';
    el.style.backgroundColor = 'rgba(79,70,229,.16)';
    setTimeout(() => { el.style.backgroundColor = ''; }, 1600);
  };

  input.addEventListener('input', () => {
    clearTimeout(timer); timer = setTimeout(run, 60);                 // words: at once
    clearTimeout(semTimer); semTimer = setTimeout(askMeaning, 350);   // meaning: when typing pauses
  });
  input.addEventListener('keydown', e => {
    if (e.key === 'ArrowDown') { e.preventDefault(); move(1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); move(-1); }
    else if (e.key === 'Enter') { e.preventDefault(); go(active); }
  });
  list.addEventListener('click', e => { const li = e.target.closest('.sx-item'); if (li) go(+li.dataset.k); });
  list.addEventListener('pointermove', e => {
    const li = e.target.closest('.sx-item'); if (!li || +li.dataset.k === active) return;
    active = +li.dataset.k;
    list.querySelectorAll('.sx-item').forEach((el, k) => el.setAttribute('aria-selected', k === active));
  });
  status.addEventListener('click', e => {
    const b = e.target.closest('.sx-chip'); if (!b) return;
    input.value = b.textContent; input.focus(); load().then(() => { run(); askMeaning(); });
  });
  dlg.addEventListener('click', e => { if (e.target === dlg) close(); });   // backdrop
  document.getElementById('sxClose').addEventListener('click', close);
  document.querySelectorAll('[data-open-search]').forEach(b => b.addEventListener('click', open));
  document.addEventListener('keydown', e => {
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName) || document.activeElement.isContentEditable;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); open(); }
    else if (e.key === '/' && !typing && !dlg.open) { e.preventDefault(); open(); }
  });
  // warm the index when the pointer heads for the search field
  document.querySelectorAll('[data-open-search]').forEach(b => b.addEventListener('pointerenter', () => load().catch(() => {}), { once: true }));
})();
