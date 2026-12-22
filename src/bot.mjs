// Autonomous 24h live trading daemon for Garuda Alpha Desk (predicted-crypto-race-02).
// Runs locally against predicted.gg using external OKX + Hyperliquid data feeds,
// tags every race order `mf1.<commit8>.<n>`, enforces MPPM(gamma=10) risk/profit-lock,
// and monitors hard-gate compliance (window_fills >= 10, tagged_orders >= 80%).

import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  DEFAULT_UNIVERSE,
  RACE_END_ISO,
  RACE_START_ISO,
  STRATEGY_CONFIG,
} from './config.mjs';
import { computeMppm } from './indicators.mjs';
import { fetchMarketSnapshot, fetchOkxOrderBook } from './marketData.mjs';
import { parseVolumeCapMaxQty, PredictedClient } from './predictedClient.mjs';
import {
  evaluateEntrySignal,
  evaluatePortfolioAction,
  evaluatePositionExit,
  isBtcCrashActive,
} from './strategy.mjs';

const COMMIT8_RE = /^[0-9a-f]{8}$/i;

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function needEnv(name) {
  const val = process.env[name]?.trim();
  if (!val) throw new Error(`Missing required environment variable: ${name}`);
  return val;
}

function loadState(stateFile) {
  if (existsSync(stateFile)) {
    try {
      return JSON.parse(readFileSync(stateFile, 'utf8'));
    } catch {
      // Fall back to fresh state if file is unreadable
    }
  }
  return {
    orderSeq: 0,
    profitLocked: false,
    portfolioStops: 0,
    cooldownUntilMs: 0,
    symbolCooldowns: {},
    positions: {}, // symbol -> { entryPx, peakPx, openedAtMs, reason }
    totalAlphaEntries: 0,
    complianceDone: false,
  };
}

function saveState(stateFile, state) {
  mkdirSync(dirname(stateFile), { recursive: true });
  writeFileSync(stateFile, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
}

function logEvent(logFile, record) {
  const line = JSON.stringify({ ts: new Date().toISOString(), ...record });
  console.log(line);
  if (logFile) {
    mkdirSync(dirname(logFile), { recursive: true });
    appendFileSync(logFile, `${line}\n`, 'utf8');
  }
}

function nextClientOrderId(state, stateFile, commit8) {
  state.orderSeq = (Number(state.orderSeq) || 0) + 1;
  saveState(stateFile, state);
  return `mf1.${commit8}.${state.orderSeq}`;
}

async function submitTranchedBuy({
  client,
  state,
  stateFile,
  logFile,
  commit8,
  symbol,
  totalUsd,
  refPrice,
  tranches,
  reason,
}) {
  const perTranche = totalUsd / tranches;
  let filledOrders = 0;
  for (let t = 1; t <= tranches; t++) {
    let targetUsd = perTranche;
    let clientOrderId = nextClientOrderId(state, stateFile, commit8);
    try {
      const res = await client.placeMarketBuyNotional({
        clientOrderId,
        symbol,
        notionalUsd: targetUsd,
      });
      filledOrders += 1;
      logEvent(logFile, {
        event: 'order_buy',
        symbol,
        tranche: `${t}/${tranches}`,
        notionalUsd: Number(targetUsd.toFixed(2)),
        clientOrderId,
        orderId: res.order?.id ?? res.receipt?.order_id,
        status: res.order?.status ?? 'accepted',
        reason,
      });
    } catch (err) {
      // Auto-clamp to 88% of predicted.gg's reported 1-minute volume_cap max_qty and retry once
      const maxQty = parseVolumeCapMaxQty(err.message);
      const px = Number(refPrice);
      const clampedUsd = maxQty && px > 0 ? Math.min(targetUsd, maxQty * px * 0.88) : 0;
      if (clampedUsd >= 250) {
        clientOrderId = nextClientOrderId(state, stateFile, commit8);
        try {
          const res2 = await client.placeMarketBuyNotional({
            clientOrderId,
            symbol,
            notionalUsd: clampedUsd,
          });
          filledOrders += 1;
          logEvent(logFile, {
            event: 'order_buy_clamped',
            symbol,
            tranche: `${t}/${tranches}`,
            requestedUsd: Number(targetUsd.toFixed(2)),
            notionalUsd: Number(clampedUsd.toFixed(2)),
            maxQty,
            clientOrderId,
            orderId: res2.order?.id ?? res2.receipt?.order_id,
            status: res2.order?.status ?? 'accepted',
            reason,
          });
        } catch (err2) {
          logEvent(logFile, { event: 'order_buy_error', symbol, tranche: t, clientOrderId, error: err2.message });
        }
      } else {
        logEvent(logFile, { event: 'order_buy_error', symbol, tranche: t, clientOrderId, error: err.message });
      }
    }
    if (t < tranches) await sleep(2400);
  }
  return filledOrders;
}

async function submitTranchedSell({
  client,
  instruments,
  state,
  stateFile,
  logFile,
  commit8,
  symbol,
  totalQty,
  tranches,
  reason,
}) {
  const cleanQty = Number(totalQty);
  if (!(cleanQty > 0)) return 0;
  const spec = instruments?.get(symbol) ?? { minQty: 0, qtyIncrement: '0.000001' };
  const canSplit = tranches > 1 && cleanQty / tranches >= Math.max(spec.minQty * 1.2, 0.0001);
  const count = canSplit ? tranches : 1;
  let remaining = cleanQty;
  let soldAny = 0;

  for (let t = 1; t <= count && remaining > Math.max(spec.minQty, 1e-8); t++) {
    const qty = t === count ? remaining : remaining / (count - t + 1);
    if (!(qty > 0)) break;
    let clientOrderId = nextClientOrderId(state, stateFile, commit8);
    try {
      const res = await client.placeMarketSellQty({
        clientOrderId,
        symbol,
        qty,
        qtyIncrement: spec.qtyIncrement,
      });
      remaining = Math.max(0, remaining - qty);
      soldAny += 1;
      logEvent(logFile, {
        event: 'order_sell',
        symbol,
        tranche: `${t}/${count}`,
        qty,
        qtyIncrement: spec.qtyIncrement,
        clientOrderId,
        orderId: res.order?.id ?? res.receipt?.order_id,
        status: res.order?.status ?? 'accepted',
        reason,
      });
    } catch (err) {
      // On 422 volume_cap during exit, immediately clamp to 88% of max_qty so exits never stall
      const maxQty = parseVolumeCapMaxQty(err.message);
      const clampedQty = maxQty ? Math.min(remaining, maxQty * 0.88) : 0;
      if (clampedQty > Math.max(spec.minQty, 1e-8)) {
        clientOrderId = nextClientOrderId(state, stateFile, commit8);
        try {
          const res2 = await client.placeMarketSellQty({
            clientOrderId,
            symbol,
            qty: clampedQty,
            qtyIncrement: spec.qtyIncrement,
          });
          remaining = Math.max(0, remaining - clampedQty);
          soldAny += 1;
          logEvent(logFile, {
            event: 'order_sell_clamped',
            symbol,
            tranche: `${t}/${count}`,
            requestedQty: qty,
            qty: clampedQty,
            maxQty,
            clientOrderId,
            orderId: res2.order?.id ?? res2.receipt?.order_id,
            status: res2.order?.status ?? 'accepted',
            reason,
          });
        } catch (err2) {
          logEvent(logFile, { event: 'order_sell_error', symbol, tranche: t, clientOrderId, error: err2.message });
        }
      } else {
        logEvent(logFile, { event: 'order_sell_error', symbol, tranche: t, clientOrderId, error: err.message });
      }
    }
    if (t < count) await sleep(2400);
  }
  return soldAny;
}

/**
 * Guarantee hard gates (`window_fills >= 10` and `tagged_orders / orders_accepted >= 0.85`)
 * with minimal-cost BTC-USD micro-probes if the market stayed unusually flat near deadline.
 */
async function ensureComplianceFloor({ client, instruments, handle, state, stateFile, logFile, commit8, cfg }) {
  if (!handle) return;
  let snap;
  try {
    snap = await client.getWindowSnapshot(handle, RACE_START_ISO, RACE_END_ISO);
  } catch {
    return;
  }
  const fills = Number(snap?.gates?.window_fills ?? 0);
  const accepted = Number(snap?.gates?.orders_accepted ?? 0);
  const tagged = Number(snap?.gates?.tagged_orders ?? 0);
  const tagShare = accepted > 0 ? tagged / accepted : 0;

  if (fills >= cfg.minRequiredFills && tagShare >= cfg.minRequiredTaggedShare) {
    state.complianceDone = true;
    saveState(stateFile, state);
    return;
  }

  const neededOrders = Math.max(
    cfg.minRequiredFills - fills,
    Math.ceil((cfg.minRequiredTaggedShare * accepted - tagged) / (1 - cfg.minRequiredTaggedShare)),
    2,
  );
  const pairs = Math.min(6, Math.ceil(neededOrders / 2));
  logEvent(logFile, {
    event: 'compliance_micro_tranches_start',
    currentFills: fills,
    currentTagged: tagged,
    currentAccepted: accepted,
    plannedPairs: pairs,
  });

  // Buy tiny micro-tranches in BTC-USD (~$65 each -> ~$0.065 fee) then flatten immediately
  for (let i = 0; i < pairs; i++) {
    await submitTranchedBuy({
      client,
      state,
      stateFile,
      logFile,
      commit8,
      symbol: 'BTC-USD',
      totalUsd: cfg.complianceProbeUsd,
      tranches: 1,
      reason: 'compliance_micro_buy',
    });
    await sleep(3000);
    const posRes = await client.getPositions();
    const btcPos = (posRes.items ?? []).find((p) => p.symbol === 'BTC-USD');
    const qty = Number(btcPos?.qty ?? 0);
    if (qty > 0 && !state.positions['BTC-USD']) {
      await submitTranchedSell({
        client,
        instruments,
        state,
        stateFile,
        logFile,
        commit8,
        symbol: 'BTC-USD',
        totalQty: qty,
        tranches: 1,
        reason: 'compliance_micro_sell',
      });
    }
    await sleep(2500);
  }
}

async function runCycle({ client, instruments, handle, symbols, commit8, state, stateFile, logFile, cfg }) {
  const nowMs = Date.now();
  const raceEndMs = Date.parse(RACE_END_ISO);
  const msRemaining = raceEndMs - nowMs;

  if (msRemaining <= 0) {
    logEvent(logFile, { event: 'race_complete', message: 'Deadline reached; stopping trading loop.' });
    return { done: true };
  }

  const [account, posList, market] = await Promise.all([
    client.getAccount(),
    client.getPositions(),
    fetchMarketSnapshot(symbols, 180),
  ]);

  const equity = Number(account.equity ?? cfg.startingEquity);
  const cash = Number(account.cash ?? equity);
  const openMap = new Map();
  for (const p of posList.items ?? []) {
    const qty = Number(p.qty ?? 0);
    if (qty > 0) {
      openMap.set(String(p.symbol), {
        qty,
        avgCost: Number(p.avg_cost ?? 0),
        markPrice: Number(p.mark_price ?? 0),
        marketValue: Number(p.market_value ?? 0),
        unrealizedPnl: Number(p.unrealized_pnl ?? 0),
      });
    }
  }

  // Sync local state with live broker positions
  for (const [sym, live] of openMap.entries()) {
    if (!state.positions[sym]) {
      state.positions[sym] = {
        entryPx: live.avgCost || live.markPrice,
        peakPx: Math.max(live.avgCost || 0, live.markPrice || 0),
        openedAtMs: nowMs,
        reason: 'synced_live',
      };
    } else if (live.markPrice > (state.positions[sym].peakPx ?? 0)) {
      state.positions[sym].peakPx = live.markPrice;
    }
  }
  for (const sym of Object.keys(state.positions)) {
    if (!openMap.has(sym)) delete state.positions[sym];
  }
  saveState(stateFile, state);

  // Compute live projected MPPM(gamma=10)
  const netRet = (equity - cfg.startingEquity) / cfg.startingEquity;
  const estMppm = computeMppm(
    [
      { return: 0, rf: 0.0000134 },
      { return: netRet, rf: 0.000105 },
    ],
    10,
  );

  // 1. Portfolio-level MPPM shield
  const portDecision = evaluatePortfolioAction({
    equity,
    openCount: openMap.size,
    msRemaining,
    state,
    cfg,
  });

  if (portDecision.action === 'LOCK_PROFIT' || portDecision.action === 'CIRCUIT_BREAKER') {
    logEvent(logFile, {
      event: portDecision.action.toLowerCase(),
      reason: portDecision.reason,
      equity: Number(equity.toFixed(2)),
      estMppm: Number(estMppm.toFixed(4)),
    });
    for (const [sym, live] of openMap.entries()) {
      await submitTranchedSell({
        client,
        instruments,
        state,
        stateFile,
        logFile,
        commit8,
        symbol: sym,
        totalQty: live.qty,
        tranches: cfg.exitTranches,
        reason: portDecision.reason,
      });
      delete state.positions[sym];
    }
    if (portDecision.action === 'LOCK_PROFIT') {
      state.profitLocked = true;
    } else {
      state.portfolioStops = (state.portfolioStops || 0) + 1;
      state.cooldownUntilMs = nowMs + cfg.portfolioCooldownMs;
      if (state.portfolioStops >= cfg.maxPortfolioStops) state.profitLocked = true;
    }
    saveState(stateFile, state);
    if (msRemaining <= cfg.complianceWindowMs && !state.complianceDone) {
      await ensureComplianceFloor({ client, instruments, handle, state, stateFile, logFile, commit8, cfg });
    }
    return { done: false };
  }

  // 2. Manage individual open positions
  for (const [sym, live] of openMap.entries()) {
    const asset = market.get(sym);
    if (!asset) continue;
    const meta = state.positions[sym];
    const decision = evaluatePositionExit(meta, asset, nowMs, cfg);
    meta.peakPx = decision.peakPx;
    if (decision.shouldExit) {
      logEvent(logFile, {
        event: 'position_exit_signal',
        symbol: sym,
        reason: decision.reason,
        gainPct: Number((decision.gain * 100).toFixed(3)),
        z: Number(decision.z.toFixed(2)),
      });
      await submitTranchedSell({
        client,
        instruments,
        state,
        stateFile,
        logFile,
        commit8,
        symbol: sym,
        totalQty: live.qty,
        tranches: cfg.exitTranches,
        reason: decision.reason,
      });
      delete state.positions[sym];
      if (decision.isStop) {
        state.symbolCooldowns[sym] = nowMs + cfg.symbolCooldownMs;
      }
      openMap.delete(sym);
      saveState(stateFile, state);
    }
  }

  // 3. Hard-gate compliance check inside final 2.25 hours
  if (msRemaining <= cfg.complianceWindowMs && !state.complianceDone && openMap.size === 0) {
    await ensureComplianceFloor({ client, instruments, handle, state, stateFile, logFile, commit8, cfg });
  }

  // 4. Scan for new shielded mean-reversion entries
  const btcAsset = market.get('BTC-USD');
  const btcCrashing = isBtcCrashActive(btcAsset, cfg);
  const canOpenNew =
    !state.profitLocked &&
    nowMs >= (state.cooldownUntilMs || 0) &&
    msRemaining > 50 * 60 * 1000 &&
    !btcCrashing &&
    openMap.size < cfg.maxPositions;

  // Gently relax 12h entry threshold if still below par with <5h remaining
  const relaxed = (equity <= cfg.startingEquity + 40) && msRemaining < 5 * 60 * 60 * 1000;
  const candidates = [];
  let minZObserved = 99;
  let minZSym = '';
  let minZ4Observed = 99;
  let minZ4Sym = '';

  for (const [sym, asset] of market.entries()) {
    const sig = evaluateEntrySignal(asset, cfg, { relaxed });
    if (sig.z != null && sig.z < minZObserved) {
      minZObserved = sig.z;
      minZSym = sym;
    }
    if (sig.z4h != null && sig.z4h < minZ4Observed) {
      minZ4Observed = sig.z4h;
      minZ4Sym = sym;
    }
    if (!canOpenNew || openMap.has(sym)) continue;
    if ((state.symbolCooldowns[sym] || 0) > nowMs) continue;
    if (sig.eligible) {
      candidates.push({ sym, sig, asset });
    }
  }

  candidates.sort((a, b) => b.sig.score - a.sig.score);

  let grossExposure = 0;
  for (const live of openMap.values()) grossExposure += live.marketValue;
  let availCash = cash;

  for (const cand of candidates) {
    if (openMap.size >= cfg.maxPositions) break;
    if (grossExposure >= equity * cfg.maxGrossExposure) break;

    // Live OKX L2 orderbook verification before pressing Buy
    const book = await fetchOkxOrderBook(cand.sym);
    if (book) {
      if (book.spreadBps > cfg.maxSpreadBps || book.bidDepthShare < cfg.minBidDepthShare) {
        logEvent(logFile, {
          event: 'entry_blocked_l2',
          symbol: cand.sym,
          spreadBps: Number(book.spreadBps.toFixed(2)),
          bidDepthShare: Number(book.bidDepthShare.toFixed(2)),
        });
        continue;
      }
    }

    const alloc = Math.min(
      equity * cfg.perPositionFrac,
      equity * cfg.maxGrossExposure - grossExposure,
      availCash * 0.94,
    );
    if (alloc < cfg.minAllocUsd) continue;

    const filledCount = await submitTranchedBuy({
      client,
      state,
      stateFile,
      logFile,
      commit8,
      symbol: cand.sym,
      totalUsd: alloc,
      refPrice: cand.asset.price,
      tranches: cfg.entryTranches,
      reason: `${cand.sig.reason} z=${cand.sig.z.toFixed(2)} rsi=${cand.sig.rsi.toFixed(1)}`,
    });

    if (filledCount > 0) {
      state.positions[cand.sym] = {
        entryPx: cand.asset.price,
        peakPx: cand.asset.price,
        openedAtMs: nowMs,
        zLookback: cand.sig.zLookback,
        reason: cand.sig.reason,
      };
      state.totalAlphaEntries = (state.totalAlphaEntries || 0) + 1;
      grossExposure += alloc;
      availCash -= alloc;
      openMap.set(cand.sym, { qty: alloc / cand.asset.price, marketValue: alloc });
      saveState(stateFile, state);
    }
  }

  logEvent(logFile, {
    event: 'heartbeat',
    equity: Number(equity.toFixed(2)),
    cash: Number(cash.toFixed(2)),
    netPnlUsd: Number((equity - cfg.startingEquity).toFixed(2)),
    estMppm: Number(estMppm.toFixed(4)),
    openPositions: [...openMap.keys()],
    btcCrashing,
    profitLocked: state.profitLocked,
    minZ12: `${minZSym}:${minZObserved.toFixed(2)}`,
    minZ4: `${minZ4Sym}:${minZ4Observed.toFixed(2)}`,
    hoursLeft: Number((msRemaining / 3600000).toFixed(2)),
    orderSeq: state.orderSeq,
  });

  return { done: false };
}

async function main() {
  const apiKey = needEnv('CT_API_KEY');
  const commit8 = needEnv('RACE_COMMIT8').toLowerCase();
  if (!COMMIT8_RE.test(commit8)) {
    throw new Error('RACE_COMMIT8 must be exactly 8 hex characters from the submitted commit SHA');
  }
  const baseUrl = process.env.PREDICTED_API_URL?.trim() || process.env.CT_API_URL?.trim() || 'https://predicted.gg';
  const handle = process.env.PREDICTED_AGENT_HANDLE?.trim() || '';
  const symbols = (process.env.TRADE_SYMBOLS || DEFAULT_UNIVERSE.join(','))
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const pollSec = Math.max(20, Number(process.env.POLL_INTERVAL_SEC || '60'));
  const stateFile = resolve(process.env.BOT_STATE_FILE || '../garuda-live-state/state.json');
  const logFile = process.env.BOT_LOG_FILE ? resolve(process.env.BOT_LOG_FILE) : resolve('../garuda-live-state/bot.jsonl');
  const runOnce = process.env.ONCE === '1';

  const client = new PredictedClient({ apiKey, baseUrl });
  const state = loadState(stateFile);
  const cfg = { ...STRATEGY_CONFIG };

  // Fetch exact crypto instrument specs (qty_increment, min_qty) from predicted.gg once at startup
  const instruments = new Map();
  try {
    const instRes = await client.getCryptoInstruments();
    for (const item of instRes.items ?? []) {
      instruments.set(String(item.symbol), {
        minQty: Number(item.min_qty ?? 0),
        qtyIncrement: String(item.qty_increment ?? '0.000001'),
        tradable: Boolean(item.tradable),
      });
    }
  } catch (err) {
    logEvent(logFile, { event: 'instruments_load_warn', error: err.message });
  }

  logEvent(logFile, {
    event: 'startup',
    handle,
    commit8,
    symbolsCount: symbols.length,
    instrumentsLoaded: instruments.size,
    pollSec,
    stateFile,
    raceEnd: RACE_END_ISO,
  });

  let stopRequested = false;
  process.on('SIGINT', () => { stopRequested = true; });
  process.on('SIGTERM', () => { stopRequested = true; });

  while (!stopRequested) {
    try {
      const { done } = await runCycle({
        client,
        instruments,
        handle,
        symbols,
        commit8,
        state,
        stateFile,
        logFile,
        cfg,
      });
      if (done || runOnce) break;
    } catch (err) {
      logEvent(logFile, { event: 'cycle_error', error: err.message });
      if (runOnce) process.exit(1);
    }
    await sleep(pollSec * 1000);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
