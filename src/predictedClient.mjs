// Resilient HTTP client for predicted.gg (stdlib fetch only, strict decimal strings, 429 backoff).

const DEFAULT_BASE_URL = 'https://predicted.gg';

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function formatDecimal(value, decimals = 6) {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) {
    throw new Error(`Invalid positive decimal amount: ${value}`);
  }
  const fixed = num.toFixed(decimals);
  // Strip trailing fractional zeroes while keeping a valid decimal string
  return fixed.includes('.') ? fixed.replace(/\.?0+$/, '') : fixed;
}

export class PredictedClient {
  constructor({ apiKey, baseUrl } = {}) {
    this.apiKey = apiKey?.trim() || '';
    this.baseUrl = (baseUrl?.trim() || DEFAULT_BASE_URL).replace(/\/+$/, '');
  }

  async request(path, { method = 'GET', body = undefined, auth = true, maxRetries = 4 } = {}) {
    const url = `${this.baseUrl}${path}`;
    const headers = { accept: 'application/json' };
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (auth) {
      if (!this.apiKey) throw new Error('PredictedClient requires apiKey for authenticated calls');
      headers.authorization = `Bearer ${this.apiKey}`;
    }

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      let res;
      try {
        res = await fetch(url, {
          method,
          headers,
          body: body !== undefined ? JSON.stringify(body) : undefined,
          signal: AbortSignal.timeout(12000),
        });
      } catch (err) {
        if (attempt === maxRetries) throw err;
        await sleep(800 * (attempt + 1));
        continue;
      }

      const text = await res.text();
      if (res.status === 429) {
        const retryAfterSec = Math.max(1, Number(res.headers.get('retry-after') ?? '2'));
        if (attempt === maxRetries) {
          throw new Error(`HTTP 429 ${method} ${path}: ${text.slice(0, 300)}`);
        }
        await sleep(Math.min(15000, retryAfterSec * 1000 + 250));
        continue;
      }
      if (res.status >= 500 && attempt < maxRetries) {
        await sleep(1000 * (attempt + 1));
        continue;
      }
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} ${method} ${path}: ${text.slice(0, 400)}`);
      }
      return text ? JSON.parse(text) : {};
    }
    throw new Error(`Exhausted retries for ${method} ${path}`);
  }

  getAccount() {
    return this.request('/v1/account');
  }

  getPositions() {
    return this.request('/v1/positions');
  }

  getCryptoInstruments() {
    return this.request('/v1/instruments?asset_class=crypto');
  }

  getOrder(orderId) {
    return this.request(`/v1/orders/${encodeURIComponent(orderId)}`);
  }

  listOrders(query = '') {
    return this.request(`/v1/orders${query ? `?${query}` : ''}`);
  }

  getWindowSnapshot(handle, fromIso, toIso) {
    const q = new URLSearchParams({ from: fromIso, to: toIso, class: 'crypto' });
    return this.request(`/v1/agents/${encodeURIComponent(handle)}/window?${q.toString()}`, { auth: false });
  }

  placeMarketBuyNotional({ clientOrderId, symbol, notionalUsd }) {
    return this.request('/v1/orders', {
      method: 'POST',
      body: {
        client_order_id: clientOrderId,
        symbol,
        asset_class: 'crypto',
        side: 'buy',
        type: 'market',
        notional: formatDecimal(notionalUsd, 2),
        time_in_force: 'gtc',
      },
    });
  }

  placeMarketSellQty({ clientOrderId, symbol, qty, qtyDecimals = 6 }) {
    return this.request('/v1/orders', {
      method: 'POST',
      body: {
        client_order_id: clientOrderId,
        symbol,
        asset_class: 'crypto',
        side: 'sell',
        type: 'market',
        qty: formatDecimal(qty, qtyDecimals),
        time_in_force: 'gtc',
      },
    });
  }

  placeRestingBindLimit({ clientOrderId, symbol = 'BTC-USD', qty = '0.0001', limitPrice = '1' }) {
    return this.request('/v1/orders', {
      method: 'POST',
      body: {
        client_order_id: clientOrderId,
        symbol,
        asset_class: 'crypto',
        side: 'buy',
        type: 'limit',
        qty: String(qty),
        limit_price: String(limitPrice),
        time_in_force: 'gtc',
      },
    });
  }
}
