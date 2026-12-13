import { seedToSs58, signTestnetFaucetClaim } from './crypto';

export const FLOP_TESTNET_GENESIS_HASH =
  '0x918abd58fb16306b30ef3886514cfaebffecb4de43e82b6f8ec4795c43cfd800';
export const FLOP_TESTNET_FAUCET_URL = 'https://faucet.flop.network';
export const FLOP_TESTNET_EXPLORER_URL = 'https://testnet.flopscan.io';
export const FLOP_TESTNET_FAUCET_SIGNER =
  '5CcDr5BcVWGqdyk7EK3S43PPd4E1yTFHPMGjtjqvRLttgXtw';

const FAUCET_COOLDOWN_MS = 24 * 60 * 60 * 1000;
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
        (res.status === 502 || res.status === 503 || res.status === 504 || res.status === 429) &&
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

/**
 * Checks finalized FLOPScan account history to detect whether the official
 * Testnet faucet signer already funded this wallet within the last 24 hours.
 * Works statelessly on Vercel Serverless and GitHub Actions.
 */
export async function fetchOnchainFaucetCooldown(
  explorerUrl: string,
  address: string,
  faucetSigner = FLOP_TESTNET_FAUCET_SIGNER,
  options: { maxAttempts?: number } = {}
): Promise<OnchainFaucetCooldown> {
  const base = explorerUrl.replace(/\/+$/, '');
  const res = await fetchJsonWithRetry<
    Array<{
      hash?: string;
      sender?: string;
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

  let latestGrantMs = 0;
  let latestGrantHash: string | undefined;
  for (const tx of res.data) {
    if (tx?.success !== true) continue;
    if (tx.sender !== faucetSigner) continue;
    if (typeof tx.timestamp === 'number' && tx.timestamp > latestGrantMs) {
      latestGrantMs = tx.timestamp;
      latestGrantHash = tx.hash;
    }
  }

  if (latestGrantMs <= 0) {
    return { checked: true, inCooldown: false };
  }

  const elapsed = Date.now() - latestGrantMs;
  if (elapsed >= 0 && elapsed < FAUCET_COOLDOWN_MS) {
    return {
      checked: true,
      inCooldown: true,
      lastGrantAt: new Date(latestGrantMs).toISOString(),
      lastGrantTxHash: latestGrantHash,
      hoursRemaining: Number(((FAUCET_COOLDOWN_MS - elapsed) / 3_600_000).toFixed(2)),
    };
  }

  return {
    checked: true,
    inCooldown: false,
    lastGrantAt: new Date(latestGrantMs).toISOString(),
    lastGrantTxHash: latestGrantHash,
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
    `${base}/api/compute-channels?agent=${encodeURIComponent(address)}&limit=20`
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
        agent?: { claimPath?: string };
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

  // 3. Stateless on-chain 24h cooldown check via FLOPScan (prevents wasted claims)
  if (!options.skipCooldownCheck) {
    const cooldown = await fetchOnchainFaucetCooldown(
      explorerBase,
      ss58Address,
      faucetSigner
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
        reason: `Already funded on-chain within 24h (${cooldown.hoursRemaining ?? 0}h remaining).`,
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
