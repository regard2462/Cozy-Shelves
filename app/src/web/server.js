// The self-hosted server behind the page (server/index.js), if there is one: its books folders, the password, and one
// memory for every device (sync.js). A page on a static host has none of it and never asks.
// The server marks its index.html (<meta name="cozy-server">); the service worker keeps the marked page, so the mark is
// there without a connection too.
import { tr } from '../core/i18n.js';

const marked = () => typeof document !== 'undefined' && !!document.querySelector('meta[name="cozy-server"]');
export const hasServer = () => marked();
const at = (p) => new URL(p, document.baseURI).href;
const seg = (s) => encodeURIComponent(s);

export const bookAddress = (key, relPath) => at(`books/${seg(key)}/${String(relPath).split('/').map(seg).join('/')}`);
/** A file the server keeps; with a version in the address the browser may keep it for good. */
export const blobAddress = (store, key, version) => at(`api/blob/${store}/${seg(key)}${version == null ? '' : '?v=' + version}`);

/** fetch() of the server's API. A 401 in the middle of a session asks for the password again, then goes on. */
export async function call(path, { method = 'GET', json, body, headers = {}, signal } = {}) {
  const opts = { method, signal, credentials: 'same-origin', headers: { ...headers } };
  if (method !== 'GET') opts.headers['X-Cozy-Shelves'] = '1';
  if (json !== undefined) {
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(json);
    // a whole library on its way up for the first time: a tenth of the size
    if (opts.body.length > 20000 && typeof CompressionStream === 'function') { opts.body = await new Response(new Blob([opts.body]).stream().pipeThrough(new CompressionStream('gzip'))).blob(); opts.headers['Content-Encoding'] = 'gzip'; }
  } else if (body !== undefined) opts.body = body;
  let res = await fetch(at('api/' + path), opts);
  if (res.status === 401 && path !== 'login') { await login(); res = await fetch(at('api/' + path), opts); }
  if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status} for ${path}`), { status: res.status });
  return res;
}
export const callJson = async (path, opts) => (await call(path, opts)).json();

/** { version, password, folders: [{ key, name, mode }] }; asks for the password when the server wants one. null: not reachable. */
export async function connect() {
  if (!marked()) return null;
  const ask = async () => { const ctrl = new AbortController(), t = setTimeout(() => ctrl.abort(), 8000); try { return await callJson('info', { signal: ctrl.signal }); } finally { clearTimeout(t); } };
  try {
    let info = await ask();
    if (info.login) { await login(); info = await ask(); }
    return info.login ? null : info;
  } catch (e) { console.warn('[server] not reachable', e?.message || e); return null; }
}

let asking = null;
/** The card for the password; resolves once the server has taken it. */
export function login() {
  return (asking ||= new Promise((resolve) => {
    const lang = (navigator.language || 'de').startsWith('de') ? 'de' : 'en', T = (de, en) => (document.documentElement.lang ? tr({ de, en }) : lang === 'de' ? de : en);
    const el = document.createElement('form');
    el.className = 'server-login';
    el.innerHTML = '<div class="panel"><h2></h2><label><span></span><input class="input" type="password" name="password" autocomplete="current-password" required></label><p role="alert"></p><button class="btn primary" type="submit"></button></div>';
    const [title, label, input, note, button] = ['h2', 'label span', 'input', 'p', 'button'].map((q) => el.querySelector(q));
    title.textContent = 'Cozy Shelves'; label.textContent = T('Passwort', 'Password'); button.textContent = T('Eintreten', 'Come in');
    // the world behind the card hears no keys
    for (const t of ['keydown', 'keyup', 'keypress']) el.addEventListener(t, (e) => e.stopPropagation());
    el.addEventListener('submit', async (e) => {
      e.preventDefault(); button.disabled = true; note.textContent = '';
      try { await call('login', { method: 'POST', json: { password: input.value } }); el.remove(); asking = null; resolve(); return; }
      catch (err) { note.textContent = err.status === 401 ? T('Das Passwort stimmt nicht.', 'That is not the password.') : err.status === 429 ? T('Zu viele Versuche. Warte einen Moment.', 'Too many attempts. Wait a moment.') : T('Der Server antwortet nicht.', 'The server does not answer.'); }
      button.disabled = false; input.select();
    });
    document.body.appendChild(el); input.focus();
  }));
}
export async function logout() { await call('logout', { method: 'POST' }); location.reload(); }
