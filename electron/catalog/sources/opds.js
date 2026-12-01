// "Eigene Quelle": the OPDS catalogue the user typed in (settings catalogOpds: { url, user, password }), for instance the content
// server of calibre (calibre-server, http://host:8080/opds), Kavita, COPS or any other OPDS 1.x feed. Browse (the newest books, all
// books by title), search through the catalogue's own search link, download into the library like every other drawer.
// The login (Basic or Digest, http-auth.js) goes only to the server of the address entered here.
'use strict';
const crypto = require('crypto');
const U = require('./util');
const C = require('../../feeds/common');
const X = require('../xml');
const { parseOpds } = require('../opds');

const FEED_ACCEPT = 'application/atom+xml, application/xml;q=0.9, */*;q=0.5';
const MAX_SUBFEEDS = 6;
// the language of the interface for the notes and errors (set at the start of every call: the catalogue code gives sources no language)
let LANG = 'de';
const t = (de, en) => (LANG === 'en' ? en : de);
const PAGES = new Map();   // "<start url>|<query>" → [url of page 1, url of page 2 …]: the next links, kept for the pages asked for in turn

const configOf = (settings) => {
  const c = (settings && settings.get && settings.get('catalogOpds')) || {};
  return { url: String(c.url || '').trim(), user: String(c.user || ''), password: require('../opds-secret').passwordOf(c) };
};
/** The address as the user wrote it, made a web address ("calibre.local:8080/opds" → http://…). */
function normalizeUrl(u) {
  let s = String(u || '').trim();
  if (!s) return '';
  if (!/^https?:\/\//i.test(s)) s = (/^[\w.-]+(:\d+)?([/?#]|$)/.test(s) ? 'http://' : '') + s;
  try { const x = new URL(s); return /^https?:$/.test(x.protocol) ? x.href : ''; } catch { return ''; }
}

async function fetchFeed(net, url) {
  // no-store: a catalogue that changes (a book added in calibre) must not come from the browser cache
  const r = await net.text(url, { xml: true, ttl: 0, cache: 'no-store', headers: { Accept: FEED_ACCEPT } });
  if (r.status === 401) throw new Error(t('Der Server verlangt eine Anmeldung. Benutzer und Passwort stimmen nicht oder fehlen.', 'The server asks for a login. User and password are wrong or missing.'));
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  let feed;
  try { feed = parseOpds(r.text, r.url || url); } catch { throw new Error(t('Das ist kein OPDS-Katalog. Bei calibre endet die Adresse auf /opds.', 'This is no OPDS catalogue. With calibre the address ends in /opds.')); }
  return feed;
}

/** The books of a feed. A feed that only lists other feeds (letters, authors) gives the books of its first few. */
async function booksOf(net, feed, depth = 0) {
  if (feed.publications.length || !feed.navigation.length || depth >= 2) return { pubs: feed.publications, next: feed.next };
  const subs = feed.navigation.filter((n) => n.href).slice(0, MAX_SUBFEEDS);
  const out = [];
  for (const n of subs) {
    try {
      const f = await fetchFeed(net, n.href);
      const r = await booksOf(net, f, depth + 1);
      out.push(...r.pubs);
    } catch { /* one letter that does not load */ }
  }
  return { pubs: out, next: null };
}

const RE_NEW = /sort\/new|\bnew|neu|recent|latest|zuletzt|jüngste/i;
const RE_ALL = /sort\/title|titel|title|\ball\b|alle|a-z/i;
/** The entry of the start feed a chip stands for. */
function pickNav(root, id) {
  const navs = root.navigation.filter((n) => n.href);
  if (!navs.length) return null;
  const re = id === 'new' ? RE_NEW : RE_ALL;
  return navs.find((n) => re.test(`${(n.rel || []).join(' ')} ${n.title}`)) || (id === 'new' ? navs[0] : navs[Math.min(1, navs.length - 1)]);
}

/** The address of a search for `q`: from the start feed's search link (a template, or an OpenSearch description). */
async function searchUrl(net, root, q) {
  const link = root.links.find((l) => l.rel.includes('search') && l.href);
  if (!link) throw new Error(t('Dieser Katalog hat keine Suche. Stöbern geht trotzdem.', 'This catalogue has no search. Browsing still works.'));
  const SLOT = /(?:\{|%7B)searchTerms\??(?:\}|%7D)/gi;
  const OTHER = /(?:\{|%7B)[^{}%]*\?(?:\}|%7D)/gi;   // optional slots ({startPage?}, {language?}) stay empty
  const fill = (tpl) => tpl.replace(SLOT, encodeURIComponent(q)).replace(OTHER, '').replace(/(?:\{|%7B)startPage(?:\}|%7D)/gi, '1');
  if (new RegExp(SLOT.source, 'i').test(link.href)) return fill(link.href);
  // an OpenSearch description document: <Url type="application/atom+xml" template="…{searchTerms}…"/>
  const r = await net.text(link.href, { xml: true, ttl: 0, headers: { Accept: 'application/opensearchdescription+xml, application/xml, */*;q=0.5' } });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const doc = X.parseXml(r.text);
  const urls = doc ? X.findAll(doc, 'Url') : [];
  const best = urls.find((u) => /atom|opds/i.test(X.attr(u, 'type') || '')) || urls[0];
  const tpl = best && X.attr(best, 'template');
  if (!tpl) throw new Error(t('Die Suche des Katalogs ist nicht lesbar.', 'The search of the catalogue cannot be read.'));
  return new URL(fill(tpl), link.href).href;
}

function fromPublication(pub, base) {
  const formats = [];
  for (const l of pub.acquisition) {
    // calibre names the format in the address (/get/epub/12/lib) when the type is one of its own
    const type = U.typeOf(l.type) || U.typeOf((/\/get\/([a-z0-9]+)\//i.exec(l.href || '') || [])[1]);
    if (!type || type === 'audio-rss' || !l.href || formats.some((f) => f.type === type)) continue;
    formats.push({ type, url: l.href, label: type === 'mobi' ? 'MOBI / AZW3' : type.toUpperCase() });
  }
  const id = crypto.createHash('sha1').update(String(pub.id || pub.title) + '|' + base).digest('hex').slice(0, 16);
  const summary = pub.summary || (pub.content ? U.stripTags(pub.content.value) : '');
  return U.mkItem('opds', id, {
    title: pub.title, author: pub.authors.map((a) => a.name).filter(Boolean).join(', '), year: pub.issued && /^\d{4}/.test(pub.issued) ? String(pub.issued).slice(0, 4) : null,
    language: U.langCode(pub.language), subjects: pub.subjects.map((s) => s.name), cover: pub.thumbnail || pub.cover, description: summary,
    formats, license: pub.rights || null, canRead: false, meta: { publisher: pub.publisher || null },
  });
}

/** With a login the covers are fetched here and embedded: the page cannot send the login with an <img>. */
async function embedCovers(net, items, hasLogin) {
  if (!hasLogin) return items;
  let i = 0;
  const work = async () => {
    for (; i < items.length;) {
      const it = items[i++];
      if (!it.cover || /^data:/.test(it.cover)) continue;
      try {
        const r = await net.raw(it.cover, { timeout: 15000, cache: 'no-store' });
        if (r.ok && /^image\//i.test(r.contentType) && r.buffer.length < 3e6) it.cover = `data:${r.contentType.split(';')[0]};base64,${r.buffer.toString('base64')}`;
        else it.cover = null;
      } catch { it.cover = null; }
    }
  };
  await Promise.all([work(), work(), work(), work()]);
  return items;
}

const source = {
  id: 'opds', name: 'OPDS / calibre', icon: '🔗', kind: 'books', lang: ['de', 'en'], canSearch: true, config: 'opds',
  description: {
    de: 'Der OPDS-Katalog deiner Wahl, zum Beispiel der Inhaltsserver von calibre (Adresse endet auf /opds). Adresse, Benutzer und Passwort oben eintragen.',
    en: 'The OPDS catalogue of your choice, for instance the content server of calibre (the address ends in /opds). Enter the address, user and password above.',
  },
  chips: [
    { id: 'new', label: { de: 'Neueste', en: 'Newest' } },
    { id: 'all', label: { de: 'Alle Bücher', en: 'All books' } },
  ],

  async browse(browseId, opts, { net, settings }) {
    LANG = settings?.get?.('language') === 'en' ? 'en' : 'de';
    const cfg = configOf(settings);
    const start = normalizeUrl(cfg.url);
    if (!start) return U.result([], { page: 1, hasMore: false, note: t('Noch keine Adresse eingetragen. Oben die Adresse des Katalogs speichern, bei calibre zum Beispiel http://192.168.0.5:8080/opds.', 'No address yet. Save the address of the catalogue above, with calibre for instance http://192.168.0.5:8080/opds.') });
    const p = U.page(opts);
    const key = `${start}|browse:${browseId || 'new'}`;
    let url = p > 1 ? PAGES.get(key)?.[p] : null;
    if (p > 1 && !url) return U.result([], { page: p, hasMore: false });
    if (!url) {
      const root = await fetchFeed(net, start);
      if (root.publications.length) url = start;
      else { const nav = pickNav(root, browseId || 'new'); if (!nav) return U.result([], { page: 1, hasMore: false, note: t('Der Katalog ist leer.', 'The catalogue is empty.') }); url = nav.href; }
    }
    const feed = await fetchFeed(net, url);
    const r = await booksOf(net, feed);
    const pages = PAGES.get(key) || []; pages[p] = url; if (r.next) pages[p + 1] = r.next; PAGES.set(key, pages);
    const items = await embedCovers(net, r.pubs.map((x) => fromPublication(x, start)).filter((i) => i.formats.length), !!cfg.user);
    return U.result(items, { total: null, page: p, hasMore: !!r.next });
  },

  async search(query, opts, { net, settings }) {
    LANG = settings?.get?.('language') === 'en' ? 'en' : 'de';
    const cfg = configOf(settings);
    const start = normalizeUrl(cfg.url);
    const q = U.norm(query);
    if (!start) return U.result([], { page: 1, hasMore: false, note: t('Noch keine Adresse eingetragen. Oben die Adresse des Katalogs speichern.', 'No address yet. Save the address of the catalogue above.') });
    const p = U.page(opts);
    const key = `${start}|search:${q.toLowerCase()}`;
    let url = p > 1 ? PAGES.get(key)?.[p] : null;
    if (p > 1 && !url) return U.result([], { page: p, hasMore: false });
    if (!url) url = await searchUrl(net, await fetchFeed(net, start), q);
    const feed = await fetchFeed(net, url);
    const r = await booksOf(net, feed);
    const pages = PAGES.get(key) || []; pages[p] = url; if (r.next) pages[p + 1] = r.next; PAGES.set(key, pages);
    const items = await embedCovers(net, r.pubs.map((x) => fromPublication(x, start)).filter((i) => i.formats.length), !!cfg.user);
    return U.result(items, { total: null, page: p, hasMore: !!r.next });
  },
};

/** The origin of the entered address, for the login (catalog/index.js credentials). */
function originOf(settings) {
  try { return new URL(normalizeUrl(configOf(settings).url)).origin; } catch { return null; }
}

module.exports = { ...source, configOf, normalizeUrl, originOf, fromPublication, pickNav, booksOf, searchUrl, fetchFeed };
