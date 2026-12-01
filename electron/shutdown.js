// One place for everything that has to stop or be saved when the app quits.
// Modules register a step (`register(name, fn, { order, budgetMs })`); main.js runs them from its single before-quit
// handler. Pure Node (no Electron at load time) so the order and the failure handling are unit-testable.
//
// Order bands (lower runs first). The order matters: network and child work is aborted before the indexers stop, the
// indexers stop before data is written (a worker must not write while the last flush runs), the database closes last.
//   ORDER.NETWORK  10  abort requests, streams, downloads
//   ORDER.WORK     20  stop timers, indexers, watchers, child processes
//   ORDER.FLUSH    30  write library, settings and the stores of the feature modules to disk
//   ORDER.DB       40  close databases (checkpoint)
// Steps with the same order run in the order they were registered.
//
// before-quit is synchronous: Electron goes on with the quit as soon as the handler returns, so a step cannot be
// waited for. Every step runs in its own try/catch; a step that takes longer than its budget is logged (a synchronous
// function cannot be interrupted, the 6 s safety net in main.js ends a process that is still alive). A step that
// returns a promise is not awaited by run(); runAsync() (tests, tools) waits for it up to the budget.
'use strict';

const ORDER = { NETWORK: 10, WORK: 20, FLUSH: 30, DB: 40 };
const DEFAULT_BUDGET_MS = 1500;

const steps = [];
let seq = 0;

/** Register a step. Returns a function that removes it again. */
function register(name, fn, { order = ORDER.FLUSH, budgetMs = DEFAULT_BUDGET_MS } = {}) {
  if (typeof fn !== 'function') throw new TypeError('shutdown step needs a function: ' + name);
  const step = { name: String(name), fn, order, budgetMs, seq: seq++ };
  steps.push(step);
  return () => { const i = steps.indexOf(step); if (i >= 0) steps.splice(i, 1); };
}

/**
 * The registration function a module should use: the shared registry when main.js handed one in (ctx.onShutdown),
 * otherwise (tests with a stand-in app) the app's own before-quit event, one try/catch per step.
 */
function hook(onShutdown, app) {
  if (typeof onShutdown === 'function') return onShutdown;
  return (name, fn) => { app.on('before-quit', () => { try { fn(); } catch (e) { console.error('[shutdown]', name, e); } }); };
}

const sorted = () => steps.slice().sort((a, b) => (a.order - b.order) || (a.seq - b.seq));
const now = () => Number(process.hrtime.bigint() / 1000000n);

function logFail(log, step, e) { log.error('[shutdown] step failed:', step.name, e && e.message ? e.message : e); }

/** Run all steps in order, each guarded. Returns { ran: [{ name, ms, ok }] }. Quit can be asked for twice (window closed, then
 * window-all-closed): the steps are idempotent, as the old before-quit handlers were, so a second run is allowed. */
function run({ log = console } = {}) {
  const report = [];
  for (const step of sorted()) {
    const t0 = now();
    let ok = true;
    try {
      const r = step.fn();
      if (r && typeof r.then === 'function') r.then(null, (e) => logFail(log, step, e));
    } catch (e) { ok = false; logFail(log, step, e); }
    const ms = now() - t0;
    if (ms > step.budgetMs) log.warn(`[shutdown] step ${step.name} took ${ms} ms (budget ${step.budgetMs} ms)`);
    report.push({ name: step.name, ms, ok });
  }
  return { ran: report };
}

/** Like run(), but a step that returns a promise is waited for up to its budget before the next step starts. */
async function runAsync({ log = console } = {}) {
  const report = [];
  for (const step of sorted()) {
    const t0 = now();
    let ok = true, timer;
    try {
      const r = step.fn();
      if (r && typeof r.then === 'function') {
        const limit = new Promise((resolve) => { timer = setTimeout(() => resolve('late'), step.budgetMs); });
        const res = await Promise.race([r.then(() => 'done'), limit]);
        if (res === 'late') { log.warn(`[shutdown] step ${step.name} did not finish within ${step.budgetMs} ms`); r.then(null, () => {}); }
      }
    } catch (e) { ok = false; logFail(log, step, e); }
    finally { clearTimeout(timer); }
    const ms = now() - t0;
    if (ms > step.budgetMs) log.warn(`[shutdown] step ${step.name} took ${ms} ms (budget ${step.budgetMs} ms)`);
    report.push({ name: step.name, ms, ok });
  }
  return { ran: report };
}

/** The names in the order they would run (tests, diagnostics). */
const plan = () => sorted().map((s) => s.name);

/** Tests only: forget every step . */
function _reset() { steps.length = 0; seq = 0; }

module.exports = { register, hook, run, runAsync, plan, ORDER, DEFAULT_BUDGET_MS, _reset };
