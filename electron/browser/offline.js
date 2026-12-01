// Offline copies of reading-list articles: one JSON file per article (cleaned HTML with the images inlined as
// data URLs, plus title, byline and text) in <userData>/offline-articles, and a small index file next to them.
// The files are keyed by a hash of the page address, so no address ever becomes part of a path. Every path
// goes through the same isInside() guard as the rest of the main process: nothing is written outside the folder.
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const FOLDER = 'offline-articles';
const MAX_ARTICLE_BYTES = 5 * 1024 * 1024;       // per article, images included
const MAX_TOTAL_BYTES = 150 * 1024 * 1024;       // all copies together
const MAX_COPIES = 400;

const stripHash = (u) => String(u || '').split('#')[0];
const idOf = (url) => crypto.createHash('sha1').update(stripHash(url)).digest('hex').slice(0, 32);

/** userData: the app's data folder; isInside: the main process' path guard. */
function createOfflineStore({ userData, isInside }) {
  const dir = path.join(userData, FOLDER);
  const indexFile = path.join(dir, 'index.json');
  let index = null;     // id → { url, title, at, bytes }

  const fileOf = (id) => {
    const p = path.join(dir, id + '.json');
    if (!/^[0-9a-f]{32}$/.test(id) || !isInside(p, dir) || !isInside(dir, userData)) throw new Error('Pfad nicht erlaubt');
    return p;
  };
  const ensure = () => { if (!isInside(dir, userData)) throw new Error('Pfad nicht erlaubt'); fs.mkdirSync(dir, { recursive: true }); };
  function writeAtomic(p, data) { fs.writeFileSync(p + '.part', data); fs.renameSync(p + '.part', p); }

  function load() {
    if (index) return index;
    index = {};
    try {
      const j = JSON.parse(fs.readFileSync(indexFile, 'utf8'));
      if (j && typeof j.copies === 'object') index = j.copies;
    } catch { /* missing or damaged: rebuilt from the files below */ }
    // files and index must agree: a file without an entry is read back, an entry without a file is dropped
    let names = [];
    try { names = fs.readdirSync(dir).filter((n) => /^[0-9a-f]{32}\.json$/.test(n)); } catch { /* no folder yet */ }
    let dirty = false;
    for (const id of Object.keys(index)) if (!names.includes(id + '.json')) { delete index[id]; dirty = true; }
    for (const n of names) {
      const id = n.slice(0, -5);
      if (index[id]) continue;
      try {
        const p = fileOf(id);
        const rec = JSON.parse(fs.readFileSync(p, 'utf8'));
        index[id] = { url: rec.url, title: rec.title || '', at: rec.savedAt || 0, bytes: fs.statSync(p).size };
        dirty = true;
      } catch { try { fs.unlinkSync(fileOf(id)); } catch { /* ignore */ } }
    }
    if (dirty) saveIndex();
    return index;
  }
  function saveIndex() {
    try { ensure(); writeAtomic(indexFile, JSON.stringify({ copies: index })); } catch (e) { console.warn('[browser] offline index', e.message); }
  }
  const total = () => Object.values(load()).reduce((s, e) => s + (e.bytes || 0), 0);

  /** record: { url, title, byline, site, lang, excerpt, published, html, text, words, minutes }. Throws on a cap. */
  function save(record) {
    const idx = load();
    const url = stripHash(record.url);
    const id = idOf(url);
    const rec = { v: 1, ...record, url, savedAt: Date.now() };
    const json = JSON.stringify(rec);
    const bytes = Buffer.byteLength(json);
    if (bytes > MAX_ARTICLE_BYTES) throw new Error('Der Artikel ist für eine Offline-Kopie zu groß.');
    const others = total() - (idx[id]?.bytes || 0);
    if (others + bytes > MAX_TOTAL_BYTES || (!idx[id] && Object.keys(idx).length >= MAX_COPIES)) throw new Error('Der Speicher für Offline-Kopien ist voll. Entferne alte Einträge aus der Leseliste.');
    ensure();
    writeAtomic(fileOf(id), json);
    idx[id] = { url, title: rec.title || '', at: rec.savedAt, bytes };
    saveIndex();
    return { at: rec.savedAt, bytes };
  }
  function get(url) {
    const id = idOf(url);
    if (!load()[id]) return null;
    try { return JSON.parse(fs.readFileSync(fileOf(id), 'utf8')); } catch { return null; }
  }
  function remove(url) {
    const id = idOf(url);
    const idx = load();
    if (!idx[id]) return false;
    try { fs.unlinkSync(fileOf(id)); } catch { /* already gone */ }
    delete idx[id];
    saveIndex();
    return true;
  }
  const list = () => Object.values(load()).map((e) => ({ url: e.url, at: e.at, bytes: e.bytes, title: e.title }));
  /** Removes the copies of every address that is no longer on the reading list. */
  function keepOnly(urls) {
    const keep = new Set(urls.map((u) => idOf(u)));
    let n = 0;
    for (const id of Object.keys(load())) if (!keep.has(id)) { try { fs.unlinkSync(fileOf(id)); } catch { /* gone */ } delete index[id]; n++; }
    if (n) saveIndex();
    return n;
  }
  return { dir, save, get, remove, list, keepOnly, MAX_ARTICLE_BYTES, MAX_TOTAL_BYTES };
}

module.exports = { createOfflineStore, idOf, stripHash, MAX_ARTICLE_BYTES, MAX_TOTAL_BYTES };
