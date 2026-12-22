// How the detailed world map looks (vector-layer.js draws it with MapLibre): OpenStreetMap's data as vector tiles from
// OpenFreeMap (the OpenMapTiles schema), in the colours of the app's three themes and with the names in the language of
// the interface. The style is made here and not fetched, so the sepia and the dark map are maps of their own and not
// a light one with its colours turned round.
const HOST = 'https://tiles.openfreemap.org';
// (beside the atlas's own line, which names OpenStreetMap: osm-view.js)
export const VECTOR_ATTRIBUTION = '<a href="https://openfreemap.org" target="_blank" rel="noopener">OpenFreeMap</a> · © <a href="https://www.openmaptiles.org/" target="_blank" rel="noopener">OpenMapTiles</a>';

// water and halo are the atlas's own (worldmap.css --wm-water, --wm-halo), so the change from the atlas is quiet
const PALETTES = {
  light: {
    land: '#f4f1ea', water: '#bfd1d6', river: '#a3c0ca', wood: '#d3dfc4', grass: '#e2e9d3', sand: '#efe5c9', ice: '#ffffff', town: '#ebe6dc', park: '#d6e4c6',
    building: '#ded7ca', buildingEdge: '#cbc2b2', casing: '#cfc6b6', minor: '#ffffff', major: '#fdf3d8', trunk: '#f8dfa6', motorway: '#efc277', path: '#bfae94', rail: '#aaa195', runway: '#dcd7cd',
    border: '#8d7f8f', region: '#b3a8b5', city: '#2f2b27', place: '#544c43', road: '#6a6055', waterName: '#4d7d93', nature: '#55754a', halo: 'rgba(255,255,255,0.92)',
  },
  sepia: {
    land: '#f1e7d3', water: '#c8d0c8', river: '#adbfba', wood: '#d4d6b2', grass: '#e1dfc0', sand: '#ebdcb6', ice: '#fbf6ea', town: '#e8dcc5', park: '#d6d9b3',
    building: '#dccdb1', buildingEdge: '#c8b797', casing: '#ccbb9c', minor: '#fdf7e9', major: '#faecc8', trunk: '#f1d79c', motorway: '#e4b870', path: '#b9a27e', rail: '#a8987d', runway: '#d9ccb4',
    border: '#8d7468', region: '#b5a08c', city: '#35291c', place: '#574632', road: '#6d5a43', waterName: '#4f7480', nature: '#5f6f3d', halo: 'rgba(253,247,233,0.92)',
  },
  dark: {
    land: '#23262a', water: '#1e2a33', river: '#2e4553', wood: '#26322b', grass: '#28302a', sand: '#35322a', ice: '#3b4247', town: '#2a2d31', park: '#283529',
    building: '#33373c', buildingEdge: '#40454b', casing: '#1a1c1f', minor: '#3b4046', major: '#4a4b48', trunk: '#61584a', motorway: '#7d6a48', path: '#5a5548', rail: '#5b6067', runway: '#3a3e43',
    border: '#8b8396', region: '#5d5a68', city: '#f1ece4', place: '#cfc8bc', road: '#aaa498', waterName: '#8fb8cb', nature: '#95b58a', halo: 'rgba(20,22,25,0.9)',
  },
};
// the water of the dark atlas is darker than its land; on the detailed map as well
export const paletteOf = (theme) => PALETTES[theme] || PALETTES.light;

/** The name of a place in the interface's language; without one the Latin spelling, then the local one. */
export const nameIn = (lang) => ['coalesce', ['get', 'name:' + lang], ['get', 'name_' + lang], ['get', 'name:latin'], ['get', 'name']];

/** The MapLibre style for a theme ('light', 'sepia', 'dark') and a language ('de', 'en'). */
export function vectorStyle(theme, lang) {
  const p = paletteOf(theme), name = nameIn(lang);
  const src = (id, type, layer, rest) => ({ id, type, source: 'osm', 'source-layer': layer, ...rest });
  const is = (key, ...values) => ['match', ['get', key], values, true, false];
  /** a width that doubles with every so many zooms: pairs of zoom and px */
  const width = (...stops) => ['interpolate', ['exponential', 1.5], ['zoom'], ...stops];
  const round = { 'line-cap': 'round', 'line-join': 'round' };
  const roads = is('class', 'motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'minor', 'service');
  const label = (id, layer, colour, layout, rest = {}) => src(id, 'symbol', layer, {
    ...rest,
    layout: { 'text-field': name, 'text-font': ['Noto Sans Regular'], 'text-max-width': 8, 'text-padding': 4, ...layout },
    paint: { 'text-color': colour, 'text-halo-color': p.halo, 'text-halo-width': 1.4, 'text-halo-blur': 0.4 },
  });
  // a road's casing and its inner line: [class filter, first zoom, colour, widths]
  const ROADS = [
    ['minor', is('class', 'minor', 'service'), 12, p.minor, [12, 0.7, 14, 2.4, 18, 14]],
    ['tertiary', is('class', 'tertiary', 'secondary'), 9, p.major, [9, 0.6, 12, 1.8, 14, 4, 18, 20]],
    ['primary', is('class', 'primary'), 8, p.major, [8, 0.7, 12, 2.4, 14, 5, 18, 24]],
    ['trunk', is('class', 'trunk'), 7, p.trunk, [7, 0.8, 12, 3, 14, 5.5, 18, 26]],
    ['motorway', is('class', 'motorway'), 6, p.motorway, [6, 0.8, 9, 1.8, 12, 3.6, 14, 6, 18, 28]],
  ];
  const wider = (stops, by) => stops.map((v, i) => (i % 2 ? v + by : v));
  const notTunnel = ['!=', ['get', 'brunnel'], 'tunnel'];
  return {
    version: 8,
    glyphs: HOST + '/fonts/{fontstack}/{range}.pbf',
    sources: { osm: { type: 'vector', url: HOST + '/planet' } },
    layers: [
      { id: 'land', type: 'background', paint: { 'background-color': p.land } },
      src('town', 'fill', 'landuse', { filter: is('class', 'residential', 'commercial', 'industrial', 'retail', 'suburb', 'neighbourhood'), paint: { 'fill-color': p.town } }),
      src('grass', 'fill', 'landcover', { filter: is('class', 'grass', 'farmland', 'wetland'), paint: { 'fill-color': p.grass, 'fill-opacity': 0.7 } }),
      src('wood', 'fill', 'landcover', { filter: is('class', 'wood'), paint: { 'fill-color': p.wood, 'fill-opacity': 0.85 } }),
      src('sand', 'fill', 'landcover', { filter: is('class', 'sand'), paint: { 'fill-color': p.sand } }),
      src('ice', 'fill', 'landcover', { filter: is('class', 'ice'), paint: { 'fill-color': p.ice } }),
      src('green', 'fill', 'landuse', { filter: is('class', 'cemetery', 'pitch', 'playground', 'zoo'), paint: { 'fill-color': p.park } }),
      src('park', 'fill', 'park', { minzoom: 9, paint: { 'fill-color': p.park, 'fill-opacity': 0.45 } }),
      src('water', 'fill', 'water', { filter: notTunnel, paint: { 'fill-color': p.water } }),
      src('river', 'line', 'waterway', { filter: notTunnel, layout: round, paint: { 'line-color': p.river, 'line-width': width(7, 0.6, 12, 1.4, 18, 7) } }),
      src('runway', 'line', 'aeroway', { minzoom: 11, filter: is('class', 'runway', 'taxiway'), paint: { 'line-color': p.runway, 'line-width': ['interpolate', ['exponential', 1.5], ['zoom'], 11, ['match', ['get', 'class'], 'runway', 2, 0.6], 17, ['match', ['get', 'class'], 'runway', 48, 14]] } }),
      src('building', 'fill', 'building', { minzoom: 13, paint: { 'fill-color': p.building, 'fill-outline-color': p.buildingEdge, 'fill-opacity': ['interpolate', ['linear'], ['zoom'], 13, 0, 14.5, 1] } }),
      src('path', 'line', 'transportation', { minzoom: 14, filter: is('class', 'path', 'track'), layout: round, paint: { 'line-color': p.path, 'line-width': width(14, 0.6, 18, 2.4), 'line-dasharray': [2, 1.6] } }),
      src('tunnel', 'line', 'transportation', { minzoom: 11, filter: ['all', roads, ['==', ['get', 'brunnel'], 'tunnel']], paint: { 'line-color': p.casing, 'line-width': width(11, 1, 14, 3, 18, 14), 'line-dasharray': [1.5, 1] } }),
      src('rail', 'line', 'transportation', { minzoom: 10, filter: ['all', is('class', 'rail', 'transit'), notTunnel], paint: { 'line-color': p.rail, 'line-width': width(10, 0.6, 14, 1.4, 18, 4), 'line-dasharray': [4, 1.5] } }),
      ...ROADS.map(([id, f, z, , w]) => src(id + '-edge', 'line', 'transportation', { minzoom: Math.max(z, 10), filter: ['all', f, notTunnel], layout: round, paint: { 'line-color': p.casing, 'line-width': width(...wider(w, 1.6)) } })),
      ...ROADS.map(([id, f, z, c, w]) => src(id, 'line', 'transportation', { minzoom: z, filter: ['all', f, notTunnel], layout: round, paint: { 'line-color': ['step', ['zoom'], id === 'motorway' || id === 'trunk' ? c : p.casing, 10, c], 'line-width': width(...w) } })),
      src('region', 'line', 'boundary', { minzoom: 6, filter: ['all', ['>=', ['get', 'admin_level'], 3], ['<=', ['get', 'admin_level'], 4], ['!=', ['get', 'maritime'], 1]], paint: { 'line-color': p.region, 'line-width': 1, 'line-dasharray': [3, 2] } }),
      src('border', 'line', 'boundary', { filter: ['all', ['==', ['get', 'admin_level'], 2], ['!=', ['get', 'maritime'], 1], ['!=', ['get', 'disputed'], 1]], layout: round, paint: { 'line-color': p.border, 'line-width': width(6, 1, 12, 2.2) } }),
      src('border-disputed', 'line', 'boundary', { filter: ['all', ['==', ['get', 'admin_level'], 2], ['!=', ['get', 'maritime'], 1], ['==', ['get', 'disputed'], 1]], paint: { 'line-color': p.border, 'line-width': width(6, 1, 12, 2.2), 'line-dasharray': [2, 2] } }),

      label('river-name', 'waterway', p.waterName, { 'symbol-placement': 'line', 'symbol-spacing': 400, 'text-size': 11, 'text-letter-spacing': 0.08, 'text-font': ['Noto Sans Italic'] }, { minzoom: 10 }),
      label('street-name', 'transportation_name', p.road, { 'symbol-placement': 'line', 'symbol-spacing': 320, 'text-size': ['interpolate', ['linear'], ['zoom'], 13, 10.5, 17, 13] }, { minzoom: 13, filter: ['match', ['get', 'class'], ['minor', 'service', 'track', 'path'], ['>=', ['zoom'], 15], true] }),
      label('water-name-line', 'water_name', p.waterName, { 'symbol-placement': 'line', 'text-size': 12.5, 'text-font': ['Noto Sans Italic'], 'text-letter-spacing': 0.06 }, { filter: ['==', ['geometry-type'], 'LineString'] }),
      label('water-name', 'water_name', p.waterName, { 'text-size': 12, 'text-font': ['Noto Sans Italic'] }, { filter: ['==', ['geometry-type'], 'Point'] }),
      label('peak', 'mountain_peak', p.nature, { 'text-field': ['concat', '▲ ', name, ['case', ['has', 'ele'], ['concat', '\n', ['to-string', ['get', 'ele']], ' m'], '']], 'text-size': 10.5 }, { minzoom: 11, filter: ['==', ['get', 'rank'], 1] }),
      label('park-name', 'park', p.nature, { 'text-size': 11, 'text-font': ['Noto Sans Italic'] }, { minzoom: 10, filter: ['all', ['==', ['geometry-type'], 'Point'], ['<=', ['get', 'rank'], 2]] }),
      label('poi', 'poi', p.place, { 'text-size': 10.5 }, { minzoom: 15, filter: ['all', ['has', 'name'], ['<=', ['get', 'rank'], 12], is('class', 'library', 'museum', 'art_gallery', 'castle', 'attraction', 'monument', 'theatre', 'cinema', 'town_hall', 'college', 'school', 'hospital', 'railway', 'park', 'place_of_worship', 'stadium', 'zoo')] }),
      label('airport', 'aerodrome_label', p.road, { 'text-size': 11, 'text-field': ['concat', '✈ ', name] }, { minzoom: 10, filter: ['has', 'iata'] }),
      label('quarter', 'place', p.place, { 'text-size': ['interpolate', ['linear'], ['zoom'], 12, 10.5, 16, 14], 'text-letter-spacing': 0.06 }, { minzoom: 12, filter: is('class', 'suburb', 'quarter', 'neighbourhood', 'hamlet', 'isolated_dwelling', 'island') }),
      label('village', 'place', p.place, { 'text-size': ['interpolate', ['linear'], ['zoom'], 10, 10.5, 15, 16], 'symbol-sort-key': ['get', 'rank'] }, { minzoom: 10, filter: is('class', 'village') }),
      label('town-name', 'place', p.city, { 'text-size': ['interpolate', ['linear'], ['zoom'], 7, 10.5, 14, 19], 'symbol-sort-key': ['get', 'rank'] }, { minzoom: 7, filter: is('class', 'town') }),
      label('city-name', 'place', p.city, { 'text-size': ['interpolate', ['linear'], ['zoom'], 6, 12, 13, 24], 'text-font': ['Noto Sans Bold'], 'symbol-sort-key': ['get', 'rank'] }, { minzoom: 6, filter: is('class', 'city') }),
    ],
  };
}
