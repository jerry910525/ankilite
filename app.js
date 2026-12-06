'use strict';

// AnkiLite (PWA): reads/writes AnkiDroid-compatible .apkg collections (schema 11) in the browser.
// Libraries (loaded from jsDelivr): sql.js (SQLite in WASM), fflate (zip). Rendering: render.js.

const $ = (s) => document.querySelector(s);
const view = $('#view');
const actions = $('#actions');
const titleEl = $('#title');
const R = window.AnkiRender;

const IDB_NAME = 'ankilite';
const IDB_STORE = 'collections';

const SEEDS = [
  { file: 'en-starter.apkg', key: 'ankilite-seeded-en-starter-v1', name: 'EN 入門範例（單字・文法・例句）' },
  { file: 'sample-basic.apkg', key: 'ankilite-seeded-v2', name: '英文基礎單字（中階）' },
];

let SQL = null;          // sql.js module
let route = { name: 'home' };
let openColl = null;     // { id, name, db, crt }
let currentDeck = null;  // deck id
let currentCard = null;  // card being reviewed
let showAnswer = false;

// ---------- IndexedDB (stores the collection bytes) ----------

function idb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(IDB_STORE, { keyPath: 'id' });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function tx(mode, fn) {
  const db = await idb();
  return new Promise((resolve, reject) => {
    const t = db.transaction(IDB_STORE, mode);
    const req = fn(t.objectStore(IDB_STORE));
    t.oncomplete = () => resolve(req ? req.result : undefined);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}

// ---------- SQLite helpers ----------

function query(db, sql, params = []) {
  const res = db.exec(sql, params);
  if (!res.length) return [];
  const { columns, values } = res[0];
  return values.map((row) => Object.fromEntries(columns.map((c, i) => [c, row[i]])));
}

function colInfo(db) {
  const [c] = query(db, 'SELECT crt, models, decks FROM col');
  const models = JSON.parse(c.models);
  if (!Object.keys(models).length) throw new Error('牌組裡沒有任何筆記類型');
  return { crt: c.crt, models, decks: JSON.parse(c.decks) };
}

const todayIdx = (crt) => Math.floor((Date.now() / 1000 - crt) / 86400);

// Cloze note types are not supported yet; keep their cards out of the review queue.
function clozeFilter(models) {
  const ids = Object.values(models).filter((m) => m.type === 1).map((m) => Number(m.id)).filter(Number.isFinite);
  return ids.length ? ` AND n.mid NOT IN (${ids.join(',')})` : '';
}

function deckList(db) {
  const { crt, models, decks } = colInfo(db);
  const today = todayIdx(crt);
  const cz = clozeFilter(models);
  const out = [];
  for (const [k, d] of Object.entries(decks)) {
    const id = Number(k);
    const [{ total }] = query(db, 'SELECT COUNT(*) AS total FROM cards WHERE did = ?', [id]);
    if (total === 0 && id === 1) continue; // hide the empty built-in "Default" deck
    const [{ n }] = query(db,
      `SELECT COUNT(*) AS n FROM cards c JOIN notes n ON n.id = c.nid
       WHERE c.did = ? AND ((c.queue = 2 AND c.due <= ?) OR c.queue = 0)${cz}`, [id, today]);
    out.push({ id, name: d.name, due: n });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

function nextCard(db, models, did, today) {
  const rows = query(db, `
    SELECT c.id, c.type, c.ord, c.ivl, c.factor, c.lapses, n.mid, n.flds, n.tags
    FROM cards c JOIN notes n ON n.id = c.nid
    WHERE c.did = ? AND c.queue IN (0, 2) AND (c.queue = 0 OR c.due <= ?)${clozeFilter(models)}
    ORDER BY CASE WHEN c.queue = 2 THEN 0 ELSE 1 END, c.due
    LIMIT 1`, [did, today]);
  if (!rows.length) return null;
  const r = rows[0];
  return { id: r.id, type: r.type, ord: r.ord, ivl: r.ivl, factor: r.factor, lapses: r.lapses,
           mid: r.mid, flds: String(r.flds).split('\u001f'), tags: r.tags };
}

// Simplified scheduler (no learning steps). grade: 1 again, 2 hard, 3 good, 4 easy.
function schedule(card, grade) {
  let { ivl, factor, lapses } = card;
  if (card.type === 0) {
    ivl = grade === 4 ? 4 : 1;
    factor = 2500;
  } else if (grade === 1) {
    ivl = 1; factor = Math.max(1300, factor - 200); lapses += 1;
  } else if (grade === 2) {
    ivl = Math.max(1, Math.floor(ivl * 1.2)); factor = Math.max(1300, factor - 150);
  } else if (grade === 3) {
    ivl = Math.max(ivl + 1, Math.floor((ivl * factor) / 1000));
  } else {
    ivl = Math.max(ivl + 1, Math.floor((ivl * factor) / 1000 * 1.3)); factor += 150;
  }
  return { ivl, factor, lapses };
}

function fmtIvl(d) {
  if (d < 30) return d + ' 天';
  if (d < 365) return Math.round(d / 30) + ' 個月';
  return (d / 365).toFixed(1) + ' 年';
}

function applyAnswer(db, card, grade, today) {
  const isNew = card.type === 0;
  const { ivl, factor, lapses } = schedule(card, grade);
  const now = Date.now();
  db.run(`UPDATE cards SET type = 2, queue = 2, due = ?, ivl = ?, factor = ?,
          reps = reps + 1, lapses = ?, mod = ?, usn = -1 WHERE id = ?`,
    [today + ivl, ivl, factor, lapses, Math.floor(now / 1000), card.id]);
  db.run(`INSERT INTO revlog (id, cid, usn, ease, ivl, lastIvl, factor, time, type)
          VALUES (?, ?, -1, ?, ?, ?, ?, 0, ?)`,
    [now, card.id, grade, ivl, card.ivl, factor, isNew ? 0 : 1]);
}

// Adds one note of any (non-cloze) note type, plus the cards its templates call for.
async function addNote(db, model, fields, did) {
  const now = Date.now();
  const noteId = now;
  const alphabet = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  const guid = Array.from(crypto.getRandomValues(new Uint8Array(10)), (b) => alphabet[b % 62]).join('');
  const first = R.stripHtml(fields[0]).trim();
  const d = new Uint8Array(await crypto.subtle.digest('SHA-1', new TextEncoder().encode(first)));
  const csum = d[0] * 16777216 + (d[1] << 16) + (d[2] << 8) + d[3];
  const sfld = R.stripHtml(fields[model.sortf || 0]);

  const req = model.req && model.req.length ? model.req : [[0, 'any', [0]]];
  const ords = req
    .filter(([, kind, idx]) => (kind === 'all'
      ? idx.every((i) => !R.isEmpty(fields[i]))
      : idx.some((i) => !R.isEmpty(fields[i]))))
    .map(([ord]) => ord);
  if (!ords.length) throw new Error('欄位內容不足，無法產生卡片');

  const [{ due }] = query(db, 'SELECT COALESCE(MAX(due), 0) + 1 AS due FROM cards WHERE queue = 0');
  db.run(`INSERT INTO notes (id, guid, mid, mod, usn, tags, flds, sfld, csum, flags, data)
          VALUES (?, ?, ?, ?, -1, '', ?, ?, ?, 0, '')`,
    [noteId, guid, model.id, Math.floor(now / 1000), fields.join('\u001f'), sfld, csum]);
  ords.forEach((ord, k) => {
    db.run(`INSERT INTO cards (id, nid, did, ord, mod, usn, type, queue, due, ivl, factor,
            reps, lapses, left, odue, odid, flags, data)
            VALUES (?, ?, ?, ?, ?, -1, 0, 0, ?, 0, 0, 0, 0, 0, 0, 0, 0, '')`,
      [noteId + 1 + k, noteId, did, ord, Math.floor(now / 1000), due + k]);
  });
}

// ---------- Collections storage ----------

async function persistOpen() {
  const bytes = openColl.db.export();
  await tx('readwrite', (s) => s.put({ id: openColl.id, name: openColl.name, added: openColl.added, bytes }));
}

async function openCollection(id) {
  const c = await tx('readonly', (s) => s.get(id));
  if (!c) throw new Error('找不到這個牌組');
  const db = new SQL.Database(c.bytes);
  const info = colInfo(db);
  openColl = { id: c.id, name: c.name, added: c.added || 0, db, crt: info.crt };
}

async function importFile(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const files = fflate.unzipSync(bytes);
  if (files['collection.anki21b']) {
    throw new Error('此為新版壓縮格式（anki21b）。請在 Anki 匯出時勾選「支援舊版 Anki」。');
  }
  const name = files['collection.anki21'] ? 'collection.anki21' : 'collection.anki2';
  const dbBytes = files[name];
  if (!dbBytes) throw new Error('不是有效的 .apkg 檔案');
  const db = new SQL.Database(dbBytes);
  colInfo(db); // validate
  db.close();
  const id = crypto.randomUUID();
  const display = file.name.replace(/\.apkg$/i, '');
  await tx('readwrite', (s) => s.put({ id, name: display, added: Date.now(), bytes: dbBytes }));
}

// ---------- UI ----------

function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function setHeader(title, { back = null, sub = '' } = {}) {
  titleEl.textContent = title;
  $('#sub').textContent = sub;
  const b = $('#back');
  b.hidden = !back;
  b.dataset.act = back || '';
}

// The bottom bar is the one place for the primary action(s) of every screen.
function setBar(html) {
  const bar = $('#bar');
  bar.innerHTML = html;
  bar.hidden = !html;
  document.body.classList.toggle('hasbar', !!html);
}

function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (t.hidden = true), 2500);
}

function go(r) {
  route = r;
  render();
}

async function render() {
  try {
    view.scrollTop = 0;
    if (route.name === 'home') await renderHome();
    else if (route.name === 'decks') renderDecks();
    else if (route.name === 'review') renderReview();
    else if (route.name === 'add') renderAdd();
  } catch (err) {
    toast(err.message || String(err));
  }
}

async function renderHome() {
  const list = ((await tx('readonly', (s) => s.getAll())) || [])
    .sort((a, b) => (a.added || 0) - (b.added || 0));
  setHeader('AnkiLite', { sub: list.length ? `${list.length} 個牌組檔` : '' });
  view.innerHTML = list.length
    ? `<ul class="list">${list.map((c) => `
        <li>
          <button class="row" data-act="open" data-id="${esc(c.id)}">
            <span class="name">${esc(c.name)}</span><span class="chev">›</span>
          </button>
          <button class="del" data-act="del" data-id="${esc(c.id)}" aria-label="刪除">刪除</button>
        </li>`).join('')}</ul>`
    : `<div class="empty"><div class="ico">📚</div><p>還沒有牌組</p>
       <p class="hint">按下方「匯入牌組」，選擇 AnkiDroid 或 Anki 匯出的 .apkg 檔</p></div>`;
  setBar('<button class="btn primary" data-act="import">＋ 匯入牌組</button>');
}

function renderDecks() {
  const decks = deckList(openColl.db);
  const due = decks.reduce((s, d) => s + d.due, 0);
  setHeader(openColl.name, { back: 'home', sub: `共 ${due} 張待複習` });
  view.innerHTML = `
    <ul class="list">${decks.map((d) => `
      <li><button class="row" data-act="deck" data-id="${d.id}">
        <span class="name">${esc(d.name)}</span>
        <span class="badge ${d.due ? 'on' : ''}">${d.due}</span><span class="chev">›</span>
      </button></li>`).join('')}
    </ul>`;
  setBar('<button class="btn primary" data-act="add">＋ 新增卡片</button>');
}

function renderReview() {
  const info = colInfo(openColl.db);
  const deck = deckList(openColl.db).find((d) => d.id === currentDeck);
  const short = (deck ? deck.name : '').split('::').pop();
  const card = nextCard(openColl.db, info.models, currentDeck, todayIdx(openColl.crt));
  currentCard = card;
  setHeader(short || openColl.name, { back: 'decks', sub: card ? `剩餘 ${deck ? deck.due : ''} 張` : '' });
  if (!card) {
    view.innerHTML = `<div class="empty"><div class="ico">🎉</div><p>今天的複習完成了</p>
      <p class="hint">明天再來，或新增更多卡片</p></div>`;
    setBar('<button class="btn primary" data-act="decks">返回牌組</button>');
    return;
  }
  const model = info.models[String(card.mid)];
  const deckName = info.decks[String(currentDeck)] ? info.decks[String(currentDeck)].name : '';
  const dark = window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches;
  view.innerHTML = `<div class="stage"><iframe id="cardframe" class="cardframe" sandbox="allow-scripts" title="card"></iframe></div>`;
  $('#cardframe').srcdoc = R.cardDoc(model, card, showAnswer, dark, deckName);

  if (showAnswer) {
    const grades = [[1, '重來', 'red'], [2, '困難', 'orange'], [3, '良好', 'green'], [4, '簡單', 'blue']];
    setBar(`<div class="grades">${grades.map(([g, l, c]) =>
      `<button class="g ${c}" data-act="grade" data-g="${g}"><span>${l}</span><small>${fmtIvl(schedule(card, g).ivl)}</small></button>`
    ).join('')}</div>`);
  } else {
    setBar('<button class="btn primary" data-act="show">顯示答案</button>');
  }
}

// The card iframe reports its content height so it can grow/shrink (e.g. when a detail panel opens).
window.addEventListener('message', (e) => {
  const f = $('#cardframe');
  if (f && e.source === f.contentWindow && e.data && e.data.ankilite === 'height') {
    f.style.height = Math.max(120, Number(e.data.h) || 0) + 'px';
  }
});

function renderAdd() {
  setHeader('新增卡片', { back: 'decks', sub: openColl.name });
  const info = colInfo(openColl.db);
  const decks = deckList(openColl.db);
  const models = Object.values(info.models).filter((m) => m.type === 0);
  if (!models.length) {
    view.innerHTML = '<div class="empty"><p>這個牌組只有填空題型，暫不支援新增。</p></div>';
    setBar('');
    return;
  }
  const basic = models.find((m) => m.name === 'Basic') || models[0];
  view.innerHTML = `
    <form id="addf" class="form">
      <label>牌組
        <select id="deck">${decks.map((d) =>
          `<option value="${d.id}" ${d.id === currentDeck ? 'selected' : ''}>${esc(d.name)}</option>`).join('')}</select>
      </label>
      <label>筆記類型
        <select id="model">${models.map((m) =>
          `<option value="${m.id}" ${m.id === basic.id ? 'selected' : ''}>${esc(m.name)}</option>`).join('')}</select>
      </label>
      <div id="fields"></div>
    </form>`;
  setBar('<button class="btn primary" type="submit" form="addf">儲存</button>');
  const modelOf = () => models.find((m) => String(m.id) === $('#model').value);
  const drawFields = () => {
    $('#fields').innerHTML = modelOf().flds.map((f, i) =>
      `<label>${esc(f.name)}<textarea data-i="${i}" rows="2"></textarea></label>`).join('');
  };
  drawFields();
  $('#model').onchange = drawFields;
  $('#addf').onsubmit = async (e) => {
    e.preventDefault();
    try {
      const m = modelOf();
      const vals = Array.from(document.querySelectorAll('#fields textarea')).map((t) => t.value.trim());
      if (!vals[0]) return toast(`「${m.flds[0].name}」不能空白`);
      await addNote(openColl.db, m, vals, Number($('#deck').value));
      await persistOpen();
      toast('已新增');
      go({ name: 'decks' });
    } catch (err) {
      toast(err.message);
    }
  };
}

// ---------- Events ----------

document.addEventListener('click', async (e) => {
  const el = e.target.closest('[data-act]');
  if (!el) return;
  const act = el.dataset.act;
  try {
    if (act === 'import') return $('#file').click();
    if (act === 'home') return go({ name: 'home' });
    if (act === 'open') { await openCollection(el.dataset.id); return go({ name: 'decks' }); }
    if (act === 'del') {
      if (!confirm('刪除這個牌組？')) return;
      await tx('readwrite', (s) => s.delete(el.dataset.id));
      return render();
    }
    if (act === 'deck') { currentDeck = Number(el.dataset.id); showAnswer = false; return go({ name: 'review' }); }
    if (act === 'decks') return go({ name: 'decks' });
    if (act === 'show') { showAnswer = true; return render(); }
    if (act === 'grade') {
      applyAnswer(openColl.db, currentCard, Number(el.dataset.g), todayIdx(openColl.crt));
      await persistOpen();
      showAnswer = false;
      return render();
    }
    if (act === 'add') return go({ name: 'add' });
  } catch (err) {
    toast(err.message || String(err));
  }
});

$('#file').addEventListener('change', async (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  try {
    await importFile(f);
    toast('匯入完成');
    render();
  } catch (err) {
    toast(err.message || String(err));
  }
});

// ---------- Boot ----------

// First visit: import the built-in decks so there is something to test with.
// Each deck is seeded once per browser; deleting it later does not bring it back.
async function seedDefaultDecks() {
  for (const s of SEEDS) {
    if (localStorage.getItem(s.key)) continue;
    try {
      const res = await fetch(s.file);
      if (!res.ok) continue;
      const blob = await res.blob();
      await importFile(new File([blob], s.name + '.apkg'));
      localStorage.setItem(s.key, '1');
    } catch (err) {
      console.warn('default deck import failed', s.file, err); // not fatal: manual import still works
    }
  }
}

(async function boot() {
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
  try {
    SQL = await initSqlJs({ locateFile: (f) => `https://cdn.jsdelivr.net/npm/sql.js@1.10.3/dist/${f}` });
  } catch (err) {
    view.innerHTML = '<div class="empty">無法載入 SQLite 元件，請檢查網路連線。</div>';
    return;
  }
  await seedDefaultDecks();
  render();
})();
