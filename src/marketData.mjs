// Multi-venue real-time crypto market data fetcher (OKX primary + Hyperliquid secondary/perp telemetry).
// Zero external packages; built exclusively on Node 22+ stdlib fetch with per-request timeouts.

async function fetchJson(url, init = {}, timeoutMs = 7000) {
  try {
    const res = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

/** Fetch 5-minute spot candles from OKX (oldest -> newest). */
export async function fetchOkxCandles5m(symbol, limit = 200) {
  const instId = symbol.replace('-USD', '-USDT');
  const url = `https://www.okx.com/api/v5/market/candles?instId=${encodeURIComponent(instId)}&bar=5m&limit=${limit}`;
  const doc = await fetchJson(url);
  if (!doc || !Array.isArray(doc.data) || doc.data.length < 30) return null;
  return doc.data
    .slice()
    .reverse()
    .map((r) => ({
      t: Math.floor(Number(r[0]) / 1000),
      o: Number(r[1]),
      h: Number(r[2]),
      l: Number(r[3]),
      c: Number(r[4]),
      v: Number(r[7]), // quote currency USD volume
    }));
}

/** Fetch 5-minute candles from Hyperliquid (oldest -> newest). */
export async function fetchHyperliquidCandles5m(symbol, hours = 18) {
  const coin = symbol.replace('-USD', '');
  const endTime = Date.now();
  const startTime = endTime - hours * 3600 * 1000;
  const rows = await fetchJson('https://api.hyperliquid.xyz/info', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      type: 'candleSnapshot',
      req: { coin, interval: '5m', startTime, endTime },
    }),
  });
  if (!Array.isArray(rows) || rows.length < 30) return null;
  return rows.map((r) => ({
    t: Math.floor(Number(r.t) / 1000),
    o: Number(r.o),
    h: Number(r.h),
    l: Number(r.l),
    c: Number(r.c),
    v: Number(r.v) * Number(r.c),
  }));
}

/** Fetch all OKX USDT spot tickers in a single batch call. */
export async function fetchOkxTickersMap() {
  const doc = await fetchJson('https://www.okx.com/api/v5/market/tickers?instType=SPOT');
  const map = new Map();
  if (!doc || !Array.isArray(doc.data)) return map;
  for (const t of doc.data) {
    if (!String(t.instId).endsWith('-USDT')) continue;
    const sym = `${String(t.instId).slice(0, -5)}-USD`;
    const bid = Number(t.bidPx);
    const ask = Number(t.askPx);
    const last = Number(t.last);
    if (Number.isFinite(last) && last > 0) {
      map.set(sym, {
        last,
        bid: Number.isFinite(bid) && bid > 0 ? bid : last,
        ask: Number.isFinite(ask) && ask > 0 ? ask : last,
        spreadBps: bid > 0 && ask > 0 ? ((ask - bid) / bid) * 10000 : 0,
        vol24hUsd: Number(t.volCcy24h) || 0,
      });
    }
  }
  return map;
}

/** Fetch top-5 OKX L2 order book to measure live bid/ask depth imbalance & tight spread. */
export async function fetchOkxOrderBook(symbol) {
  const instId = symbol.replace('-USD', '-USDT');
  const doc = await fetchJson(
    `https://www.okx.com/api/v5/market/books?instId=${encodeURIComponent(instId)}&sz=5`,
    {},
    5000,
  );
  const book = doc?.data?.[0];
  if (!book || !Array.isArray(book.bids) || !Array.isArray(book.asks) || !book.bids.length || !book.asks.length) {
    return null;
  }
  const bestBid = Number(book.bids[0][0]);
  const bestAsk = Number(book.asks[0][0]);
  const bidDepthUsd = book.bids.reduce((acc, lvl) => acc + Number(lvl[0]) * Number(lvl[1]), 0);
  const askDepthUsd = book.asks.reduce((acc, lvl) => acc + Number(lvl[0]) * Number(lvl[1]), 0);
  const totalDepth = bidDepthUsd + askDepthUsd;
  return {
    bestBid,
    bestAsk,
    spreadBps: bestBid > 0 ? ((bestAsk - bestBid) / bestBid) * 10000 : 999,
    bidDepthUsd,
    askDepthUsd,
    bidDepthShare: totalDepth > 0 ? bidDepthUsd / totalDepth : 0.5,
  };
}

/** Fetch Hyperliquid perpetual mark prices, oracle prices, and hourly funding rates in one call. */
export async function fetchHyperliquidMetaMap() {
  const doc = await fetchJson('https://api.hyperliquid.xyz/info', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ type: 'metaAndAssetCtxs' }),
  });
  const map = new Map();
  if (!Array.isArray(doc) || doc.length < 2) return map;
  const universe = doc[0]?.universe ?? [];
  const ctxs = doc[1] ?? [];
  for (let i = 0; i < universe.length; i++) {
    const coin = universe[i]?.name;
    const c = ctxs[i];
    if (!coin || !c) continue;
    const mark = Number(c.markPx);
    const oracle = Number(c.oraclePx);
    if (!Number.isFinite(mark) || mark <= 0) continue;
    map.set(`${coin}-USD`, {
      mark,
      oracle: Number.isFinite(oracle) && oracle > 0 ? oracle : mark,
      funding: Number(c.funding) || 0,
      dayVolUsd: Number(c.dayNtlVlm) || 0,
    });
  }
  return map;
}

/**
 * Fetch a full synchronized multi-venue market snapshot across `symbols`.
 * Combines OKX spot 5m candles & tickers with Hyperliquid perp telemetry & candle fallback.
 */
export async function fetchMarketSnapshot(symbols, candleLimit = 180) {
  const [okxTickers, hlMeta] = await Promise.all([
    fetchOkxTickersMap(),
    fetchHyperliquidMetaMap(),
  ]);

  const entries = await Promise.all(
    symbols.map(async (symbol) => {
      let bars = await fetchOkxCandles5m(symbol, candleLimit);
      let source = 'okx';
      if (!bars || bars.length < 150) {
        const hlBars = await fetchHyperliquidCandles5m(symbol, 16);
        if (hlBars && hlBars.length >= 150) {
          bars = hlBars;
          source = 'hyperliquid';
        }
      }
      if (!bars || bars.length < 150) return null;

      const okx = okxTickers.get(symbol) ?? null;
      const hl = hlMeta.get(symbol) ?? null;
      const lastBarClose = bars[bars.length - 1].c;
      const spotPrice = okx?.last ?? lastBarClose;
      const venueDivergenceBps =
        okx && hl && okx.last > 0 ? (Math.abs(hl.mark - okx.last) / okx.last) * 10000 : 0;
      const perpBasis = okx && hl && okx.last > 0 ? (hl.mark - okx.last) / okx.last : 0;

      return [
        symbol,
        {
          symbol,
          source,
          bars,
          price: spotPrice,
          spreadBps: okx?.spreadBps ?? 5,
          funding: hl?.funding ?? 0,
          perpBasis,
          venueDivergenceBps,
          hlMark: hl?.mark ?? null,
        },
      ];
    }),
  );

  const snapshot = new Map();
  for (const item of entries) {
    if (item) snapshot.set(item[0], item[1]);
  }
  return snapshot;
}
