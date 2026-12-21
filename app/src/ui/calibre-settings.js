// Settings → Bücherordner: calibre. The departments of each calibre library found in a books folder (tags, authors, series,
// publisher or language) and the installed calibre that opens formats the app cannot read (.lit, .pdb, .lrf, .odt, .cbr …).
// calibre is not part of the app: nothing here works without it being installed, and nothing in it is ever changed
// (electron/library/calibre.js, calibre-tools.js). Desktop only.
import { h, clear } from '../core/dom.js';
import { tr } from '../core/i18n.js';

const T = (de, en, vars) => tr({ de, en }, vars);
const GROUP_LABEL = {
  tags: () => T('Schlagwörter (Tags)', 'Tags'), authors: () => T('Autoren', 'Authors'), series: () => T('Reihen', 'Series'),
  publisher: () => T('Verlage', 'Publishers'), language: () => T('Sprachen', 'Languages'),
  rating: () => T('Bewertung (Sterne)', 'Rating (stars)'), letter: () => T('Autoren von A bis Z', 'Authors from A to Z'),
};

/**
 * @param ui { api, note(text), groupTitle(text), keep(off) }: the primitives of app/src/ui/settings.js
 * @returns the rows of the section, or an empty list while neither a calibre library nor calibre itself is there
 */
export function calibreSettingsRows({ api, note, groupTitle, keep, onFolders = () => {} }) {
  const box = h('div.calibre-set');
  let info = null, off = null;
  const draw = () => {
    if (!box.isConnected && info) return;
    clear(box);
    if (!info) return;
    const libs = info.libraries || [];
    const found = info.tools?.path;
    box.append(groupTitle('calibre'));
    // libraries of the installed calibre that are not on the shelves yet
    for (const root of info.known || []) {
      const add = h('button.btn.small', { type: 'button', onclick: async () => { add.disabled = true; let folders = null; try { folders = await api.invoke('calibre:add', root); } catch { /* gone */ } if (folders) onFolders(folders); else add.disabled = false; } }, '＋ ' + T('In die Regale stellen', 'Put on the shelves'));
      box.append(h('div.setting', h('label', T('Bibliothek gefunden: {p}', 'Library found: {p}', { p: root })), h('div.ctl', add)));
    }
    for (const l of libs) {
      const sel = h('select.input', { onchange: async () => { sel.disabled = true; try { await api.invoke('calibre:setGroup', l.folder, sel.value); } catch { /* the folder is gone */ } sel.disabled = false; } },
        (info.groups || []).map((g) => h('option', { value: g, selected: g === l.by }, GROUP_LABEL[g]?.() || g)),
        // the columns the user made in calibre
        (l.columns || []).filter((c) => c.type !== 'datetime').map((c) => h('option', { value: c.key, selected: c.key === l.by }, T('Spalte „{n}“', 'Column “{n}”', { n: c.name }))));
      const reads = (l.columns || []).filter((c) => c.type === 'bool' || c.type === 'datetime');
      const readSel = reads.length ? h('select.input', { onchange: async () => { readSel.disabled = true; try { await api.invoke('calibre:setRead', l.folder, readSel.value); } catch { /* the folder is gone */ } readSel.disabled = false; } },
        h('option', { value: 'none', selected: !l.read }, T('nicht übernehmen', 'do not use')),
        reads.map((c) => h('option', { value: c.key, selected: c.key === l.read }, T('Spalte „{n}“', 'Column “{n}”', { n: c.name })))) : null;
      box.append(h('div.setting', h('label', T('Abteilungen aus', 'Departments from')), h('div.ctl', sel)),
        readSel ? h('div.setting', h('label', T('Gelesen aus', 'Read from')), h('div.ctl', readSel)) : '',
        h('p.settings-note.small.muted.calibre-lib', `${l.root} · ${T('{n} Bücher', '{n} books', { n: l.books })}${l.source === 'opf' ? ' · ' + T('aus den OPF-Dateien (Datenbank gesperrt)', 'from the OPF files (database locked)') : ''}`));
    }
    if (libs.length) box.append(note(T(
      'Eine calibre-Bibliothek wird gelesen, nicht verändert: ein Eintrag je Buch (EPUB vor AZW3, MOBI, PDF), Metadaten und Titelbild aus calibre. Bücher ohne die gewählte Angabe stehen in einer eigenen Abteilung am Ende. Reihen stehen in der Reihenfolge ihrer Bände.',
      'A calibre library is read and never changed: one entry per book (EPUB before AZW3, MOBI, PDF), with calibre\'s metadata and cover. Books without the chosen field stand in a department of their own at the end. Series stand in the order of their volumes.')));
    const input = h('input.input', { type: 'text', value: info.tools?.override || '', placeholder: T('Standardort', 'Usual place'), spellcheck: 'false', style: { width: '260px' } });
    const save = h('button.btn.small', { type: 'button', onclick: async () => { save.disabled = true; try { info = await api.invoke('calibre:setPath', input.value); } catch { /* ignore */ } draw(); } }, T('Übernehmen', 'Apply'));
    box.append(
      h('div.setting', h('label', T('Installiertes calibre', 'Installed calibre')), h('div.ctl', h('span.small.muted', found ? found : T('nicht gefunden', 'not found')))),
      h('div.setting', h('label', T('Ordner von calibre', 'calibre folder')), h('div.ctl', input, save)),
      note(T(
        'calibre gehört nicht zu Cozy Shelves und wird nur benutzt, wenn es installiert ist: Dateien wie .lit, .pdb, .lrf, .odt, .cbr oder .htmlz erscheinen dann als Bücher und werden beim ersten Öffnen mit calibre in ein EPUB umgewandelt (im Datenordner der App, das Original bleibt unberührt). Deine eigene calibre-Bibliothek und ihre Einstellungen werden dabei nicht angefasst. Ohne calibre erscheinen diese Dateien nicht.',
        'calibre is not part of Cozy Shelves and is only used when it is installed: files such as .lit, .pdb, .lrf, .odt, .cbr or .htmlz then appear as books and are converted to EPUB with calibre when first opened (in the app\'s data folder, the original stays untouched). Your own calibre library and its settings are not touched. Without calibre these files do not appear.')));
  };
  const load = async () => { try { info = await api.invoke('calibre:info'); } catch { info = null; } draw(); };
  load();
  // a scan that finishes brings new libraries and new numbers
  off = api.on?.('library:update', () => { clearTimeout(load.t); load.t = setTimeout(load, 600); });
  keep(() => { try { off?.(); } catch { /* gone */ } clearTimeout(load.t); });
  return [box];
}
