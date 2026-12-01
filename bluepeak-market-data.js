/* BluePeak — shared public market-data client.
 *
 * One implementation of the Binance public spot feed used by both the
 * terminal shell and the Paper Trading desk workspace, so every surface quotes
 * the same source with the same mirror fallback and the same timeout policy.
 * Nothing here fabricates prices: every number comes from the live public API.
 */
(function (global) {
  'use strict';

  const MIRRORS = [
    'https://data-api.binance.vision',
    'https://api.binance.com',
    'https://api1.binance.com',
    'https://api2.binance.com',
    'https://api3.binance.com',
  ];

  const STREAM_BASE = 'wss://data-stream.binance.vision/stream?streams=';
  const DEFAULT_TIMEOUT = 3500;

  async function fetchJson(path, { timeoutMs = DEFAULT_TIMEOUT } = {}) {
    let lastError;
    for (const host of MIRRORS) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const response = await fetch(host + path, {
          headers: { accept: 'application/json' },
          signal: controller.signal,
        });
        if (!response.ok) throw new Error('Binance market data ' + response.status + ' at ' + host);
        return await response.json();
      } catch (error) {
        lastError = error;
      } finally {
        clearTimeout(timer);
      }
    }
    throw lastError || new Error('All Binance market-data mirrors failed');
  }

  /* Subscribe to the 24h ticker stream for the given symbols.
   * onTick receives { symbol, lastPrice, priceChangePercent, high, low, quoteVolume }.
   * Returns a handle with close(). */
  function connectTickers(symbols, onTick, onStatus) {
    if (!symbols || !symbols.length) return { close() {} };
    const streams = symbols.map((symbol) => String(symbol).toLowerCase() + '@ticker').join('/');
    let socket = null;
    let closed = false;

    try {
      socket = new WebSocket(STREAM_BASE + streams);
    } catch (error) {
      if (onStatus) onStatus('RECONNECTING');
      return { close() {} };
    }

    socket.onopen = () => { if (!closed && onStatus) onStatus('LIVE'); };
    socket.onmessage = (event) => {
      let packet;
      try { packet = JSON.parse(event.data); } catch (error) { return; }
      const data = packet.data || packet;
      if (!data || data.e !== '24hrTicker' || !data.s) return;
      onTick({
        symbol: data.s,
        lastPrice: +data.c,
        priceChangePercent: +data.P,
        high: +data.h,
        low: +data.l,
        quoteVolume: +data.q,
      });
    };
    socket.onerror = () => { if (!closed && onStatus) onStatus('RECONNECTING'); };
    socket.onclose = () => { if (!closed && onStatus) onStatus('RECONNECTING'); };

    return {
      get socket() { return socket; },
      close() {
        closed = true;
        if (socket) { try { socket.onclose = null; socket.close(); } catch (error) {} }
      },
    };
  }

  global.BluePeakMarket = { MIRRORS, STREAM_BASE, fetchJson, connectTickers };
})(window);
