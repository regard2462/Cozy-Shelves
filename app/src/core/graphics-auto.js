// The quality "Automatisch": which preset a computer gets, and how the app reacts when the frames come too slowly.
// Pure (no three.js, no DOM): main.js feeds it, app/src/ui/__tests__ checks it.
//   settings.graphics.quality 'auto'      the choice
//   settings.graphics.auto                what was found out: { tier: 'high'|'medium'|'low', scale: 0.6 … 1, gpu, wins }
// World knows only the concrete presets: effectiveSettings() turns the settings into what World#applySettings gets.
export const TIERS = ['low', 'medium', 'high'];
export const SCALES = [1, 0.85, 0.7, 0.6];

/** A first guess by the name of the graphics chip (WEBGL_debug_renderer_info). Unknown names start in the middle. */
export function guessTier(gpu = '', cores = 8) {
  const g = String(gpu).toLowerCase();
  if (/swiftshader|llvmpipe|software|basic render/.test(g)) return 'low';
  if (/rtx|radeon rx|rx \d{4}|arc\(tm\) [ab]\d{3}|arc [ab]\d{3}|gtx 1[06]\d0|gtx 9[78]0|apple m\d+ (pro|max|ultra)|quadro rtx/.test(g)) return 'high';
  if (/apple m\d|iris xe|iris\(r\) xe|arc|gtx|radeon pro|geforce mx|radeon 6\d\dm|radeon 7\d\dm|radeon 8\d\dm/.test(g)) return 'medium';
  if (/intel|uhd|hd graphics|radeon|vega|mali|adreno|powervr/.test(g)) return cores >= 8 && /iris|vega/.test(g) ? 'medium' : 'low';
  return 'medium';
}

/** What an automatic preset switches on: 'high' everything, 'medium' without the ambient occlusion, 'low' the bare picture. */
export function effectiveSettings(s) {
  const g = s?.graphics || {};
  if (g.quality !== 'auto') return s;
  const tier = TIERS.includes(g.auto?.tier) ? g.auto.tier : 'medium';
  const scale = SCALES.includes(g.auto?.scale) ? g.auto.scale : 1;
  return { ...s, graphics: { ...g, quality: tier, resolutionScale: (g.resolutionScale || 1) * scale } };
}

/** The interval (ms) a frame should take: the cap's, else the display's (at most 60 a second are asked for). */
export const targetInterval = (cap) => 1000 / Math.min(60, cap > 0 ? cap : 60);

/**
 * One look at the measured frames. Slow means a median above 1.3 times the interval. First fewer pixels, then a
 * preset lower (back at full resolution); when the main thread is what holds the frame up, fewer pixels would not help:
 * the preset goes down at once (fewer lamps, no shadows, fewer draws). Never up during a session, so that the picture
 * does not pump: the next start tries one step more when the last ones were easy (`easier`).
 * @param stats { median, work, n, cap } of World#frameStats
 * @returns the new { tier, scale, … } or null (nothing to change)
 */
export function nextAuto(auto, stats) {
  if (!stats || stats.n < 60) return null;
  const goal = targetInterval(stats.cap);
  if (stats.median <= goal * 1.3) return null;
  const tier = TIERS.includes(auto?.tier) ? auto.tier : 'medium', i = SCALES.indexOf(auto?.scale ?? 1), t = TIERS.indexOf(tier);
  const cpu = stats.work > stats.median * 0.75;
  // far too slow (under half the rate): no use in trying the resolutions one by one
  const far = stats.median > goal * 2.2;
  if ((cpu || far || i >= SCALES.length - 1) && t > 0) return { ...auto, tier: TIERS[t - 1], scale: 1, wins: 0, failed: [...new Set([...(auto?.failed || []), tier])] };
  if (cpu || i >= SCALES.length - 1) return null;
  return { ...auto, tier, scale: SCALES[Math.max(0, i) + 1], wins: 0 };
}

/** At a start: a new graphics chip is guessed anew; after three easy sessions one step more is tried. */
export function startAuto(auto, gpu, cores) {
  if (!auto || !TIERS.includes(auto.tier) || (auto.gpu || '') !== String(gpu || '')) return { tier: guessTier(gpu, cores), scale: 1, gpu: String(gpu || ''), wins: 0 };
  if ((auto.wins || 0) < 3) return auto;
  const i = SCALES.indexOf(auto.scale), t = TIERS.indexOf(auto.tier);
  if (i > 0) return { ...auto, scale: SCALES[i - 1], wins: 0 };
  // a preset that failed before is not tried again on the same chip
  if (t < TIERS.length - 1 && !auto.failed?.includes(TIERS[t + 1])) return { ...auto, tier: TIERS[t + 1], wins: 0 };
  return auto;
}

/** The frames a second while nobody does anything, and while another window has the focus. */
export const REST = { idleAfter: 20000, idleFps: 30, blurredFps: 15 };
