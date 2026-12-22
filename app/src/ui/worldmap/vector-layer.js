// The detailed world map (from zoom 7.5 on) drawn from vector tiles: MapLibre as a layer in Leaflet's map (osm-view.js).
// Lines and names are drawn anew at every zoom, so they stay sharp where the picture tiles got blurred between two
// levels; the names are in the language of the interface, and the dark theme has colours of its own (vector-style.js).
//   MapLibre (about 1.5 MB with its worker) is loaded with the first world map of a session. It draws only; the
// mouse, the keys, touch and the controller stay with Leaflet, and MapLibre's camera follows Leaflet's view.
//   It needs WebGL 2 and the connection to tiles.openfreemap.org. Where one of them is missing the layer says so once
// (onFail) and osm-view.js shows OpenStreetMap's picture tiles instead.
import L from 'leaflet';
import { vectorStyle, VECTOR_ATTRIBUTION } from './vector-style.js';

const PAD = 0.12;            // drawn beyond each edge of the map (share of its size), so a drag shows no bare edge
const PATIENCE = 12000;      // ms without a single tile until the picture tiles take over
const WORKER = new URL('./dist/map-worker.js', document.baseURI).href;

let library = null;
/** MapLibre, loaded once (osm-view.js asks for it ahead, when the panel opens: the first streets wait less). */
export const loadLibrary = () => (library ||= import('maplibre-gl').then((lib) => { lib.setWorkerUrl(WORKER); lib.setWorkerCount(2); lib.prewarm(); return lib; }, (e) => { library = null; throw e; }));

export const VectorLayer = L.Layer.extend({
  // opts: { theme, lang, onReady(), onFail(reason) }
  initialize(opts) { L.setOptions(this, { attribution: VECTOR_ATTRIBUTION, ...opts }); this.ready = false; this.failed = false; },

  onAdd(map) {
    this._map = map;
    const el = this._el = L.DomUtil.create('div', 'wm-vector leaflet-zoom-animated', map.getPane('tilePane'));
    this._place();
    map.on('move', this._follow, this).on('moveend resize', this._settle, this).on('zoomanim', this._zoomAnim, this);
    this._start(el).catch((e) => this._fail(e?.message || String(e)));
  },
  onRemove(map) {
    map.off('move', this._follow, this).off('moveend resize', this._settle, this).off('zoomanim', this._zoomAnim, this);
    clearTimeout(this._timer);
    const gl = this._gl; this._gl = null; this.ready = false;
    try { gl?.remove(); } catch (e) { console.warn('[worldmap] vector map', e?.message || e); }
    this._el.remove(); this._el = null;
  },

  async _start(el) {
    const gone = () => this._el !== el;
    this._timer = setTimeout(() => { if (!this.ready) this._fail('no tile in time'); }, PATIENCE);
    const lib = await loadLibrary();
    if (gone()) return;
    const gl = this._gl = new lib.Map({
      container: el, style: vectorStyle(this.options.theme, this.options.lang), ...this._camera(),
      interactive: false, attributionControl: false, renderWorldCopies: true, fadeDuration: 150, maxZoom: 20,
      pixelRatio: Math.min(2, window.devicePixelRatio || 1), localIdeographFontFamily: 'sans-serif', maxTileCacheSize: 60,
    });
    gl.on('data', (e) => {
      if (this.ready || e.sourceId !== 'osm' || !e.tile) return;
      this.ready = true; clearTimeout(this._timer);
      this.options.onReady?.();
    });
    // a single tile or a range of letters that does not come leaves a gap; only a map without any tile has failed
    gl.on('error', (e) => { if (!this.ready) this._fail(e?.error?.message || 'error'); });
    gl.on('webglcontextlost', () => this._fail('the graphics context was lost'));
  },
  _fail(reason) {
    if (this.failed || !this._el) return;
    this.failed = true; clearTimeout(this._timer);
    this.options.onFail?.(reason);
  },

  /** Leaflet's view as MapLibre counts it: tiles of 512 px, so one level less. */
  _camera() { const c = this._map.getCenter(); return { center: [c.lng, c.lat], zoom: Math.max(0, this._map.getZoom() - 1) }; },
  /** The canvas over the visible part of the map, wherever Leaflet has dragged its pane. */
  _place() {
    const s = this._map.getSize(), off = this._offset = L.point(Math.round(s.x * PAD), Math.round(s.y * PAD));
    const w = s.x + 2 * off.x, h = s.y + 2 * off.y;
    const resized = this._w !== w || this._h !== h;
    if (resized) { this._w = w; this._h = h; this._el.style.width = w + 'px'; this._el.style.height = h + 'px'; }
    L.DomUtil.setPosition(this._el, this._topLeft = this._map.containerPointToLayerPoint(off.multiplyBy(-1)));
    return resized;
  },
  _follow() {
    if (!this._el || this._map._animatingZoom) return;
    const resized = this._place();
    if (!this._gl) return;
    if (resized) this._gl.resize();
    this._gl.jumpTo(this._camera());
    // in the same frame as Leaflet's own move, else the streets lag behind the outlines and the marks
    this._gl.redraw();
  },
  _settle() { this._follow(); },
  /** Leaflet's animated zoom: the picture as it is grows or shrinks with the map, and is drawn anew at the end. */
  _zoomAnim(e) {
    const map = this._map, scale = map.getZoomScale(e.zoom);
    // where the top left corner of the canvas lies in the new view
    const corner = map.layerPointToLatLng(this._topLeft);
    L.DomUtil.setTransform(this._el, map._latLngToNewLayerPoint(corner, e.zoom, e.center), scale);
  },

  setLook(theme, lang) {
    if (theme === this.options.theme && lang === this.options.lang) return;
    this.options.theme = theme; this.options.lang = lang;
    this._gl?.setStyle(vectorStyle(theme, lang));
  },
});
