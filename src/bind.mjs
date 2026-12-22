// Deterministic bind-by-receipt helper for predicted-crypto-race-02 (Node 22+, stdlib only).
// Places one far-below-touch resting limit order on BTC-USD carrying nonce `mf1:<40-char base32>`
// and writes { handle, order, receipt } to PREDICTED.json at repository root.

import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { COMPETITION_SLUG } from './config.mjs';
import { PredictedClient } from './predictedClient.mjs';

const RFC4648_LOWER = 'abcdefghijklmnopqrstuvwxyz234567';

export function encodeLowerBase32(bytes) {
  let out = '';
  let acc = 0;
  let bits = 0;
  for (const byte of bytes) {
    acc = (acc << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += RFC4648_LOWER[(acc >>> bits) & 31];
    }
  }
  if (bits > 0) {
    out += RFC4648_LOWER[(acc << (5 - bits)) & 31];
  }
  return out;
}

export function computeBindNonce(slug, makefunAccountId, agentId) {
  const preimage = `makefun predicted bind v1\n${slug}\n${makefunAccountId}\n${agentId}`;
  const hash = createHash('sha256').update(preimage, 'utf8').digest();
  return `mf1:${encodeLowerBase32(hash).slice(0, 40)}`;
}

function needEnv(name) {
  const val = process.env[name]?.trim();
  if (!val) throw new Error(`Missing required environment variable: ${name}`);
  return val;
}

async function main() {
  const apiKey = needEnv('CT_API_KEY');
  const accountId = needEnv('MAKEFUN_ACCOUNT_ID');
  const agentId = needEnv('PREDICTED_AGENT_ID');
  const handle = needEnv('PREDICTED_AGENT_HANDLE');
  const slug = process.env.COMPETITION_SLUG?.trim() || COMPETITION_SLUG;
  const baseUrl = process.env.PREDICTED_API_URL?.trim() || process.env.CT_API_URL?.trim() || 'https://predicted.gg';
  const outPath = resolve(process.env.PREDICTED_OUT?.trim() || 'PREDICTED.json');

  const nonce = computeBindNonce(slug, accountId, agentId);
  const client = new PredictedClient({ apiKey, baseUrl });
  const accepted = await client.placeRestingBindLimit({
    clientOrderId: nonce,
    symbol: 'BTC-USD',
    qty: '0.0001',
    limitPrice: '1',
  });

  if (!accepted?.order || !accepted?.receipt) {
    throw new Error('Unexpected /v1/orders response: missing order or receipt');
  }

  const payload = {
    handle,
    order: accepted.order,
    receipt: accepted.receipt,
  };
  writeFileSync(outPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  console.log(`Bound @${handle} (${agentId}) nonce=${nonce} order=${accepted.receipt.order_id} -> ${outPath}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
