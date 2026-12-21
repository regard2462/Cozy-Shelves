#!/usr/bin/env node
// Cozy Shelves on your own server: the browser version with the books of this machine and one memory for every device.
//
//   COZY_BOOKS=/books node server            (settings: README, "Self-hosted")
//
// Node's own modules only. It serves
//   /                         the page of `npm run build:web` (compressed, with ETags)
//   /books/<folder>/<path>    the books, with ranges, read only
//   /api/info, /api/login, /api/logout, /api/health
//   /api/folders/<folder>     the listing of a folder (books.js)
//   /api/sync, /api/events    reading positions, bookmarks, statistics, settings (state.js); events tells the other
//                             devices at once that there is something new
//   /api/blob/<store>/<key>   covers, text samples, pictures on the walls, paintings
//   /api/search-text?q=       a word in the first pages of every book
// Addresses are relative everywhere, so it also runs below a path of a reverse proxy that strips that path.
const http = require('http');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const { promisify } = require('util');
const { pipeline } = require('stream/promises');
const { State } = require('./state');
const { parseFolders } = require('./books');

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.webmanifest': 'application/manifest+json',
  '.txt': 'text/plain; charset=utf-8', '.md': 'text/plain; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.wasm': 'application/wasm', '.woff2': 'font/woff2', '.woff': 'font/woff', '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg',
};
const BOOK_TYPES = { '.epub': 'application/epub+zip', '.pdf': 'application/pdf', '.jpg': 'image/jpeg', '.txt': 'text/plain; charset=utf-8', '.md': 'text/plain; charset=utf-8', '.djvu': 'image/vnd.djvu', '.cbz': 'application/vnd.comicbook+zip', '.fb2': 'application/xml', '.html': 'text/html', '.htm': 'text/html', '.xhtml': 'application/xhtml+xml' };
const COMPRESS = /^(text\/|application\/(json|manifest|wasm|xml)|image\/svg)/;
const DAY = 86400000, LOGIN_DAYS = 90, MAX_BODY = 48 * 1048576;
const gzip = promisify(zlib.gzip), brotli = promisify(zlib.brotliCompress);

class HttpError extends Error { constructor(status, message) { super(message || http.STATUS_CODES[status]); this.status = status; } }

/** @param options { web: the folder of the built page, data: where the state is kept, folders: Folder[], password } */
function createServer({ web, data, folders = [], password = '', log = console.log }) {
  const state = new State(data).load();
  const byKey = new Map(folders.map((f) => [f.key, f]));
  const version = (() => { try { return JSON.parse(fs.readFileSync(path.join(web, 'build-info.json'), 'utf8')).version; } catch { return null; } })();

  // ---- the password: a cookie signed with a secret that hangs on the password, so that a new one logs everybody out ----
  const secretFile = path.join(data, 'secret');
  let secret;
  try { secret = fs.readFileSync(secretFile, 'utf8').trim(); } catch { /* the first start */ }
  if (!secret) { secret = crypto.randomBytes(32).toString('hex'); fs.writeFileSync(secretFile, secret + '\n', { mode: 0o600 }); }
  const sign = (text) => crypto.createHmac('sha256', secret + '\0' + password).update(text).digest('base64url');
  const same = (a, b) => { const x = crypto.createHash('sha256').update(String(a)).digest(), y = crypto.createHash('sha256').update(String(b)).digest(); return crypto.timingSafeEqual(x, y); };
  const allowed = (req) => {
    if (!password) return true;
    const m = /(?:^|;\s*)cozy_shelves=(\d+)\.([\w-]+)/.exec(req.headers.cookie || '');
    return !!m && Number(m[1]) > Date.now() && same(m[2], sign(m[1]));
  };
  const cookie = (req, value, seconds) => `cozy_shelves=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${seconds}${req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : ''}`;
  let misses = 0, blockedUntil = 0;

  // ---- answers -----------------------------------------------------------------------------------------------------
  /** A body in memory: compressed as the browser likes it, 304 when it has it already. */
  async function send(req, res, body, type, { cache = 'no-cache', status = 200, packed = null } = {}) {
    let buf = Buffer.isBuffer(body) ? body : Buffer.from(body);
    const etag = packed?.etag || `"${crypto.createHash('sha1').update(buf).digest('base64url')}"`;
    const headers = { 'Content-Type': type, 'Cache-Control': cache, ETag: etag };
    if (status === 200 && (req.headers['if-none-match'] || '').includes(etag)) { res.writeHead(304, headers); res.end(); return; }
    const accept = String(req.headers['accept-encoding'] || '');
    if (COMPRESS.test(type) && buf.length > 900) {
      const enc = /\bbr\b/.test(accept) ? 'br' : /\bgzip\b/.test(accept) ? 'gzip' : null;
      if (enc) {
        const hit = packed?.[enc];
        // (a file of the page is packed once and well, an answer quickly)
        const out = hit || await (enc === 'br' ? brotli(buf, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: packed ? 6 : 3, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: buf.length } }) : gzip(buf, { level: packed ? 6 : 4 }));
        if (packed && !hit) packed[enc] = out;
        buf = out; headers['Content-Encoding'] = enc;
      }
      headers.Vary = 'Accept-Encoding';
    }
    headers['Content-Length'] = buf.length;
    res.writeHead(status, headers);
    res.end(req.method === 'HEAD' ? undefined : buf);
  }
  const json = (req, res, value, status = 200) => send(req, res, JSON.stringify(value), 'application/json', { cache: 'private, no-cache', status });

  /** A file from the disk with ETag and one range (the reader jumps inside large PDFs, a broken download goes on). */
  async function sendFile(req, res, file, size, mtime, headers) {
    const etag = `"${size.toString(36)}-${mtime.toString(36)}"`;
    const head = { ...headers, ETag: etag, 'Accept-Ranges': 'bytes', 'Last-Modified': new Date(mtime).toUTCString() };
    if ((req.headers['if-none-match'] || '').includes(etag)) { res.writeHead(304, head); res.end(); return; }
    let start = 0, end = size - 1, status = 200;
    const r = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
    if (r && (r[1] || r[2]) && (!req.headers['if-range'] || req.headers['if-range'] === etag)) {
      if (r[1]) { start = +r[1]; if (r[2]) end = Math.min(end, +r[2]); } else start = Math.max(0, size - +r[2]);
      if (start > end || start >= size) { res.writeHead(416, { 'Content-Range': `bytes */${size}` }); res.end(); return; }
      status = 206; head['Content-Range'] = `bytes ${start}-${end}/${size}`;
    }
    head['Content-Length'] = Math.max(0, end - start + 1);
    res.writeHead(status, head);
    if (req.method === 'HEAD' || !size) { res.end(); return; }
    try { await pipeline(fs.createReadStream(file, { start, end }), res); } catch (e) { if (!/premature|aborted|reset/i.test(e.code + e.message)) log(`[books] ${e.message}`); res.destroy(); }
  }

  async function body(req, max = MAX_BODY) {
    if (+req.headers['content-length'] > max) throw new HttpError(413);
    const parts = []; let n = 0;
    for await (const c of req) { n += c.length; if (n > max) throw new HttpError(413); parts.push(c); }
    let buf = Buffer.concat(parts);
    if (req.headers['content-encoding'] === 'gzip') { try { buf = await promisify(zlib.gunzip)(buf, { maxOutputLength: 4 * MAX_BODY }); } catch { throw new HttpError(400, 'not gzip'); } }
    return buf;
  }
  const bodyJson = async (req, max) => { try { return JSON.parse(await body(req, max)); } catch (e) { if (e instanceof HttpError) throw e; throw new HttpError(400, 'not JSON'); } };

  // ---- the page ------------------------------------------------------------------------------------------------------
  const pages = new Map();   // file → { mtime, buf, type, etag, br, gzip }
  async function page(req, res, rel) {
    if (!rel || rel.endsWith('/')) rel += 'index.html';
    const file = path.join(web, rel);
    if (rel.includes('\0') || !file.startsWith(web + path.sep)) throw new HttpError(404);
    const st = await fsp.stat(file).catch(() => null);
    if (!st?.isFile()) throw new HttpError(404);
    let p = pages.get(file);
    if (!p || p.mtime !== st.mtimeMs) {
      let buf = await fsp.readFile(file);
      // the page learns from this mark that it has a server behind it (app/src/web/server.js)
      if (rel === 'index.html') buf = Buffer.from(String(buf).replace('<head>', '<head>\n  <meta name="cozy-server" content="1">'));
      p = { mtime: st.mtimeMs, buf, type: TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream', etag: `"${crypto.createHash('sha1').update(buf).digest('base64url')}"` };
      pages.set(file, p);
    }
    // the parts of the bundle carry a hash of their content in the name
    await send(req, res, p.buf, p.type, { packed: p, cache: /^dist\/.*-[A-Z0-9]{8}\.js$/.test(rel) ? 'public, max-age=31536000, immutable' : 'no-cache' });
  }

  // ---- events: one open connection per device -------------------------------------------------------------------------
  const streams = new Set();
  state.onChange((rev) => { for (const s of streams) s.write(`data: ${rev}\n\n`); });
  const beat = setInterval(() => { for (const s of streams) s.write(': \n\n'); }, 25000);
  beat.unref();

  async function api(req, res, parts, url) {
    const what = parts[0], write = !['GET', 'HEAD'].includes(req.method);
    if (what === 'health') return json(req, res, { ok: true });
    // another site cannot send this header without being asked first, and nobody answers that question
    if (write && req.headers['x-cozy-shelves'] !== '1') throw new HttpError(403, 'missing X-Cozy-Shelves header');
    if (what === 'info') return json(req, res, allowed(req) ? { server: 1, version, login: false, password: !!password, folders: folders.map((f) => f.info()) } : { server: 1, login: true });
    if (what === 'login' && write) {
      const given = (await bodyJson(req, 4096))?.password;
      // (after the body has come: many requests held open would all have passed the look at the clock)
      if (Date.now() < blockedUntil) { res.setHeader('Retry-After', Math.ceil((blockedUntil - Date.now()) / 1000)); throw new HttpError(429); }
      if (!password || !same(given ?? '', password)) {
        // from the fifth miss on every further one costs time, one minute at most
        if (++misses >= 5) blockedUntil = Date.now() + Math.min(60000, 2000 * 2 ** (misses - 5));
        log(`[login] wrong password from ${req.socket.remoteAddress}`);
        throw new HttpError(401);
      }
      misses = 0;
      const until = String(Date.now() + LOGIN_DAYS * DAY);
      res.setHeader('Set-Cookie', cookie(req, `${until}.${sign(until)}`, LOGIN_DAYS * 86400));
      return json(req, res, { ok: true });
    }
    if (!allowed(req)) throw new HttpError(401);
    if (what === 'logout' && write) { res.setHeader('Set-Cookie', cookie(req, '', 0)); return json(req, res, { ok: true }); }
    if (what === 'folders' && parts[1]) {
      const f = byKey.get(parts[1]);
      if (!f) throw new HttpError(404);
      const list = await f.list();
      return list ? json(req, res, list) : json(req, res, { error: 'unreadable' }, 503);
    }
    if (what === 'sync' && write) return json(req, res, await state.exchange(await bodyJson(req)));
    if (what === 'events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
      res.write(`retry: 5000\ndata: ${state.rev}\n\n`);
      streams.add(res); res.on('close', () => streams.delete(res));
      return undefined;
    }
    if (what === 'search-text') return json(req, res, await state.searchText(url.searchParams.get('q')));
    if (what === 'blob' && parts[1]) {
      const [, store, key] = parts;
      if (key === undefined) { const list = await state.listBlobs(store); if (!list) throw new HttpError(404); return json(req, res, list); }
      const p = state.blobPath(store, key);
      if (!p) throw new HttpError(404);
      if (req.method === 'PUT') { await state.putBlob(store, key, await body(req, state.maxBytes(store))); return json(req, res, { ok: true }); }
      if (req.method === 'DELETE') { await state.delBlob(store, key); return json(req, res, { ok: true }); }
      const st = await fsp.stat(p).catch(() => null);
      if (!st) throw new HttpError(404);
      // the type is read from the bytes, never taken from whoever stored them; a cover's address carries its version
      const fh = await fsp.open(p); const first = Buffer.alloc(12);
      try { await fh.read(first, 0, 12, 0); } finally { await fh.close(); }
      const type = first[0] === 0xff && first[1] === 0xd8 ? 'image/jpeg' : first.toString('latin1', 1, 4) === 'PNG' ? 'image/png' : first.toString('latin1', 8, 12) === 'WEBP' ? 'image/webp' : 'text/plain; charset=utf-8';
      return sendFile(req, res, p, st.size, Math.round(st.mtimeMs), { 'Content-Type': type, 'Cache-Control': url.searchParams.has('v') ? 'private, max-age=31536000, immutable' : 'private, no-cache' });
    }
    throw new HttpError(404);
  }

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://x');
      let parts;
      try { parts = url.pathname.split('/').slice(1).map(decodeURIComponent); } catch { throw new HttpError(400); }
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('X-Frame-Options', 'SAMEORIGIN');
      if (parts[0] === 'api') { await api(req, res, parts.slice(1), url); return; }
      if (!['GET', 'HEAD'].includes(req.method)) throw new HttpError(405);
      if (parts[0] === 'books') {
        if (!allowed(req)) throw new HttpError(401);
        const f = byKey.get(parts[1]), hit = f && await f.resolve(parts.slice(2).join('/'));
        if (!hit) throw new HttpError(404);
        // a book may be a web page with scripts of its own: opened by its address it gets no rights on this origin
        await sendFile(req, res, hit.file, hit.size, hit.mtime, { 'Content-Type': BOOK_TYPES[path.extname(hit.file).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'private, no-cache', 'Content-Security-Policy': "sandbox; default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'" });
        return;
      }
      await page(req, res, parts.join('/'));
    } catch (e) {
      const status = e.status || 500;
      if (status === 500) log(`[server] ${req.method} ${req.url}: ${e.stack || e}`);
      if (res.headersSent) { res.destroy(); return; }
      res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ error: e instanceof HttpError ? e.message : 'error' }));
      // the rest of a body that is refused is not read to its end
      if (!req.complete) res.on('finish', () => req.destroy());
    }
  });
  server.state = state;
  server.shutdown = async () => { clearInterval(beat); for (const s of streams) s.end(); await new Promise((r) => { server.close(r); server.closeAllConnections(); }); await state.flush(); };
  return server;
}

if (require.main === module) {
  const env = process.env, root = path.join(__dirname, '..');
  const web = path.resolve(env.COZY_WEB || path.join(root, 'dist', 'web')), data = path.resolve(env.COZY_DATA || path.join(root, 'cozy-data'));
  const folders = parseFolders(env.COZY_BOOKS);
  let password = env.COZY_PASSWORD || '';
  if (env.COZY_PASSWORD_FILE) password = fs.readFileSync(env.COZY_PASSWORD_FILE, 'utf8').trim();
  const host = env.COZY_HOST || '127.0.0.1', port = Number(env.COZY_PORT || 8099);
  if (!fs.existsSync(path.join(web, 'index.html'))) { console.error(`No page in ${web}: run "npm run build:web" first.`); process.exit(1); }
  if (!folders.length) console.warn('COZY_BOOKS names no folder: every browser picks its own books, only the memory is shared.');
  for (const f of folders) console.log(`books: ${f.name} (${f.path})${fs.existsSync(f.path) ? '' : '  NOT FOUND'}`);
  if (!password && !/^(127\.|localhost$|::1$)/.test(host)) console.warn('No COZY_PASSWORD: everybody who reaches this address can read the books and change the memory.');
  const server = createServer({ web, data, folders, password });
  server.on('error', (e) => { console.error(e.message); process.exit(1); });
  server.listen(port, host, () => console.log(`Cozy Shelves: http://${host.includes(':') ? `[${host}]` : host}:${port}/`));
  let leaving = false;
  for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => { if (leaving) process.exit(1); leaving = true; server.shutdown().then(() => process.exit(0)); });
}
module.exports = { createServer };
