'use strict';

// AnkiLite (PWA): reads/writes AnkiDroid-compatible .apkg collections (schema 11) in the browser.
// Libraries (loaded from jsDelivr): sql.js (SQLite in WASM), fflate (zip).

const $ = (s) => document.querySelector(s);
const view = $('#view');
const actions = $('#actions');
const titleEl = $('#title');

const IDB_NAME = 'ankilite';
const IDB_STORE = 'collections';

let SQL = null;          // sql.js module
let route = { name: 'home' };
let openColl = null;     // { id, name, db, crt, mid, decks }
let currentDeck = null;  // deck id
let currentCard = null;  // card being reviewed
let showAnswer = false;

// ---------- IndexedDB (stores the .apkg collection bytes) ----------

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
  let mid = null;
  for (const k of Object.keys(models)) {
    if (models[k].name === 'Basic') mid = models[k].id;
  }
  if (mid == null) throw new Error('此牌組沒有 Basic 筆記類型');
  return { crt: c.crt, mid, decks: JSON.parse(c.decks) };
}

const todayIdx = (crt) => Math.floor((Date.now() / 1000 - crt) / 86400);

function deckList(db) {
  const { crt, decks } = colInfo(db);
  const today = todayIdx(crt);
  return Object.entries(decks)
    .map(([k, d]) => {
      const id = Number(k);
      const [{ n }] = query(db,
        'SELECT COUNT(*) AS n FROM cards WHERE did = ? AND ((queue = 2 AND due <= ?) OR queue = 0)',
        [id, today]);
      return { id, name: d.name, due: n };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

function nextCard(db, did, today) {
  const rows = query(db, `
    SELECT c.id, c.type, c.ivl, c.factor, c.lapses, n.flds
    FROM cards c JOIN notes n ON n.id = c.nid
    WHERE c.did = ? AND c.queue IN (0, 2) AND (c.queue = 0 OR c.due <= ?)
    ORDER BY CASE WHEN c.queue = 2 THEN 0 ELSE 1 END, c.due
    LIMIT 1`, [did, today]);
  if (!rows.length) return null;
  const r = rows[0];
  const f = String(r.flds).split('\u001f');
  return { id: r.id, type: r.type, ivl: r.ivl, factor: r.factor, lapses: r.lapses,
           front: f[0] || '', back: f[1] || '' };
}

// Simplified scheduler (no learning steps). grade: 1 again, 2 hard, 3 good, 4 easy.
function applyAnswer(db, card, grade, today) {
  const isNew = card.type === 0;
  let { ivl, factor, lapses } = card;
  if (isNew) {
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
  const now = Date.now();
  db.run(`UPDATE cards SET type = 2, queue = 2, due = ?, ivl = ?, factor = ?,
          reps = reps + 1, lapses = ?, mod = ?, usn = -1 WHERE id = ?`,
    [today + ivl, ivl, factor, lapses, Math.floor(now / 1000), card.id]);
  db.run(`INSERT INTO revlog (id, cid, usn, ease, ivl, lastIvl, factor, time, type)
          VALUES (?, ?, -1, ?, ?, ?, ?, 0, ?)`,
    [now, card.id, grade, ivl, card.ivl, factor, isNew ? 0 : 1]);
}

async function addNote(db, front, back, did) {
  const { mid } = colInfo(db);
  const now = Date.now();
  const noteId = now;
  const cardId = now + 1;
  const alphabet = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  const guid = Array.from(crypto.getRandomValues(new Uint8Array(10)), (b) => alphabet[b % 62]).join('');
  const d = new Uint8Array(await crypto.subtle.digest('SHA-1', new TextEncoder().encode(front)));
  const csum = d[0] * 16777216 + (d[1] << 16) + (d[2] << 8) + d[3];
  const [{ due }] = query(db, 'SELECT COALESCE(MAX(due), 0) + 1 AS due FROM cards WHERE queue = 0');
  db.run(`INSERT INTO notes (id, guid, mid, mod, usn, tags, flds, sfld, csum, flags, data)
          VALUES (?, ?, ?, ?, -1, '', ?, ?, ?, 0, '')`,
    [noteId, guid, mid, Math.floor(now / 1000), front + '\u001f' + back, front, csum]);
  db.run(`INSERT INTO cards (id, nid, did, ord, mod, usn, type, queue, due, ivl, factor,
          reps, lapses, left, odue, odid, flags, data)
          VALUES (?, ?, ?, 0, ?, -1, 0, 0, ?, 0, 0, 0, 0, 0, 0, 0, 0, '')`,
    [cardId, noteId, did, Math.floor(now / 1000), due]);
}

// ---------- Collections storage ----------

async function persistOpen() {
  const bytes = openColl.db.export();
  await tx('readwrite', (s) => s.put({ id: openColl.id, name: openColl.name, bytes }));
}

async function openCollection(id) {
  const c = await tx('readonly', (s) => s.get(id));
  if (!c) throw new Error('找不到這個牌組');
  const db = new SQL.Database(c.bytes);
  const info = colInfo(db);
  openColl = { id: c.id, name: c.name, db, crt: info.crt, mid: info.mid };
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
  colInfo(db); // validate: must contain a Basic note type
  db.close();
  const id = crypto.randomUUID();
  const display = file.name.replace(/\.apkg$/i, '');
  await tx('readwrite', (s) => s.put({ id, name: display, bytes: dbBytes }));
}

// ---------- UI ----------

function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// Strip Anki HTML to plain text (DOMParser output is inert: no scripts run).
function toText(html) {
  const s = String(html).replace(/<br\s*\/?>/gi, '\n');
  return new DOMParser().parseFromString(s, 'text/html').body.textContent;
}

function setHeader(text, buttons = '') {
  titleEl.textContent = text;
  actions.innerHTML = buttons;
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
    if (route.name === 'home') await renderHome();
    else if (route.name === 'decks') renderDecks();
    else if (route.name === 'review') renderReview();
    else if (route.name === 'add') renderAdd();
  } catch (err) {
    toast(err.message || String(err));
  }
}

async function renderHome() {
  const list = (await tx('readonly', (s) => s.getAll())) || [];
  setHeader('AnkiLite', '<button data-act="import">匯入</button>');
  view.innerHTML = list.length
    ? `<ul class="list">${list.map((c) => `
        <li>
          <button class="row" data-act="open" data-id="${esc(c.id)}"><span>${esc(c.name)}</span><span class="chev">›</span></button>
          <button class="del" data-act="del" data-id="${esc(c.id)}">刪除</button>
        </li>`).join('')}</ul>`
    : '<div class="empty">尚未匯入牌組<br>點右上角「匯入」選擇 .apkg 檔</div>';
}

function renderDecks() {
  setHeader(openColl.name, '<button data-act="home">返回</button>');
  const decks = deckList(openColl.db);
  view.innerHTML = `
    <ul class="list">${decks.map((d) => `
      <li><button class="row" data-act="deck" data-id="${d.id}">
        <span>${esc(d.name)}</span><span class="badge">${d.due}</span></button></li>`).join('')}
    </ul>
    <button class="primary" data-act="add">新增基礎卡片</button>`;
}

function renderReview() {
  setHeader(openColl.name, '<button data-act="decks">返回</button>');
  const card = nextCard(openColl.db, currentDeck, todayIdx(openColl.crt));
  currentCard = card;
  if (!card) {
    view.innerHTML = `<div class="empty">本次複習完成 🎉</div>
      <button class="primary" data-act="decks">返回牌組</button>`;
    return;
  }
  const front = esc(toText(card.front));
  const back = esc(toText(card.back));
  const grades = [[1, '重來', 'red'], [2, '困難', 'orange'], [3, '良好', 'green'], [4, '簡單', 'blue']];
  view.innerHTML = `
    <div class="card">
      <div class="front">${front}</div>
      ${showAnswer ? `<hr><div class="back">${back}</div>` : ''}
    </div>
    ${showAnswer
      ? `<div class="grades">${grades.map(([g, l, c]) =>
          `<button class="g ${c}" data-act="grade" data-g="${g}">${l}</button>`).join('')}</div>`
      : '<button class="primary" data-act="show">顯示答案</button>'}`;
}

function renderAdd() {
  setHeader('新增基礎卡片', '<button data-act="decks">返回</button>');
  const decks = deckList(openColl.db);
  view.innerHTML = `
    <form id="addf" class="form">
      <label>牌組
        <select id="deck">${decks.map((d) =>
          `<option value="${d.id}" ${d.id === currentDeck ? 'selected' : ''}>${esc(d.name)}</option>`).join('')}</select>
      </label>
      <label>正面<textarea id="front" rows="3"></textarea></label>
      <label>背面<textarea id="back" rows="3"></textarea></label>
      <button class="primary" type="submit">儲存</button>
    </form>`;
  $('#addf').onsubmit = async (e) => {
    e.preventDefault();
    try {
      const f = $('#front').value.trim();
      const b = $('#back').value.trim();
      if (!f || !b) return toast('正面與背面都要填');
      await addNote(openColl.db, f, b, Number($('#deck').value));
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

(async function boot() {
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
  try {
    SQL = await initSqlJs({ locateFile: (f) => `https://cdn.jsdelivr.net/npm/sql.js@1.10.3/dist/${f}` });
  } catch (err) {
    view.innerHTML = '<div class="empty">無法載入 SQLite 元件，請檢查網路連線。</div>';
    return;
  }
  await seedDefaultDeck();
  render();
})();

// First visit: import the built-in English deck so there is something to test with.
// Only once per browser; deleting it later does not bring it back.
async function seedDefaultDeck() {
  if (localStorage.getItem('ankilite-seeded-v2')) return;
  try {
    const res = await fetch('sample-basic.apkg');
    if (!res.ok) return;
    const blob = await res.blob();
    await importFile(new File([blob], '英文基礎單字（中階）.apkg'));
    localStorage.setItem('ankilite-seeded-v2', '1');
  } catch (err) {
    // Not fatal: the user can still import a deck manually.
    console.warn('default deck import failed', err);
  }
}
