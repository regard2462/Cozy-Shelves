// Formats the app cannot read itself (.lit, .pdb, .lrf, .odt, .cbr …), opened through an installed calibre.
// calibre is not part of the app and is never copied or bundled: when it is installed, its command line tool
// ebook-convert turns such a file into an EPUB on the first opening, in a cache folder under userData (the key is
// path + size + modification time, so a changed file is converted again). The original is never touched.
// ebook-convert runs with its own configuration folder under userData (CALIBRE_CONFIG_DIRECTORY): the settings and the
// libraries of the user's own calibre are neither read nor changed. Without calibre these files are not listed.
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

/** Formats calibre converts and the app cannot read (extensions with the dot). */
const CONVERTIBLE = new Set(['.lit', '.lrf', '.lrx', '.pdb', '.pml', '.pmlz', '.rb', '.snb', '.tcr', '.odt', '.cbr', '.cb7', '.htmlz', '.txtz', '.chm']);
const EXE = process.platform === 'win32' ? 'ebook-convert.exe' : 'ebook-convert';
const MIN_SIZE = 512;

/** The places calibre is installed by the usual installers. */
function standardDirs(env = process.env, platform = process.platform) {
  if (platform === 'win32') {
    return [env.ProgramFiles, env['ProgramFiles(x86)'], env.ProgramW6432, env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Programs')]
      .filter(Boolean).map((d) => path.join(d, 'Calibre2'));
  }
  if (platform === 'darwin') return ['/Applications/calibre.app/Contents/MacOS'];
  return ['/usr/bin', '/usr/local/bin', '/opt/calibre', '/opt/calibre/bin', '/var/lib/flatpak/exports/bin'];
}

/** The ebook-convert program: the folder or file the user named in the settings, else the usual places. null when calibre is not installed. */
function findEbookConvert(override = '', { env = process.env, platform = process.platform } = {}) {
  const isFile = (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } };
  const o = String(override || '').trim();
  if (o) {
    if (isFile(o) && /ebook-convert/i.test(path.basename(o))) return o;
    const inDir = path.join(o, platform === 'win32' ? 'ebook-convert.exe' : 'ebook-convert');
    if (isFile(inDir)) return inDir;
    return null;   // a path that is set but wrong: no guessing, the settings say so
  }
  for (const d of standardDirs(env, platform)) {
    const p = path.join(d, platform === 'win32' ? 'ebook-convert.exe' : 'ebook-convert');
    if (isFile(p)) return p;
  }
  return null;
}

/** The time a conversion may take: two minutes at least, three seconds per MB more, a quarter of an hour at most. */
const budgetMs = (size) => Math.min(15 * 60000, Math.max(120000, 60000 + (size / 1048576) * 3000));

class Converter {
  /**
   * @param userData  the app's data folder: calibre-convert/ holds the cache and calibre's configuration
   * @param getPath   () → the path set in the settings ('' for the usual places)
   * @param getLang   () → 'de' or 'en': the language of the error messages
   * @param emit      (channel, payload) → to the renderer
   */
  constructor({ userData, getPath = () => '', getLang = () => 'de', emit = () => {}, spawnFn }) {
    this.base = path.join(userData, 'calibre-convert');
    this.cacheDir = path.join(this.base, 'cache');
    this.configDir = path.join(this.base, 'config');
    this.getPath = getPath;
    this.getLang = getLang;
    this.emit = emit;
    this.spawn = spawnFn || spawn;
    this.jobs = new Map();       // key → Promise
    this.chain = Promise.resolve();   // one conversion at a time: calibre is heavy
    this.found = undefined; this.foundAt = 0;
  }
  /** The ebook-convert program or null; looked up again every half minute (calibre may be installed while the app runs). */
  exe() {
    const now = Date.now();
    const ov = this.getPath() || '';
    if (this.found === undefined || this.foundOverride !== ov || now - this.foundAt > 30000) { this.found = findEbookConvert(ov); this.foundAt = now; this.foundOverride = ov; }
    return this.found;
  }
  /** Can files of this extension be listed (calibre is installed)? */
  canConvert(ext) { return CONVERTIBLE.has(String(ext || '').toLowerCase()) && !!this.exe(); }
  /** The extensions that can be listed now: none without calibre. */
  extensions() { return this.exe() ? CONVERTIBLE : new Set(); }
  keyOf(file, size, mtime) { return crypto.createHash('sha1').update(`${path.normalize(file).toLowerCase()}|${size}|${Math.round(mtime)}`).digest('hex').slice(0, 24); }
  cachedPath(key) { return path.join(this.cacheDir, key + '.epub'); }
  /** The converted EPUB when there is one for this file as it is now, else null. */
  cached(b) {
    if (!b || !b.convertFrom) return null;
    const p = this.cachedPath(this.keyOf(b.path, b.size, b.mtime));
    try { return fs.statSync(p).size > 0 ? p : null; } catch { return null; }
  }
  /**
   * The EPUB of a file, converted when it is not in the cache yet. Progress goes out as 'library:convert'
   * { id, state: 'start' | 'progress' | 'done' | 'error', percent, text }.
   */
  ensure(b) {
    const hit = this.cached(b);
    if (hit) return Promise.resolve(hit);
    const key = this.keyOf(b.path, b.size, b.mtime);
    if (this.jobs.has(key)) return this.jobs.get(key);
    const run = () => this.convert(b, key);
    const p = this.chain.then(run, run).finally(() => this.jobs.delete(key));
    this.chain = p.catch(() => {});
    this.jobs.set(key, p);
    return p;
  }
  convert(b, key) {
    const exe = this.exe();
    const L = (de, en) => (this.getLang() === 'en' ? en : de);
    const send = (state, extra = {}) => { try { this.emit('library:convert', { id: b.id, state, ...extra }); } catch { /* the window is gone */ } };
    if (!exe) { const e = new Error(L('calibre ist nicht installiert (ebook-convert nicht gefunden).', 'calibre is not installed (ebook-convert not found).')); e.code = 'NOCALIBRE'; return Promise.reject(e); }
    try { fs.statSync(b.path); } catch { return Promise.reject(new Error(L('Die Datei ist nicht mehr da.', 'The file is gone.'))); }
    fs.mkdirSync(this.cacheDir, { recursive: true });
    fs.mkdirSync(this.configDir, { recursive: true });
    const out = path.join(this.cacheDir, key + '.partial.epub');
    const final = this.cachedPath(key);
    try { fs.rmSync(out, { force: true }); } catch { /* none */ }
    // calibre's own cache and temp files go under the app's folder as well
    const env = { ...process.env, CALIBRE_CONFIG_DIRECTORY: this.configDir, CALIBRE_CACHE_DIRECTORY: path.join(this.base, 'tmp'), CALIBRE_NO_UPDATE_CHECK: '1' };
    fs.mkdirSync(env.CALIBRE_CACHE_DIRECTORY, { recursive: true });
    send('start', { percent: 0 });
    return new Promise((resolve, reject) => {
      let child, tail = '', done = false, timer = null;
      const finish = (err) => {
        if (done) return; done = true; clearTimeout(timer);
        if (err) { try { fs.rmSync(out, { force: true }); } catch { /* none */ } send('error', { text: err.message }); reject(err); return; }
        try { fs.renameSync(out, final); } catch (e) { send('error', { text: e.message }); reject(e); return; }
        send('done', { percent: 100 });
        resolve(final);
      };
      try { child = this.spawn(exe, [b.path, out], { env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }); }
      catch (e) { finish(e); return; }
      const budget = budgetMs(b.size);
      const kill = () => {
        try { child.kill(); } catch { /* gone */ }
        // ebook-convert starts helper processes: on Windows the tree this one started goes with it
        if (process.platform === 'win32' && child.pid) { try { spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }); } catch { /* gone */ } }
      };
      timer = setTimeout(() => { kill(); finish(new Error(L(`Die Umwandlung mit calibre hat zu lange gedauert (mehr als ${Math.round(budget / 60000)} Minuten).`, `The conversion with calibre took too long (more than ${Math.round(budget / 60000)} minutes).`))); }, budget);
      const onData = (chunk) => {
        const lines = (tail + chunk.toString('utf8')).split(/[\r\n]+/);
        tail = lines.pop();
        for (const line of lines) {
          const m = /^\s*(\d{1,3}(?:\.\d+)?)%\s*(.*)$/.exec(line);
          if (m) send('progress', { percent: Math.min(99, Math.round(+m[1])), text: m[2].slice(0, 120) });
        }
      };
      child.stdout?.on('data', onData);
      let errText = '';
      child.stderr?.on('data', (c) => { errText = (errText + c.toString('utf8')).slice(-600); });
      child.on('error', (e) => finish(e));
      child.on('close', (code) => {
        let ok = false;
        try { ok = fs.statSync(out).size > 0; } catch { /* no output */ }
        if (code === 0 && ok) finish(null);
        else finish(new Error(`${L('calibre konnte die Datei nicht umwandeln', 'calibre could not convert the file')}${errText ? ': ' + errText.trim().split(/\r?\n/).filter(Boolean).slice(-2).join(' ') : ` (${L('Code', 'code')} ${code})`}`));
      });
    });
  }
  /** Removes the cached files nobody asks for any more. @param keep Set of cache keys of the files in the library */
  prune(keep) {
    let names = [];
    try { names = fs.readdirSync(this.cacheDir); } catch { return 0; }
    let n = 0;
    for (const f of names) {
      const key = f.replace(/(\.partial)?\.epub$/, '');
      if (this.jobs.has(key)) continue;   // a conversion is writing it right now
      if (f.endsWith('.epub') && !f.includes('.partial') && keep.has(key)) continue;
      try { fs.rmSync(path.join(this.cacheDir, f), { force: true }); n++; } catch { /* in use */ }
    }
    return n;
  }
  /** Is something converting right now? */
  busy() { return this.jobs.size > 0; }
}

module.exports = { CONVERTIBLE, MIN_SIZE, standardDirs, findEbookConvert, budgetMs, Converter };
