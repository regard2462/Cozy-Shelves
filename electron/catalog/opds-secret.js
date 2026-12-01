// The password of the user's own OPDS catalogue (settings catalogOpds, e.g. a calibre content server) is kept sealed
// with the system's key store (Electron safeStorage: DPAPI on Windows, the keychain on macOS, libsecret on Linux) in
// catalogOpds.passwordEnc, never as plain text in settings.json, and the page never sees it: it only learns whether a
// password is stored (hasPassword). Without a key store (a Linux session without one) it stays as plain text, as before.
const KEEP = '\u0000keep';   // what the form sends when the field was left empty while a password is stored

let safe;
function store() {
  if (safe === undefined) {
    try { const s = require('electron').safeStorage; safe = s && s.isEncryptionAvailable() ? s : null; } catch { safe = null; }
  }
  return safe;
}

/** A settings patch from the page: the password in it is sealed before it is merged (KEEP leaves the stored one). */
function sealPatch(patch) {
  const c = patch && patch.catalogOpds;
  if (!c || typeof c !== 'object' || !('password' in c)) return patch;
  const next = { ...c };
  if (next.password === KEEP) { delete next.password; delete next.passwordEnc; }
  else {
    const pw = String(next.password || '');
    const s = store();
    if (pw && s) { next.passwordEnc = s.encryptString(pw).toString('base64'); next.password = ''; }
    else next.passwordEnc = '';
  }
  return { ...patch, catalogOpds: next };
}

/** The settings as the page gets them: no password, only whether one is stored. */
function redact(settings) {
  const c = settings && settings.catalogOpds;
  if (!c) return settings;
  return { ...settings, catalogOpds: { url: c.url || '', user: c.user || '', password: '', hasPassword: !!(c.password || c.passwordEnc) } };
}

/** The password for a request to the catalogue. */
function passwordOf(c) {
  if (c && c.passwordEnc) {
    const s = store();
    if (s) { try { return s.decryptString(Buffer.from(c.passwordEnc, 'base64')); } catch { return ''; } }
    return '';
  }
  return String((c && c.password) || '');
}

module.exports = { KEEP, sealPatch, redact, passwordOf };
