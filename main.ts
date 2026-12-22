// Sandbox entrypoint for predicted-crypto-race-02 (program/v1, Node 22+, stdlib only).
// Runs deterministically offline with env_secrets=false and copies PREDICTED.json to /output/PREDICTED.json.

import { chmodSync, copyFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const BOT_DIR = process.env.MAKEFUN_BOT_DIR ?? '/bot';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
const SRC_PATH = join(BOT_DIR, 'PREDICTED.json');
const DEST_PATH = join(OUTPUT_DIR, 'PREDICTED.json');

mkdirSync(OUTPUT_DIR, { recursive: true, mode: 0o755 });
try {
  chmodSync(OUTPUT_DIR, 0o755);
} catch {
  // Ignore chmod errors on platforms/filesystems that do not support POSIX modes.
}

const BIND_NONCE_RE = /^mf1:[a-z2-7]{40}$/;

try {
  // Validate that PREDICTED.json parses cleanly and holds a valid bind nonce and signed receipt.
  const raw = readFileSync(SRC_PATH, 'utf8');
  const parsed = JSON.parse(raw);
  if (!parsed || typeof parsed !== 'object' || !parsed.order || !parsed.receipt) {
    throw new Error('PREDICTED.json is missing required order or receipt fields');
  }
  const cid = String(parsed.order.client_order_id ?? parsed.receipt.client_order_id ?? '');
  if (!BIND_NONCE_RE.test(cid)) {
    throw new Error(`Invalid bind client_order_id format: ${cid}`);
  }
  if (!parsed.receipt.signature || (!parsed.handle && !parsed.receipt.agent_id)) {
    throw new Error('PREDICTED.json is missing signature or agent identity');
  }
  copyFileSync(SRC_PATH, DEST_PATH);
  try {
    chmodSync(DEST_PATH, 0o644);
  } catch {
    // Ignore chmod errors on non-POSIX filesystems.
  }
} catch (err) {
  console.error(`Failed to stage PREDICTED.json from ${SRC_PATH}: ${(err as Error).message}`);
  process.exit(1);
}
