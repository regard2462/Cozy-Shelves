// The shared HTTP helper of the main process: one place for the timeout (the whole request, body included), the size cap,
// the redirect limit, the user agents, abort signals and one error type. electron/feeds/common.js re-exports it, so the
// feeds, catalog, browser and cover code keep their call sites. Pure Node at load time (Electron's net is picked up lazily),
// so it runs under plain `node` in the tests.
//
// What is NOT in here on purpose: streams that run for hours (film downloads with resume, the media:// proxy, the voice
// downloads), requests through a session of their own (covers, the reading browser) and the requests of the renderer
// proxy (app:fetch). They keep their own code because they need special protocol handling or a different timeout shape.
'use strict';

// --- user agents ---------------------------------------------------------------------------------
// No personal data, no e-mail address: only the app name and a generic description.
const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/132.0.0.0 Safari/537.36';
const WIKI_UA = 'CozyShelves/0.1 (personal desktop reading app) node-fetch';
const APP_UA = 'CozyShelves/0.1 (personal library app)';

// --- errors --------------------------------------------------------------------------------------
/**
 * kind: 'timeout' | 'http' (an HTTP status the caller treats as failure; `status` is set) | 'network' (the request did
 * not complete: DNS, TLS, reset, not a web address) | 'too-large' | 'aborted' (the caller's signal) | 'parse' (a body that
 * is not what was asked for). The message is the text the app has always shown for the case, so matching on it still works.
 */
class NetError extends Error {
  constructor(kind, message, { status, url, cause, code } = {}) {
    super(message);
    // name stays 'Error' on purpose: String(e) and Electron's IPC error text must read as before (kind tells the cases apart)
    this.kind = kind;
    if (status !== undefined) this.status = status;
    if (url !== undefined) this.url = url;
    if (code !== undefined) this.code = code;
    if (cause !== undefined) this.cause = cause;
  }
}
const isNetError = (e) => e instanceof NetError;

// --- fetch ---------------------------------------------------------------------------------------
let electronNet;
function getNet() {
  if (electronNet === undefined) {
    try { const e = require('electron'); electronNet = e && typeof e === 'object' && e.net && typeof e.net.fetch === 'function' ? e.net : null; }
    catch { electronNet = null; }
  }
  return electronNet;
}

const DEFAULT_MAX_BYTES = 20 * 1024 * 1024;
const REDIRECT_STATUS = new Set([301, 302, 303, 307, 308]);
/** Only http(s) addresses are fetched on behalf of the renderer (see fetchRaw). */
const isWebAddress = (u) => /^https?:\/\//i.test(String(u || ''));

/**
 * Read a response body with a hard size cap (streamed when the platform allows it). With `truncate` a larger
 * body is cut at the cap instead of refused; the returned buffer then carries `truncated = true`.
 * `terse` gives the short message 'response too large' (the cover code shows no address).
 */
async function readCapped(res, maxBytes, url, truncate = false, terse = false) {
  const tooLarge = (declared) => new NetError('too-large', terse ? 'response too large' : `response too large (${declared === undefined ? '>' : declared + ' >'} ${maxBytes} bytes) for ${url}`, { url });
  const declared = parseInt(res.headers.get('content-length') || '', 10);
  if (!truncate && Number.isFinite(declared) && declared > maxBytes) throw tooLarge(declared);
  const body = res.body;
  if (!body || typeof body.getReader !== 'function') {
    let buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > maxBytes) {
      if (!truncate) throw tooLarge();
      buf = buf.subarray(0, maxBytes); buf.truncated = true;
    }
    return buf;
  }
  const reader = body.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (total + value.byteLength > maxBytes) {
      try { await reader.cancel(); } catch {}
      if (!truncate) throw tooLarge();
      chunks.push(Buffer.from(value.subarray(0, maxBytes - total)));
      const buf = Buffer.concat(chunks, maxBytes); buf.truncated = true;
      return buf;
    }
    total += value.byteLength;
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks, total);
}

/**
 * Fetch raw bytes with timeout and a size cap. Returns { ok, status, url, contentType, buffer, truncated, redirects }.
 * `url` is the FINAL url after redirects: electron's net.fetch documents `Response.url` as
 * unreliable, so redirects are followed by hand (relative links in the payload must be
 * resolved against the url the payload actually came from). Throws a NetError on network error, timeout, abort and a
 * body over the cap; an HTTP error status is returned, not thrown (see fetchJson). When the redirect limit is reached
 * the last redirect answer itself is returned (`redirectLimit: true`).
 * Options: timeout (ms, the whole request including the body), headers, method, body, ua, maxBytes, truncate,
 * maxRedirects, signal (the caller's AbortSignal), fetchImpl (instead of Electron's net.fetch / global fetch), terse.
 */
async function fetchRaw(url, { timeout = 15000, headers = {}, method = 'GET', body, ua, maxBytes = DEFAULT_MAX_BYTES, truncate = false, maxRedirects = 5, signal, fetchImpl, terse = false, cache } = {}) {
  // Electron's net.fetch also answers file:, app:, book: and the other schemes of the app: an address handed in by a
  // page (an article, a podcast feed, a web page to read) must stay a web address, or this would read local files
  if (!isWebAddress(url)) throw new NetError('network', 'not a web address: ' + String(url).slice(0, 120), { url: String(url).slice(0, 120) });
  if (signal && signal.aborted) throw new NetError('aborted', 'aborted', { url });
  const ctrl = new AbortController();
  let callerAborted = false;
  const onAbort = () => { callerAborted = true; ctrl.abort(signal.reason); };
  if (signal) signal.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => ctrl.abort(new Error('timeout after ' + timeout + ' ms')), timeout);
  try {
    const net = fetchImpl ? null : getNet();
    const doFetch = fetchImpl || (net ? net.fetch.bind(net) : globalThis.fetch);
    let reqHeaders = { 'User-Agent': ua || BROWSER_UA, 'Accept-Language': 'de-DE,de;q=0.9,en;q=0.7', ...headers };
    let current = url, curMethod = method, curBody = body, hops = 0, manual = true, limitHit = false, res;
    for (;;) {
      try {
        res = await doFetch(current, { method: curMethod, body: curBody, signal: ctrl.signal, redirect: manual ? 'manual' : 'follow', headers: reqHeaders, ...(reqHeaders.Authorization ? { credentials: 'omit' } : {}), ...(cache || reqHeaders.Authorization ? { cache: cache || 'no-store' } : {}) });
      } catch (e) {
        if (manual && !ctrl.signal.aborted) { manual = false; continue; }   // platform without 'manual' support
        throw e;
      }
      const location = res.headers.get('location');
      // Chromium hands back an opaque redirect (status 0, no headers) instead of the 3xx —
      // in that case redo the request letting the platform follow the chain itself.
      if (manual && (res.type === 'opaqueredirect' || res.status === 0 || (REDIRECT_STATUS.has(res.status) && !location))) {
        manual = false; current = url; curMethod = method; curBody = body; hops = 0;
        continue;
      }
      if (manual && REDIRECT_STATUS.has(res.status) && location && hops < maxRedirects) {
        let next;
        try { next = new URL(location, current).href; } catch { break; }
        if (!/^https?:/i.test(next)) break;
        // a login (a user's own OPDS server) is for that server only: another host never sees it
        if (reqHeaders.Authorization) { try { if (new URL(next).origin !== new URL(current).origin) { reqHeaders = { ...reqHeaders }; delete reqHeaders.Authorization; } } catch { /* keep it */ } }
        try { await res.body?.cancel?.(); } catch {}
        if (res.status === 303 || ((res.status === 301 || res.status === 302) && curMethod === 'POST')) { curMethod = 'GET'; curBody = undefined; }
        current = next; hops++;
        continue;
      }
      if (manual && REDIRECT_STATUS.has(res.status) && location) limitHit = true;
      break;
    }
    const buffer = await readCapped(res, maxBytes, current, truncate, terse);
    const reported = typeof res.url === 'string' && /^https?:\/\//i.test(res.url) ? res.url : null;
    return { ok: res.ok, status: res.status, url: hops ? current : (reported || current), contentType: res.headers.get('content-type') || '', buffer, redirects: hops, truncated: !!buffer.truncated, redirectLimit: limitHit, wwwAuthenticate: res.status === 401 ? (res.headers.get('www-authenticate') || '') : undefined };
  } catch (e) {
    if (e instanceof NetError) throw e;
    if (callerAborted) throw new NetError('aborted', 'aborted', { url, cause: e });
    if (ctrl.signal.aborted) throw new NetError('timeout', 'timeout after ' + timeout + ' ms', { url, cause: e });
    throw new NetError('network', (e && e.message) || String(e), { url, cause: e, code: e && e.code });
  } finally { clearTimeout(timer); if (signal) signal.removeEventListener('abort', onAbort); }
}

function sniffCharset(buffer, contentType, isXml) {
  const m = /charset\s*=\s*["']?([\w-]+)/i.exec(contentType || '');
  if (m) return m[1];
  const head = buffer.subarray(0, 2048).toString('latin1');
  if (isXml || /^\s*<\?xml/.test(head)) {
    const x = /<\?xml[^>]*encoding\s*=\s*["']([\w-]+)["']/i.exec(head);
    if (x) return x[1];
  }
  const h = /<meta[^>]+charset\s*=\s*["']?([\w-]+)/i.exec(head);
  if (h) return h[1];
  return 'utf-8';
}

function decodeBuffer(buffer, contentType, isXml) {
  let enc = sniffCharset(buffer, contentType, isXml).toLowerCase();
  if (enc === 'utf8') enc = 'utf-8';
  let text;
  try { text = new TextDecoder(enc, { fatal: false }).decode(buffer); }
  catch { text = buffer.toString('utf8'); }
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  return text;
}

/** Like fetchRaw, with the body decoded (charset from the header, the XML declaration or a meta tag) as `text`. */
async function fetchText(url, opts = {}) {
  const r = await fetchRaw(url, opts);
  r.text = decodeBuffer(r.buffer, r.contentType, !!opts.xml);
  delete r.buffer;
  return r;
}

/** The parsed JSON body; a status outside 2xx throws a NetError of kind 'http'. */
async function fetchJson(url, opts = {}) {
  const r = await fetchText(url, { ...opts, headers: { Accept: 'application/json', ...(opts.headers || {}) } });
  if (!r.ok) throw new NetError('http', `HTTP ${r.status} for ${url}`, { status: r.status, url });
  try { return JSON.parse(r.text); } catch { throw new NetError('parse', 'invalid JSON from ' + url, { url }); }
}

/** The body bytes; a status outside 2xx throws a NetError of kind 'http'. */
async function fetchBuffer(url, opts = {}) {
  const r = await fetchRaw(url, opts);
  if (!r.ok) throw new NetError('http', `HTTP ${r.status} for ${url}`, { status: r.status, url });
  return r.buffer;
}

/**
 * Run `fn(signal)` with a deadline: the signal aborts with Error(message) after `ms`; the timer is gone when `fn` settles.
 * An optional `signal` of the caller aborts it as well (with the caller's reason). This is the shape the Mediathek
 * modules use around a fetch they inject (the deadline then covers what `fn` awaits, a body streamed afterwards is
 * the caller's own business).
 */
async function withDeadline(ms, fn, { message = 'timeout', signal } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(new Error(message)), ms);
  const onAbort = () => ctrl.abort(signal.reason);
  if (signal) { if (signal.aborted) onAbort(); else signal.addEventListener('abort', onAbort, { once: true }); }
  try { return await fn(ctrl.signal); }
  finally { clearTimeout(timer); if (signal) signal.removeEventListener('abort', onAbort); }
}

module.exports = {
  BROWSER_UA, WIKI_UA, APP_UA, DEFAULT_MAX_BYTES,
  NetError, isNetError, isWebAddress, getNet,
  readCapped, fetchRaw, fetchText, fetchJson, fetchBuffer, sniffCharset, decodeBuffer, withDeadline,
};
