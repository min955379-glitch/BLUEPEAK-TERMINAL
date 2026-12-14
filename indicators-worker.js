/* BluePeak Terminal — indicator Web Worker.
 *
 * Runs the indicator maths off the main thread so a 1,000-bar MACD + Bollinger + ATR pass
 * never blocks scrolling or input. The *pattern* (workers for heavy computation) was
 * studied from SignalAtlas (unlicensed — ideas only, no code copied).
 *
 * Protocol
 *   in:  { id, candles, options }
 *   out: { id, indicators } | { id, error }
 */
'use strict';

let computeAll = null;

/* The worker imports the same module the page uses, so there is exactly one
 * implementation of every indicator. */
function ensureModule() {
  if (computeAll) return computeAll;
  const candidates = ['/bluepeak-chart.js', 'bluepeak-chart.js'];
  for (const url of candidates) {
    try {
      importScripts(url);
      if (self.BPChart && typeof self.BPChart.computeAll === 'function') {
        computeAll = self.BPChart.computeAll;
        return computeAll;
      }
    } catch (error) {
      /* try next candidate or fall through so the page computes inline */
    }
  }
  return computeAll;
}

self.onmessage = function (event) {
  const message = event.data || {};
  const id = message.id;
  try {
    const fn = ensureModule();
    if (typeof fn !== 'function') throw new Error('indicator module unavailable in worker');
    const indicators = fn(message.candles || [], message.options || {});
    self.postMessage({ id, indicators });
  } catch (error) {
    self.postMessage({ id, error: String((error && error.message) || error) });
  }
};
