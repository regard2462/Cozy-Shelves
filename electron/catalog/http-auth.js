// HTTP Basic and Digest authentication for the one server the user typed in (a calibre content server, or any OPDS
// catalogue with a password). calibre-server answers with Digest on plain http (its default) and with Basic over TLS, and
// the network layer of Electron does not answer such challenges for net.fetch, so the answer is built here.
// The user name and password go only to the origin the user entered, never to another host (see `credentials`).
'use strict';
const crypto = require('crypto');

const md5 = (s) => crypto.createHash('md5').update(s).digest('hex');
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

/** The first challenge of a WWW-Authenticate header the app can answer: { scheme: 'digest' | 'basic', realm, nonce, … } or null. */
function parseChallenge(header) {
  const h = String(header || '');
  const digest = /Digest\s+([^]*)/i.exec(h);
  if (digest) {
    const ch = { scheme: 'digest' };
    const re = /([a-z][\w-]*)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^\s,]+))/gi;
    let m;
    while ((m = re.exec(digest[1]))) ch[m[1].toLowerCase()] = (m[2] ?? m[3]).replace(/\\(.)/g, '$1');
    // another challenge after this one in the same header ("Digest …, Basic realm=…") has no nonce of its own: stop there
    if (ch.nonce) return ch;
  }
  const basic = /Basic\s+(?:realm\s*=\s*"?([^",]*)"?)?/i.exec(h);
  return basic ? { scheme: 'basic', realm: basic[1] || '' } : null;
}

/** The Authorization header of a Digest answer (RFC 7616 / 2617, qop=auth or none; MD5, MD5-sess and SHA-256). */
function digestHeader({ user, password }, ch, method, uri, nc, cnonce) {
  const alg = String(ch.algorithm || 'MD5').toUpperCase();
  const H = alg.startsWith('SHA-256') ? sha256 : md5;
  let ha1 = H(`${user}:${ch.realm || ''}:${password}`);
  if (alg.endsWith('-SESS')) ha1 = H(`${ha1}:${ch.nonce}:${cnonce}`);
  const ha2 = H(`${method}:${uri}`);
  const qop = String(ch.qop || '').split(',').map((x) => x.trim()).includes('auth') ? 'auth' : '';
  const ncs = String(nc).padStart(8, '0');
  const response = qop ? H(`${ha1}:${ch.nonce}:${ncs}:${cnonce}:${qop}:${ha2}`) : H(`${ha1}:${ch.nonce}:${ha2}`);
  const q = (v) => `"${String(v).replace(/(["\\])/g, '\\$1')}"`;
  const parts = [`username=${q(user)}`, `realm=${q(ch.realm || '')}`, `nonce=${q(ch.nonce)}`, `uri=${q(uri)}`, `algorithm=${ch.algorithm || 'MD5'}`, `response=${q(response)}`];
  if (qop) parts.push(`qop=${qop}`, `nc=${ncs}`, `cnonce=${q(cnonce)}`);
  if (ch.opaque != null) parts.push(`opaque=${q(ch.opaque)}`);
  return 'Digest ' + parts.join(', ');
}
const basicHeader = ({ user, password }) => 'Basic ' + Buffer.from(`${user}:${password}`, 'utf8').toString('base64');

/** The answer to the last challenge of each origin, so that the next requests carry it at once. */
class AuthCache {
  constructor() { this.byOrigin = new Map(); }
  static originOf(url) { try { return new URL(url).origin; } catch { return null; } }
  static uriOf(url) { try { const u = new URL(url); return u.pathname + u.search; } catch { return '/'; } }
  /** The Authorization header for a request, from what was learned before; null when nothing is known yet. */
  header(url, method, cred) {
    const st = this.byOrigin.get(AuthCache.originOf(url));
    if (!st || !cred) return null;
    if (st.scheme === 'basic') return basicHeader(cred);
    st.nc++;
    return digestHeader(cred, st.ch, String(method || 'GET').toUpperCase(), AuthCache.uriOf(url), st.nc, crypto.randomBytes(8).toString('hex'));
  }
  /** Takes a challenge from a 401 answer. @returns true when it can be answered (the request is worth repeating) */
  learn(url, wwwAuthenticate) {
    const ch = parseChallenge(wwwAuthenticate);
    const origin = AuthCache.originOf(url);
    if (!ch || !origin) return false;
    this.byOrigin.set(origin, { scheme: ch.scheme, ch, nc: 0 });
    return true;
  }
  forget(url) { this.byOrigin.delete(AuthCache.originOf(url)); }
}

/**
 * Runs `call(extraHeaders)` for a request to `url` with the credentials for it (if any): the first request carries what
 * was learned before, a 401 with a challenge is answered once. `call` returns a result with `status` and either a
 * `headers` Headers (fetch Response) or `wwwAuthenticate` (feeds/common.js fetchRaw).
 */
async function authorized(cache, cred, url, method, call) {
  if (!cred || !cred.user) return call({});
  const first = cache.header(url, method, cred);
  const res = await call(first ? { Authorization: first } : {});
  if (res && res.status === 401) {
    const www = res.wwwAuthenticate || (res.headers && typeof res.headers.get === 'function' ? res.headers.get('www-authenticate') : '');
    if (www && cache.learn(url, www)) {
      try { await res.body?.cancel?.(); } catch { /* the body is not needed */ }
      const again = cache.header(url, method, cred);
      return call(again ? { Authorization: again } : {});
    }
  }
  return res;
}

module.exports = { parseChallenge, digestHeader, basicHeader, AuthCache, authorized };
