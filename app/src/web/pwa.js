// Offline use of the browser build: registers the service worker that build/web.js writes next to index.html
// (dist/web/sw.js). Only for the page served over http(s) as the web build: the Android app (appassets origin, its
// bridge) and Electron (file:) never register one, and a missing or refused worker leaves the page as it was.
export function registerServiceWorker() {
  try {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return null;
    if (!window.isSecureContext || !/^https?:$/.test(location.protocol)) return null;
    if (window.AndroidBooks || location.hostname === 'appassets.androidplatform.net') return null;
    if (new URLSearchParams(location.search).get('platform') === 'android') return null;
    if (navigator.userAgent.includes('Electron')) return null;
    return navigator.serviceWorker.register('./sw.js', { scope: './', updateViaCache: 'none' }).catch((e) => { console.warn('[web] service worker not registered', e?.message || e); return null; });
  } catch (e) { console.warn('[web] service worker', e?.message || e); return null; }
}
