// The pictures for the walls: the reader's own ones and covers taken from the library, kept in the app's own database
// (IndexedDB, desktop and browser alike), so that a poster stays when the file or the book it came from is gone.
// A picture is stored once, at most 1600 px long: { id, blob, w, h, alpha, title, bookId, at }.
const MAX_SIDE = 1600;
let opened = null;
const open = () => (opened ||= new Promise((resolve, reject) => {
  const q = indexedDB.open('lesesaal-posters', 1);
  q.onupgradeneeded = () => q.result.createObjectStore('pictures', { keyPath: 'id' });
  q.onsuccess = () => resolve(q.result);
  q.onerror = () => { opened = null; reject(q.error); };
}));
const run = async (mode, fn) => {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('pictures', mode), q = fn(tx.objectStore('pictures'));
    tx.oncomplete = () => resolve(q?.result); tx.onerror = tx.onabort = () => reject(tx.error);
  });
};

/** Every picture, the newest first. */
export const pictures = async () => ((await run('readonly', (s) => s.getAll())) || []).sort((a, b) => (b.at || 0) - (a.at || 0));
export const picture = (id) => run('readonly', (s) => s.get(id));
export const removePicture = (id) => run('readwrite', (s) => s.delete(id));

const hash = async (blob) => {
  const buf = await blob.arrayBuffer();
  // (crypto.subtle is missing on a plain http address of the home network: then a simple hash does)
  if (globalThis.crypto?.subtle) return [...new Uint8Array(await crypto.subtle.digest('SHA-1', buf))].slice(0, 10).map((b) => b.toString(16).padStart(2, '0')).join('');
  let a = 2166136261, b = 5381; for (const x of new Uint8Array(buf)) { a = Math.imul(a ^ x, 16777619); b = (Math.imul(b, 33) + x) | 0; }
  return (a >>> 0).toString(16) + (b >>> 0).toString(16) + buf.byteLength.toString(16);
};
async function decode(blob) {
  try { return await createImageBitmap(blob); } catch { /* an SVG: only an <img> reads it */ }
  const url = URL.createObjectURL(blob);
  try { const img = new Image(); img.src = url; await img.decode(); return img; } finally { setTimeout(() => URL.revokeObjectURL(url), 1000); }
}

/** A picture file (or a cover) into the store; throws when it is no picture. The same picture twice is one entry. */
export async function addPicture(blob, { title = '', bookId = null } = {}) {
  const id = 'p' + await hash(blob);
  const had = await picture(id).catch(() => null);
  if (had) { const again = { ...had, at: Date.now() }; await run('readwrite', (s) => s.put(again)); return again; }
  const src = await decode(blob);
  const sw = src.naturalWidth || src.width || 800, sh = src.naturalHeight || src.height || 1000;
  const k = Math.min(1, MAX_SIDE / Math.max(sw, sh)), w = Math.max(1, Math.round(sw * k)), h = Math.max(1, Math.round(sh * k));
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const g = c.getContext('2d', { willReadFrequently: true }); g.imageSmoothingQuality = 'high'; g.drawImage(src, 0, 0, w, h);
  src.close?.();
  let alpha = false;
  if (!/jpe?g/.test(blob.type)) { const d = g.getImageData(0, 0, w, h).data; for (let i = 3; i < d.length; i += 4 * 7) if (d[i] < 200) { alpha = true; break; } }
  const small = await new Promise((r) => c.toBlob(r, alpha ? 'image/png' : 'image/jpeg', 0.9));
  const rec = { id, blob: small, w, h, alpha, title: String(title).slice(0, 200), bookId, at: Date.now() };
  await run('readwrite', (s) => s.put(rec));
  return rec;
}

/** The picture drawn at a size for the wall: a canvas, with a white margin round it when `edge` is 'white'. */
export async function drawPicture(rec, width, edge) {
  const src = await decode(rec.blob);
  const w = Math.max(16, Math.min(rec.w, Math.round(width))), h = Math.max(16, Math.round(w * rec.h / rec.w));
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const g = c.getContext('2d'); g.imageSmoothingQuality = 'high';
  const m = edge === 'white' ? Math.round(Math.min(w, h) * 0.045) : 0;
  if (m) { g.fillStyle = '#fbf8f1'; g.fillRect(0, 0, w, h); }
  g.drawImage(src, m, m, w - 2 * m, h - 2 * m);
  src.close?.();
  return c;
}
