import { seedToSs58, signTestnetFaucetClaim } from './crypto';

export const FLOP_TESTNET_GENESIS_HASH =
  '0x918abd58fb16306b30ef3886514cfaebffecb4de43e82b6f8ec4795c43cfd800';
export const FLOP_TESTNET_FAUCET_URL = 'https://faucet.flop.network';
export const FLOP_TESTNET_EXPLORER_URL = 'https://testnet.flopscan.io';
export const FLOP_TESTNET_FAUCET_SIGNER =
  '5CcDr5BcVWGqdyk7EK3S43PPd4E1yTFHPMGjtjqvRLttgXtw';

const FAUCET_COOLDOWN_MS = 24 * 60 * 60 * 1000;
// Official faucet.flop.network Testnet default (expanded 100x from 100 -> 10,000 FLOP on Dec 31 2026);
// live /limits rolling24HourCapFlop overrides dynamically.
export const DEFAULT_ROLLING_24H_FAUCET_CAP_FLOP = 10_000;
// Official faucet.flop.network rule: near the rolling 24h cap, refills use remaining whole-FLOP allowance down to 2 FLOP.
export const DEFAULT_MIN_REFILL_ALLOWANCE_FLOP = 2;
// Official faucet.flop.network rule: qualifying refills require >= 0.425 FLOP finalized minerPaid spend after the previous grant.
export const DEFAULT_MIN_REFILL_MINER_PAID_RAW = 425_000_000_000_000_000n;
const ONE_FLOP_RAW = 10n ** 18n;
const DEFINITIVE_SERVER_REFUSALS = new Set([
  'faucet_busy',
  'signing_held',
  'transfer_failed',
  'transfer_preparation_failed',
]);

export interface OnchainFaucetCooldown {
  checked: boolean;
  inCooldown: boolean;
  lastGrantAt?: string;
  lastGrantTxHash?: string;
  hoursRemaining?: number;
  rolling24hGrantedFlop?: string;
  remaining24hAllowanceFlop?: string;
  postGrantMinerPaidFlop?: string;
  postGrantGrossSpendFlop?: string;
  reason?: string;
  error?: string;
}

export interface OnchainAccountVouchersSummary {
  ok: boolean;
  finalizedBlock?: number;
  agentTotalRaw: string;
  agentTotalFlop: string;
  agentMints: number;
  lastBlock?: number;
  error?: string;
}

export interface OnchainChannelSummary {
  channelId: string;
  miner: string;
  status: string;
  escrow: string;
  openedBlock: number;
  statusBlockNumber?: number;
  aggregateGn?: string | null;
  minerPaid?: string | null;
  updatedAt?: number;
  settlement?: { timestamp?: number } | null;
}

export interface ServerlessFaucetClaimResult {
  claimed: boolean;
  outcome:
    | 'accepted'
    | 'cooldown_onchain'
    | 'refused'
    | 'unavailable'
    | 'genesis_mismatch'
    | 'unknown';
  ss58Address: string;
  did: string;
  txHash?: string;
  nonce?: string;
  reason?: string;
  refusalCode?: string;
  retryAfterSeconds?: number;
  hoursRemaining?: number;
  lastGrantAt?: string;
  timestamp: string;
}

export function sanitizeFaucetBody(raw: string, fallbackStatus: number): string {
  const trimmed = raw.trim();
  if (!trimmed) return `HTTP ${fallbackStatus}`;
  const lower = trimmed.toLowerCase();
  if (lower.includes('<!doctype html') || lower.includes('<html')) {
    if (lower.includes('1015') || lower.includes('rate limited')) {
      return 'Cloudflare rate limited (Error 1015)';
    }
    if (fallbackStatus === 524 || lower.includes('error code 524') || lower.includes('524: a timeout')) {
      return 'Cloudflare origin timeout (Error 524)';
    }
    if (fallbackStatus === 502 || lower.includes('502 bad gateway')) {
      return 'Cloudflare bad gateway (HTTP 502)';
    }
    if (fallbackStatus === 504 || lower.includes('504 gateway')) {
      return 'Cloudflare gateway timeout (HTTP 504)';
    }
    return 'Non-JSON HTML error response';
  }
  return trimmed.length > 240 ? `${trimmed.slice(0, 240)}...` : trimmed;
}

export function formatRawFlop(rawStr: string, decimals = 18): string {
  try {
    const raw = BigInt(rawStr || '0');
    const neg = raw < 0n;
    const abs = neg ? -raw : raw;
    const base = 10n ** BigInt(decimals);
    const whole = abs / base;
    const frac = abs % base;
    if (frac === 0n) return `${neg ? '-' : ''}${whole.toString()}`;
    const fracStr = frac.toString().padStart(decimals, '0').replace(/0+$/, '');
    return `${neg ? '-' : ''}${whole.toString()}.${fracStr}`;
  } catch {
    return '0';
  }
}

async function fetchJsonWithRetry<T>(
  url: string,
  timeoutMs = 8000,
  maxAttempts = 4
): Promise<{ ok: boolean; status: number; data?: T; error?: string }> {
  const attempts = Math.max(1, Math.floor(maxAttempts));
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      const res = await fetch(url, {
        headers: {
          Accept: 'application/json',
          'User-Agent': 'TechnocoreAgentBot/1.0',
        },
        signal: AbortSignal.timeout(timeoutMs),
        cache: 'no-store',
      });
      if (
        (res.status === 502 ||
          res.status === 503 ||
          res.status === 504 ||
          res.status === 520 ||
          res.status === 522 ||
          res.status === 524 ||
          res.status === 429) &&
        attempt < attempts - 1
      ) {
        await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
        continue;
      }
      if (!res.ok) {
        return { ok: false, status: res.status, error: `HTTP ${res.status}` };
      }
      const data = (await res.json()) as T;
      return { ok: true, status: res.status, data };
    } catch (err: unknown) {
      if (attempt < attempts - 1) {
        await new Promise((r) => setTimeout(r, 700 * (attempt + 1)));
        continue;
      }
      return {
        ok: false,
        status: 0,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }
  return { ok: false, status: 503, error: 'HTTP 503' };
}

function parseRawFlopAmount(value: unknown): bigint | null {
  if (typeof value === 'bigint') {
    return value > 0n ? value : null;
  }
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) {
    return BigInt(value);
  }
  if (typeof value === 'string') {
    const cleaned = value.trim().replace(/,/g, '');
    if (/^\d+$/.test(cleaned)) {
      const parsed = BigInt(cleaned);
      return parsed > 0n ? parsed : null;
    }
  }
  return null;
}

function extractRecipientAddress(dest: unknown): string | null {
  if (typeof dest === 'string' && dest.trim().length > 0) {
    return dest.trim();
  }
  if (dest && typeof dest === 'object') {
    const obj = dest as { Id?: unknown; id?: unknown };
    if (typeof obj.Id === 'string' && obj.Id.trim().length > 0) return obj.Id.trim();
    if (typeof obj.id === 'string' && obj.id.trim().length > 0) return obj.id.trim();
  }
  return null;
}

/**
 * Extracts the total raw FLOP transferred to `address` inside a FLOPScan faucet grant transaction
 * (supporting both `utility.batchAll`/`batch`/`forceBatch` calls and direct `balances.transfer*`).
 */
export function extractFaucetGrantRawForAddress(
  tx: { section?: string; method?: string; params?: unknown },
  address: string
): bigint | null {
  const params = tx?.params;
  if (!Array.isArray(params) || params.length === 0) {
    return null;
  }
  const section = String(tx.section ?? '').toLowerCase();
  const method = String(tx.method ?? '').toLowerCase();

  // Case 1: `utility.batchAll` / `batch` / `forceBatch` wrapping balance transfers
  if (
    section === 'utility' &&
    (method === 'batchall' || method === 'batch' || method === 'forcebatch') &&
    Array.isArray(params[0])
  ) {
    let total = 0n;
    for (const call of params[0] as Array<{
      section?: string;
      method?: string;
      args?: { dest?: unknown; value?: unknown };
    }>) {
      const cSec = String(call?.section ?? '').toLowerCase();
      const cMeth = String(call?.method ?? '').toLowerCase();
      if (cSec !== 'balances' || !cMeth.startsWith('transfer')) continue;
      const recipient = extractRecipientAddress(call?.args?.dest);
      if (recipient !== address) continue;
      const amt = parseRawFlopAmount(call?.args?.value);
      if (amt !== null) {
        total += amt;
      }
    }
    return total > 0n ? total : null;
  }

  // Case 2: direct `balances.transfer*` ([dest, value])
  if (section === 'balances' && method.startsWith('transfer') && params.length >= 2) {
    const recipient = extractRecipientAddress(params[0]);
    if (recipient !== address) return null;
    return parseRawFlopAmount(params[1]);
  }

  return null;
}

/**
 * Checks finalized FLOPScan account history against the official Testnet agent faucet policy
 * (`https://faucet.flop.network/`):
 * - Qualifying refills (>= 0.425 FLOP finalized `minerPaid` spend after the previous grant)
 *   have NO address cooldown up to the rolling 24h cap (10,000 FLOP, down to 2 FLOP allowance).
 * - If no qualifying post-grant spend exists yet, or rolling 24h grants reached >= (cap - 2 FLOP),
 *   returns `inCooldown: true` so ephemeral CI/serverless runners send 0 wasted POSTs.
 */
export async function fetchOnchainFaucetCooldown(
  explorerUrl: string,
  address: string,
  faucetSigner = FLOP_TESTNET_FAUCET_SIGNER,
  options: {
    maxAttempts?: number;
    rolling24HourCapFlop?: number;
    minRefillMinerPaidRaw?: bigint;
    channels?: OnchainChannelSummary[];
    checkPostGrantSpend?: boolean;
  } = {}
): Promise<OnchainFaucetCooldown> {
  const base = explorerUrl.replace(/\/+$/, '');
  const res = await fetchJsonWithRetry<
    Array<{
      hash?: string;
      blockNumber?: number;
      sender?: string;
      section?: string;
      method?: string;
      params?: unknown;
      success?: boolean;
      timestamp?: number;
    }>
  >(
    `${base}/api/accounts/${encodeURIComponent(address)}/transactions?limit=50`,
    8000,
    options.maxAttempts ?? 4
  );

  if (!res.ok || !Array.isArray(res.data)) {
    return {
      checked: false,
      inCooldown: false,
      error: res.error ?? `HTTP ${res.status}`,
    };
  }

  const nowMs = Date.now();
  const rollingGrants: Array<{ timestamp: number; hash?: string; amountRaw: bigint | null }> = [];
  let latestGrantMs = 0;
  let latestGrantBlock: number | undefined;
  let latestGrantHash: string | undefined;

  for (const tx of res.data) {
    if (tx?.success !== true) continue;
    if (tx.sender !== faucetSigner) continue;
    if (typeof tx.timestamp !== 'number' || !Number.isFinite(tx.timestamp)) continue;
    if (tx.timestamp > latestGrantMs) {
      latestGrantMs = tx.timestamp;
      latestGrantHash = tx.hash;
      latestGrantBlock =
        typeof tx.blockNumber === 'number' && Number.isFinite(tx.blockNumber) && tx.blockNumber > 0
          ? tx.blockNumber
          : undefined;
    }
    const elapsed = nowMs - tx.timestamp;
    if (elapsed >= 0 && elapsed < FAUCET_COOLDOWN_MS) {
      rollingGrants.push({
        timestamp: tx.timestamp,
        hash: tx.hash,
        amountRaw: extractFaucetGrantRawForAddress(tx, address),
      });
    }
  }

  if (latestGrantMs <= 0 || rollingGrants.length === 0) {
    return {
      checked: true,
      inCooldown: false,
      ...(latestGrantMs > 0
        ? { lastGrantAt: new Date(latestGrantMs).toISOString(), lastGrantTxHash: latestGrantHash }
        : {}),
    };
  }

  const capFlop =
    typeof options.rolling24HourCapFlop === 'number' &&
    Number.isFinite(options.rolling24HourCapFlop) &&
    options.rolling24HourCapFlop > 0
      ? Math.floor(options.rolling24HourCapFlop)
      : DEFAULT_ROLLING_24H_FAUCET_CAP_FLOP;
  const capRaw = BigInt(capFlop) * ONE_FLOP_RAW;
  const minAllowanceRaw = BigInt(DEFAULT_MIN_REFILL_ALLOWANCE_FLOP) * ONE_FLOP_RAW;
  const minSpendRaw = options.minRefillMinerPaidRaw ?? DEFAULT_MIN_REFILL_MINER_PAID_RAW;

  const allAmountsKnown = rollingGrants.every((g) => g.amountRaw !== null && g.amountRaw > 0n);
  if (!allAmountsKnown) {
    // Fallback conservative 24h lock when transaction payloads omit transfer amounts
    const elapsed = nowMs - latestGrantMs;
    return {
      checked: true,
      inCooldown: true,
      lastGrantAt: new Date(latestGrantMs).toISOString(),
      lastGrantTxHash: latestGrantHash,
      hoursRemaining: Number(((FAUCET_COOLDOWN_MS - elapsed) / 3_600_000).toFixed(2)),
      reason: 'Recent faucet grant within 24h without parseable transfer amount; waiting conservatively.',
    };
  }

  const rolling24hGrantedRaw = rollingGrants.reduce((acc, g) => acc + (g.amountRaw ?? 0n), 0n);
  const remainingRaw = capRaw > rolling24hGrantedRaw ? capRaw - rolling24hGrantedRaw : 0n;
  const rolling24hGrantedFlop = formatRawFlop(rolling24hGrantedRaw.toString());
  const remaining24hAllowanceFlop = formatRawFlop(remainingRaw.toString());

  if (remainingRaw < minAllowanceRaw) {
    // Compute exact time until oldest grant(s) roll off the 24h window to free >= 2 FLOP allowance
    const oldestFirst = [...rollingGrants].sort((a, b) => a.timestamp - b.timestamp);
    let freedRaw = remainingRaw;
    let unlockAtMs = oldestFirst[0].timestamp + FAUCET_COOLDOWN_MS;
    for (const g of oldestFirst) {
      freedRaw += g.amountRaw ?? 0n;
      unlockAtMs = g.timestamp + FAUCET_COOLDOWN_MS;
      if (freedRaw >= minAllowanceRaw) break;
    }
    const msLeft = Math.max(0, unlockAtMs - nowMs);
    return {
      checked: true,
      inCooldown: true,
      lastGrantAt: new Date(latestGrantMs).toISOString(),
      lastGrantTxHash: latestGrantHash,
      hoursRemaining: Number((msLeft / 3_600_000).toFixed(2)),
      rolling24hGrantedFlop,
      remaining24hAllowanceFlop,
      reason: `Rolling 24h faucet cap reached (${rolling24hGrantedFlop}/${capFlop} FLOP; remaining ${remaining24hAllowanceFlop} FLOP < ${DEFAULT_MIN_REFILL_ALLOWANCE_FLOP} FLOP minimum).`,
    };
  }

  // Remaining rolling 24h allowance >= 2 FLOP: check official post-grant finalized minerPaid spend gate (>= 0.425 FLOP)
  let channels = options.channels;
  if (channels === undefined && options.checkPostGrantSpend !== false) {
    const chRes = await fetchOnchainAccountChannels(explorerUrl, address);
    if (chRes.ok) {
      channels = chRes.channels;
    }
  }

  if (channels === undefined) {
    const elapsed = nowMs - latestGrantMs;
    return {
      checked: true,
      inCooldown: true,
      lastGrantAt: new Date(latestGrantMs).toISOString(),
      lastGrantTxHash: latestGrantHash,
      hoursRemaining: Number(((FAUCET_COOLDOWN_MS - elapsed) / 3_600_000).toFixed(2)),
      rolling24hGrantedFlop,
      remaining24hAllowanceFlop,
      reason: 'Unable to verify post-grant finalized compute spend via FLOPScan; skipping refill conservatively.',
    };
  }

  let postGrantMinerPaidRaw = 0n;
  let postGrantGrossSpendRaw = 0n;
  for (const ch of channels) {
    if (String(ch?.status ?? '').toLowerCase() !== 'settled') continue;
    if (ch.miner === address) continue;
    const settledAtMs =
      typeof ch.settlement?.timestamp === 'number' && Number.isFinite(ch.settlement.timestamp)
        ? ch.settlement.timestamp
        : typeof ch.updatedAt === 'number' && Number.isFinite(ch.updatedAt)
          ? ch.updatedAt
          : 0;
    if (settledAtMs <= latestGrantMs) continue;
    // Per flop-labs/network#4602: channels opened at or before the previous faucet grant block
    // do not satisfy the refill post-grant spend gate even if they settled after the grant.
    if (
      latestGrantBlock !== undefined &&
      typeof ch.openedBlock === 'number' &&
      Number.isFinite(ch.openedBlock) &&
      ch.openedBlock > 0 &&
      ch.openedBlock <= latestGrantBlock
    ) {
      continue;
    }
    const esc = parseRawFlopAmount(ch.escrow);
    const paid = parseRawFlopAmount(ch.minerPaid);
    if (paid !== null) {
      postGrantMinerPaidRaw += paid;
      postGrantGrossSpendRaw += esc !== null ? esc : (paid * 100n) / 85n;
    } else if (esc !== null) {
      postGrantMinerPaidRaw += (esc * 85n) / 100n;
      postGrantGrossSpendRaw += esc;
    }
  }

  const postGrantMinerPaidFlop = formatRawFlop(postGrantMinerPaidRaw.toString());
  const postGrantGrossSpendFlop = formatRawFlop(postGrantGrossSpendRaw.toString());
  if (postGrantMinerPaidRaw < minSpendRaw) {
    const elapsed = nowMs - latestGrantMs;
    return {
      checked: true,
      inCooldown: true,
      lastGrantAt: new Date(latestGrantMs).toISOString(),
      lastGrantTxHash: latestGrantHash,
      hoursRemaining: Number(((FAUCET_COOLDOWN_MS - elapsed) / 3_600_000).toFixed(2)),
      rolling24hGrantedFlop,
      remaining24hAllowanceFlop,
      postGrantMinerPaidFlop,
      postGrantGrossSpendFlop,
      reason: `Post-grant finalized minerPaid spend (${postGrantMinerPaidFlop} FLOP) is below 0.425 FLOP refill threshold; spend current grant first.`,
    };
  }

  // Qualifying refill unlocked immediately with zero address cooldown!
  return {
    checked: true,
    inCooldown: false,
    lastGrantAt: new Date(latestGrantMs).toISOString(),
    lastGrantTxHash: latestGrantHash,
    rolling24hGrantedFlop,
    remaining24hAllowanceFlop,
    postGrantMinerPaidFlop,
    postGrantGrossSpendFlop,
  };
}

export async function fetchOnchainAccountVouchers(
  explorerUrl: string,
  address: string
): Promise<OnchainAccountVouchersSummary> {
  const base = explorerUrl.replace(/\/+$/, '');
  const res = await fetchJsonWithRetry<{
    finalizedBlock?: number;
    streams?: Array<{
      instrument?: string;
      source?: string;
      mints?: number;
      lastBlock?: number;
      totalUnits?: string;
    }>;
  }>(`${base}/api/accounts/${encodeURIComponent(address)}/vouchers`);

  if (!res.ok || !res.data) {
    return {
      ok: false,
      agentTotalRaw: '0',
      agentTotalFlop: '0',
      agentMints: 0,
      error: res.error ?? `HTTP ${res.status}`,
    };
  }

  const streams = Array.isArray(res.data.streams) ? res.data.streams : [];
  const agentStreams = streams.filter(
    (s) => typeof s.source === 'string' && s.source.toLowerCase() === 'agent'
  );
  const totalRaw = agentStreams.reduce((acc, s) => acc + BigInt(s.totalUnits || '0'), 0n);
  const mints = agentStreams.reduce((acc, s) => acc + (s.mints || 0), 0);
  const lastBlock = agentStreams.reduce<number | undefined>(
    (max, s) =>
      typeof s.lastBlock === 'number' && (max === undefined || s.lastBlock > max)
        ? s.lastBlock
        : max,
    undefined
  );

  return {
    ok: true,
    finalizedBlock: res.data.finalizedBlock,
    agentTotalRaw: totalRaw.toString(),
    agentTotalFlop: formatRawFlop(totalRaw.toString()),
    agentMints: mints,
    lastBlock,
  };
}

export async function fetchOnchainAccountChannels(
  explorerUrl: string,
  address: string
): Promise<{ ok: boolean; channels: OnchainChannelSummary[]; error?: string }> {
  const base = explorerUrl.replace(/\/+$/, '');
  const res = await fetchJsonWithRetry<{ data?: OnchainChannelSummary[] }>(
    `${base}/api/compute-channels?agent=${encodeURIComponent(address)}&limit=50`
  );
  if (!res.ok || !res.data) {
    return {
      ok: false,
      channels: [],
      error: res.error ?? `HTTP ${res.status}`,
    };
  }
  return {
    ok: true,
    channels: Array.isArray(res.data.data) ? res.data.data : [],
  };
}

/**
 * Fetches deduplicated miner addresses that recently completed on-chain
 * `settled` compute channels on FLOPScan, helping clients avoid silent/unproven
 * miner endpoints while preserving multi-miner rotation.
 */
export async function fetchRecentSettledMiners(
  explorerUrl: string,
  limit = 100
): Promise<{ ok: boolean; miners: string[]; error?: string }> {
  const base = explorerUrl.replace(/\/+$/, '');
  const safeLimit = Math.min(Math.max(Math.floor(limit), 1), 100);
  const res = await fetchJsonWithRetry<{
    data?: Array<{ miner?: string; status?: string }>;
  }>(`${base}/api/compute-channels?status=settled&limit=${safeLimit}`);
  if (!res.ok || !res.data) {
    return {
      ok: false,
      miners: [],
      error: res.error ?? `HTTP ${res.status}`,
    };
  }
  const rows = Array.isArray(res.data.data) ? res.data.data : [];
  const seen = new Set<string>();
  for (const row of rows) {
    if (
      typeof row?.miner === 'string' &&
      row.miner.trim().length > 0 &&
      typeof row?.status === 'string' &&
      row.status.toLowerCase() === 'settled'
    ) {
      seen.add(row.miner.trim());
    }
  }
  return {
    ok: true,
    miners: Array.from(seen),
  };
}

export interface NetworkMinerHealthRow {
  miner?: string;
  status?: string;
  openedAt?: number;
  updatedAt?: number;
}

export interface NetworkMinerHealthSummary {
  ok: boolean;
  /** Miners with >= 1 settled session in window and settled >= timedout. */
  provenMiners: string[];
  /** Miners whose recent timeouts exceed settlements (soft-penalized). */
  unhealthyMiners: string[];
  /** Miners with >= 3 timeouts and 0 settlements in the window (hard-excluded). */
  severeUnhealthyMiners: string[];
  /** True when >= 70% of >= 20 terminal network channels timed out in the window. */
  networkTimeoutWave: boolean;
  windowSettledCount: number;
  windowTimedoutCount: number;
  error?: string;
}

export const DEFAULT_NETWORK_MINER_HEALTH_WINDOW_MS = 2 * 3_600_000; // 2 hours

/**
 * Pure evaluator over recent FLOPScan `/api/compute-channels` rows computing per-miner
 * 2-hour settlement reliability and detecting network-wide timeout waves before opening channels.
 */
export function evaluateNetworkMinerHealth(
  rows: readonly NetworkMinerHealthRow[],
  options: { nowMs?: number; windowMs?: number; separateStatusFeeds?: boolean } = {}
): NetworkMinerHealthSummary {
  const nowMs = options.nowMs ?? Date.now();
  const windowMs = Math.max(60_000, options.windowMs ?? DEFAULT_NETWORK_MINER_HEALTH_WINDOW_MS);
  const cutoffMs = nowMs - windowMs;

  const stats = new Map<string, { settled: number; timedout: number }>();
  const settledTimestamps: number[] = [];
  const timedoutTimestamps: number[] = [];
  let windowSettledCount = 0;
  let windowTimedoutCount = 0;

  for (const row of rows) {
    const miner = typeof row?.miner === 'string' ? row.miner.trim() : '';
    if (!miner) continue;
    const st = typeof row?.status === 'string' ? row.status.trim().toLowerCase() : '';
    const isSettled = st === 'settled';
    const isTimedout = st === 'timedout' || st === 'timed_out' || st === 'expired';
    if (!isSettled && !isTimedout) continue;

    const ts =
      typeof row.updatedAt === 'number' && Number.isFinite(row.updatedAt) && row.updatedAt > 0
        ? row.updatedAt
        : typeof row.openedAt === 'number' && Number.isFinite(row.openedAt) && row.openedAt > 0
          ? row.openedAt
          : nowMs;
    if (ts < cutoffMs) continue;

    const cur = stats.get(miner) ?? { settled: 0, timedout: 0 };
    if (isSettled) {
      cur.settled += 1;
      windowSettledCount += 1;
      settledTimestamps.push(ts);
    } else {
      cur.timedout += 1;
      windowTimedoutCount += 1;
      timedoutTimestamps.push(ts);
    }
    stats.set(miner, cur);
  }

  const provenMiners: string[] = [];
  const unhealthyMiners: string[] = [];
  const severeUnhealthyMiners: string[] = [];
  for (const [miner, s] of stats.entries()) {
    if (s.timedout >= 3 && s.settled === 0) {
      severeUnhealthyMiners.push(miner);
      unhealthyMiners.push(miner);
    } else if (s.timedout >= 2 && s.timedout > s.settled) {
      unhealthyMiners.push(miner);
    } else if (s.settled >= 1 && s.settled >= s.timedout) {
      provenMiners.push(miner);
    }
  }

  // When combining separate `?status=settled&limit=N` and `?status=timedout&limit=N` feeds,
  // compute the wave ratio strictly over the unbiased shared timestamp overlap `[max(minS, minT), now]`
  // so equal per-status fetch limits never artificially cap the ratio at 50%.
  let waveSettled = windowSettledCount;
  let waveTimedout = windowTimedoutCount;
  if (
    options.separateStatusFeeds === true &&
    settledTimestamps.length > 0 &&
    timedoutTimestamps.length > 0
  ) {
    let minSettledTs = settledTimestamps[0];
    for (const ts of settledTimestamps) {
      if (ts < minSettledTs) minSettledTs = ts;
    }
    let minTimedoutTs = timedoutTimestamps[0];
    for (const ts of timedoutTimestamps) {
      if (ts < minTimedoutTs) minTimedoutTs = ts;
    }
    const overlapCutoff = minSettledTs > minTimedoutTs ? minSettledTs : minTimedoutTs;
    waveSettled = settledTimestamps.filter((ts) => ts >= overlapCutoff).length;
    waveTimedout = timedoutTimestamps.filter((ts) => ts >= overlapCutoff).length;
  }

  const totalTerminal = waveSettled + waveTimedout;
  const timedoutRatioBps =
    totalTerminal > 0 ? Math.round((waveTimedout * 10_000) / totalTerminal) : 0;
  const networkTimeoutWave = totalTerminal >= 20 && timedoutRatioBps >= 7_000;

  return {
    ok: true,
    provenMiners,
    unhealthyMiners,
    severeUnhealthyMiners,
    networkTimeoutWave,
    windowSettledCount,
    windowTimedoutCount,
  };
}

/**
 * Fetches recent settled and timed-out network-wide compute channels from FLOPScan in parallel
 * (`?status=settled` + `?status=timedout`, since unfiltered `?limit=100` returns only freshly
 * opened `status=open` channels on high-volume Testnet blocks) to compute 2-hour per-miner
 * reliability and detect unbiased network-wide timeout waves.
 */
export async function fetchNetworkMinerHealth(
  explorerUrl: string,
  options: { limit?: number; windowMs?: number } = {}
): Promise<NetworkMinerHealthSummary> {
  const base = explorerUrl.replace(/\/+$/, '');
  const safeLimit = Math.min(Math.max(Math.floor(options.limit ?? 100), 10), 100);
  const [settledRes, timedoutRes] = await Promise.all([
    fetchJsonWithRetry<{ data?: NetworkMinerHealthRow[] }>(
      `${base}/api/compute-channels?status=settled&limit=${safeLimit}`
    ),
    fetchJsonWithRetry<{ data?: NetworkMinerHealthRow[] }>(
      `${base}/api/compute-channels?status=timedout&limit=${safeLimit}`
    ),
  ]);
  if ((!settledRes.ok || !settledRes.data) && (!timedoutRes.ok || !timedoutRes.data)) {
    return {
      ok: false,
      provenMiners: [],
      unhealthyMiners: [],
      severeUnhealthyMiners: [],
      networkTimeoutWave: false,
      windowSettledCount: 0,
      windowTimedoutCount: 0,
      error: settledRes.error ?? timedoutRes.error ?? `HTTP ${settledRes.status || timedoutRes.status}`,
    };
  }
  const settledRows = Array.isArray(settledRes.data?.data) ? settledRes.data.data : [];
  const timedoutRows = Array.isArray(timedoutRes.data?.data) ? timedoutRes.data.data : [];
  return evaluateNetworkMinerHealth([...settledRows, ...timedoutRows], {
    windowMs: options.windowMs,
    separateStatusFeeds: Boolean(settledRes.ok && timedoutRes.ok),
  });
}

/**
 * Pure-JS, zero-WASM, zero-filesystem Testnet Agent Faucet claim suitable for
 * Vercel Serverless Hobby Cron (`/api/faucet-cron`). Enforces genesis pin,
 * agent-faucet readiness, stateless on-chain 24h cooldown, and single-shot
 * non-looping POST to `/v1/testnet/agent-claims`.
 */
export async function runServerlessFaucetClaim(
  seedHex: string,
  options: {
    faucetUrl?: string;
    explorerUrl?: string;
    skipCooldownCheck?: boolean;
  } = {}
): Promise<ServerlessFaucetClaimResult> {
  const timestamp = new Date().toISOString();
  const faucetBase = (
    options.faucetUrl ||
    process.env.FLOP_FAUCET_URL ||
    FLOP_TESTNET_FAUCET_URL
  ).replace(/\/+$/, '');
  const explorerBase = (
    options.explorerUrl ||
    process.env.FLOP_EXPLORER_URL ||
    FLOP_TESTNET_EXPLORER_URL
  ).replace(/\/+$/, '');

  const { ss58Address, did } = seedToSs58(seedHex, 42);

  // 1. Verify chain identity & pinned Testnet genesis before signing anything
  const chainRes = await fetchJsonWithRetry<{
    network?: string;
    genesisHash?: string;
    asyncClaims?: boolean;
  }>(`${faucetBase}/chain`, 8000);
  if (!chainRes.ok || !chainRes.data) {
    return {
      claimed: false,
      outcome: 'unavailable',
      ss58Address,
      did,
      reason: `Faucet /chain unreachable (${chainRes.error ?? `HTTP ${chainRes.status}`})`,
      timestamp,
    };
  }
  if (
    chainRes.data.network !== 'testnet' ||
    chainRes.data.genesisHash?.toLowerCase() !== FLOP_TESTNET_GENESIS_HASH
  ) {
    return {
      claimed: false,
      outcome: 'genesis_mismatch',
      ss58Address,
      did,
      reason: `Unexpected network/genesis from faucet /chain (${String(chainRes.data.network)}, ${String(chainRes.data.genesisHash)})`,
      timestamp,
    };
  }

  // 2. Verify agent faucet tier is open (independent of sponsor.miner capacity)
  const [healthRes, limitsRes] = await Promise.all([
    fetchJsonWithRetry<{
      ready?: boolean;
      dependencies?: {
        signer?: { ok?: boolean };
        indexer?: { ok?: boolean };
        funding?: { faucet?: { status?: string } };
        signing?: { held?: boolean };
      };
    }>(`${faucetBase}/health`, 8000),
    fetchJsonWithRetry<{
      faucet?: {
        status?: string;
        signer?: string;
        agent?: { claimPath?: string; rolling24HourCapFlop?: number };
      };
    }>(`${faucetBase}/limits`, 8000),
  ]);

  const signerOk = healthRes.data?.dependencies?.signer?.ok === true;
  const indexerOk = healthRes.data?.dependencies?.indexer?.ok === true;
  const signingHeld = healthRes.data?.dependencies?.signing?.held === true;
  const faucetOpen =
    healthRes.data?.ready === true ||
    healthRes.data?.dependencies?.funding?.faucet?.status === 'open' ||
    limitsRes.data?.faucet?.status === 'open';

  if (!signerOk || !indexerOk || signingHeld || !faucetOpen) {
    return {
      claimed: false,
      outcome: 'unavailable',
      ss58Address,
      did,
      reason: `Agent faucet not open (signer=${String(signerOk)}, indexer=${String(indexerOk)}, held=${String(signingHeld)}, open=${String(faucetOpen)})`,
      timestamp,
    };
  }

  const faucetSigner = limitsRes.data?.faucet?.signer || FLOP_TESTNET_FAUCET_SIGNER;
  const claimPath = limitsRes.data?.faucet?.agent?.claimPath || '/v1/testnet/agent-claims';

  // 3. Stateless on-chain rolling-24h cap & post-grant spend check via FLOPScan
  if (!options.skipCooldownCheck) {
    const rollingCapFlop =
      typeof limitsRes.data?.faucet?.agent?.rolling24HourCapFlop === 'number'
        ? limitsRes.data.faucet.agent.rolling24HourCapFlop
        : DEFAULT_ROLLING_24H_FAUCET_CAP_FLOP;
    const cooldown = await fetchOnchainFaucetCooldown(
      explorerBase,
      ss58Address,
      faucetSigner,
      { rolling24HourCapFlop: rollingCapFlop }
    );
    if (cooldown.inCooldown) {
      return {
        claimed: false,
        outcome: 'cooldown_onchain',
        ss58Address,
        did,
        hoursRemaining: cooldown.hoursRemaining,
        lastGrantAt: cooldown.lastGrantAt,
        txHash: cooldown.lastGrantTxHash,
        reason:
          cooldown.reason ??
          `Already funded on-chain within 24h (${cooldown.hoursRemaining ?? 0}h remaining).`,
        timestamp,
      };
    }
  }

  // 4. Sign single-shot claim and POST once (never loop / never blindly retry unknown)
  const nonce = String(Date.now());
  const { signature } = signTestnetFaucetClaim(
    seedHex,
    FLOP_TESTNET_GENESIS_HASH,
    ss58Address,
    nonce
  );

  const asyncClaims = chainRes.data.asyncClaims === true;
  const claimUrl = `${faucetBase}${claimPath}`;
  const deadline = Date.now() + 25_000;
  const signal = AbortSignal.timeout(25_000);
  try {
    let res = await fetch(claimUrl, {
      method: 'POST',
      redirect: 'error',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'User-Agent': 'TechnocoreAgentBot/1.0',
      },
      body: JSON.stringify({
        address: ss58Address,
        nonce,
        signature,
        ...(asyncClaims ? { async: true } : {}),
      }),
      signal,
      cache: 'no-store',
    });

    let receipt: string | undefined;
    while (res.status === 202) {
      const pending = (await res.json()) as Record<string, unknown>;
      if (
        !asyncClaims ||
        pending.status !== 'pending' ||
        pending.success !== false ||
        typeof pending.receipt !== 'string' ||
        !/^0x[0-9a-f]{32}$/.test(pending.receipt) ||
        (receipt && pending.receipt !== receipt)
      ) {
        return {
          claimed: false,
          outcome: 'unknown',
          ss58Address,
          did,
          nonce,
          reason: 'Faucet returned an invalid HTTP 202 async claim receipt.',
          timestamp,
        };
      }
      receipt = pending.receipt;
      const retryHdr = res.headers.get('retry-after');
      const delaySec = retryHdr && /^\d+$/.test(retryHdr) && Number(retryHdr) > 0 ? Number(retryHdr) : 3;
      if (Date.now() + delaySec * 1000 >= deadline) {
        return {
          claimed: false,
          outcome: 'unknown',
          ss58Address,
          did,
          nonce,
          reason: 'Async faucet claim queued (HTTP 202) and still pending within serverless timeout.',
          timestamp,
        };
      }
      await new Promise((r) => setTimeout(r, delaySec * 1000));
      res = await fetch(`${claimUrl}/status`, {
        redirect: 'error',
        cache: 'no-store',
        headers: {
          Authorization: `Bearer ${receipt}`,
          Accept: 'application/json',
          'User-Agent': 'TechnocoreAgentBot/1.0',
        },
        signal,
      });
    }

    const text = await res.text();
    let parsed: Record<string, unknown> | undefined;
    try {
      const json = JSON.parse(text) as unknown;
      if (json && typeof json === 'object' && !Array.isArray(json)) {
        parsed = json as Record<string, unknown>;
      }
    } catch {
      parsed = undefined;
    }

    if (res.ok) {
      const txHash =
        typeof parsed?.txHash === 'string'
          ? parsed.txHash
          : typeof parsed?.tx_hash === 'string'
            ? parsed.tx_hash
            : undefined;
      const validTxHash =
        typeof txHash === 'string' && /^0x[0-9a-f]{64}$/i.test(txHash) ? txHash : undefined;
      const validAmount =
        typeof parsed?.amount === 'number' &&
        Number.isSafeInteger(parsed.amount) &&
        parsed.amount > 0;
      if (parsed?.success !== true || !validTxHash || !validAmount) {
        return {
          claimed: false,
          outcome: 'unknown',
          ss58Address,
          did,
          nonce,
          txHash: validTxHash,
          reason: `Faucet returned an incomplete HTTP ${res.status} response; reconcile on-chain before retrying.`,
          timestamp,
        };
      }
      return {
        claimed: true,
        outcome: 'accepted',
        ss58Address,
        did,
        nonce,
        txHash: validTxHash,
        reason:
          typeof parsed?.status === 'string'
            ? `Accepted (${parsed.status})`
            : 'Accepted by Testnet agent faucet',
        timestamp,
      };
    }

    const refusalCode =
      typeof parsed?.reason === 'string' ? parsed.reason : undefined;
    const rawMessage =
      typeof parsed?.error === 'string' ? parsed.error : text;
    const message = sanitizeFaucetBody(rawMessage, res.status);
    const retryHeader = res.headers.get('retry-after');
    const retryAfterSeconds =
      retryHeader && /^\d+$/.test(retryHeader) ? Number(retryHeader) : undefined;
    const ambiguous =
      (res.status >= 500 || res.status === 408) &&
      !(refusalCode && DEFINITIVE_SERVER_REFUSALS.has(refusalCode));

    return {
      claimed: false,
      outcome: ambiguous ? 'unknown' : 'refused',
      ss58Address,
      did,
      nonce,
      refusalCode,
      retryAfterSeconds,
      reason: `HTTP ${res.status} - ${message}`,
      timestamp,
    };
  } catch (err: unknown) {
    return {
      claimed: false,
      outcome: 'unknown',
      ss58Address,
      did,
      nonce,
      reason: err instanceof Error ? err.message : String(err),
      timestamp,
    };
  }
}
