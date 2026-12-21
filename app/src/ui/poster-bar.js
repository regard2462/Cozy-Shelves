// The bar at the bottom while a poster is in the hand (world/posters.js): its size, its angle, hang it, put it away.
// With the mouse caught it is a legend of the keys, on a touch screen its buttons do the work. Also the mouse wheel
// and the keys of that moment (main.js asks onKey first).
//   wheel size · Shift + wheel angle · R the next 45° · click or E hang · right click, X or Esc put away
import { h, clear } from '../core/dom.js';
import { tr } from '../core/i18n.js';

export class PosterBar {
  constructor(root, ctx, world) {
    this.ctx = ctx; this.po = world.posters; this.world = world;
    this.el = h('div.poster-bar.hidden'); root.appendChild(this.el);
    this.po.onCarry = (c) => this.draw(c);
    document.addEventListener('wheel', (e) => {
      if (!this.active) return;
      const n = Math.sign(e.deltaY || e.deltaX); if (!n) return;   // (Shift turns the wheel sideways on some systems)
      e.preventDefault();
      if (e.shiftKey) this.po.rotate(-n * 5); else this.po.scale(-n);
    }, { passive: false, capture: true });
    document.addEventListener('contextmenu', (e) => { if (this.active) { e.preventDefault(); this.cancel(); } });
    ctx.bus.on('i18n:change', () => this.draw(this.po.carry));
  }
  get active() { return !!this.po.carry && this.world.player.enabled; }
  cancel() { if (this.po.cancel()) this.ctx.audio?.sfx?.('close'); }
  hang() { if (this.po.place()) this.ctx.audio?.sfx?.('page'); else this.ctx.toast?.(tr({ de: 'Hier passt das Bild nicht hin. Suche ein freies Stück Wand.', en: 'The picture does not fit here. Look for a free piece of wall.' })); }
  /** A key while the poster is in the hand; true when it was used here. */
  onKey(e) {
    if (!this.active || e.ctrlKey || e.metaKey || e.altKey) return false;
    switch (e.code) {
      case 'Escape': case 'KeyX': case 'Delete': this.cancel(); return true;
      case 'KeyE': case 'Enter': this.hang(); return true;
      case 'KeyR': this.po.eighth(e.shiftKey ? -1 : 1); return true;
      default:
        if (e.key === '+' || e.code === 'NumpadAdd') { this.po.scale(1); return true; }
        if (e.key === '-' || e.code === 'NumpadSubtract') { this.po.scale(-1); return true; }
        return false;
    }
  }
  draw(c) {
    clear(this.el); this.el.classList.toggle('hidden', !c);
    document.documentElement.classList.toggle('poster-in-hand', !!c);
    if (!c) return;
    const b = (label, title, on, cls = '') => h('button.pb-btn', { type: 'button', class: cls, title, 'aria-label': title, onpointerdown: (e) => e.stopPropagation(), onclick: (e) => { e.stopPropagation(); on(); e.currentTarget?.blur?.(); } }, label);
    const cm = (v) => Math.round(v * 100), p = c.poster;
    this.el.append(
      h('span.pb-group', b('−', tr({ de: 'Kleiner', en: 'Smaller' }), () => this.po.scale(-1)),
        h('span.pb-val', h('b', `${cm(p.w)} × ${cm(p.w * p.ratio)} cm`), h('small', tr({ de: 'Mausrad', en: 'Mouse wheel' }))),
        b('+', tr({ de: 'Größer', en: 'Larger' }), () => this.po.scale(1))),
      h('span.pb-group', b('↺', tr({ de: '45° nach links', en: '45° to the left' }), () => this.po.eighth(1)),
        h('span.pb-val', h('b', `${Math.round(p.rot)}°`), h('small', tr({ de: 'R · Umschalt + Rad', en: 'R · Shift + wheel' }))),
        b('↻', tr({ de: '45° nach rechts', en: '45° to the right' }), () => this.po.eighth(-1))),
      h('span.pb-group', b(tr({ de: 'Aufhängen', en: 'Hang' }), tr({ de: 'Aufhängen (Klick oder E)', en: 'Hang (click or E)' }), () => this.hang(), 'primary'),
        b(tr({ de: 'Weglegen', en: 'Put away' }), tr({ de: 'Weglegen (Rechtsklick oder X)', en: 'Put away (right click or X)' }), () => this.cancel())),
    );
  }
}
