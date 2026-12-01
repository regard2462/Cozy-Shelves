// Small stand-ins for promise helpers that pdf.js and foliate-js use but older engines lack: Promise.try (Chromium 128,
// Safari 18.2) and Promise.withResolvers (Chromium 119, Safari 17.4). An Android phone whose System WebView is not
// updated through the Play Store stays on the engine it shipped with, and without them every PDF fails to open.
// The browser build loads this first (main-web.js) and build/web.js puts the same text in front of pdf.js's worker,
// which runs in a realm of its own. No exports: it must stay plain statements so that it can be prepended.
if (typeof Promise.withResolvers !== 'function') {
  Promise.withResolvers = function withResolvers() {
    let resolve, reject;
    const promise = new this((res, rej) => { resolve = res; reject = rej; });
    return { promise, resolve, reject };
  };
}
if (typeof Promise.try !== 'function') {
  Promise.try = function tryCall(fn, ...args) {
    return new this((resolve) => resolve(fn(...args)));
  };
}
