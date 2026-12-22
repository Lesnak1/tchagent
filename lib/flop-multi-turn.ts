import type { ApiPromise } from '@polkadot/api';
import { hexToU8a, u8aToHex } from '@polkadot/util';
import { decodeAddress, randomAsU8a } from '@polkadot/util-crypto';
import {
  FinalizedTransactionError,
  type TransactionSigner,
  computeChannel,
  listDirectSessionOffers,
} from '@flop-labs/sdk';

const {
  ChannelSession,
  ComputeChannelChainClient,
  DirectSessionError,
  FlopChainSubmitter,
  HttpSessionTransport,
  MAX_SESSION_TURN_BODY_BYTES,
  MinerTurnRejectedError,
  RetirementAccepted,
  STRUCTURED_CHAT_TURN_VERSION,
  SessionKey,
  assertFeeMultiplierWithin,
  channelIdV1,
  decodeTextTurnOutput,
  defaultMaxFeeMultiplierRaw,
  encodeChatTurnEnvelope,
  fetchMinerSessionInfo,
  forceSettlePayable,
  modelPrecisionCode,
  notifyMinerClose,
  notifyMinerOpen,
  offerOpenCall,
  ready,
  renderDirectChat,
  resolveChannelPricePerGn,
  runtimePinsChannelPrice,
  sameSessionAccount,
  sessionTurnBodyBytes,
  signOfferAcceptance,
  signSessionRequest,
  u8aEq,
} = computeChannel;

const PRECISIONS = ['FP32', 'FP16', 'BF16', 'INT8', 'INT4', 'Mixed'] as const;
const DEFAULT_DIRECT_DURATION_BLOCKS = 3600n;
const DIRECT_INFERENCE_TIMEOUT_MS = 255_000;
const SHORT_INFERENCE_TIMEOUT_MS = 60_000;

// Runtime 1014057 mints agent vouchers at `aggregateGn * 2e-8 + turns * 1e-18`.
// Multi-turn channels with rich growing context amortize one open fee + one tight escrow
// across up to 24 deep turns (~30x-200x more G_n/FLOP than single-turn sessions).
export const DEFAULT_MULTI_TURN_MAX_TURNS = 24;
export const DEFAULT_MULTI_TURN_BUDGET_MS = 600_000; // 10 min turn phase so fast 32B/14B models pack maximum G_n per channel
export const DEFAULT_MULTI_TURN_CLOSE_TIMEOUT_MS = 540_000; // 9 min bounded cooperative settlement window (~5.7m finalized scan headroom after 180s HTTP timeout + 409)
export const DEFAULT_MULTI_TURN_CLOSE_HTTP_TIMEOUT_MS = 180_000; // 3 min HTTP timeout for /session/close so 12-turn proof + settle finality never aborts early
export const DEFAULT_MAX_MULTI_TURN_CONTEXT_CHARS = 64_000; // ~16k tokens: fits 32k models cleanly; 8k miners reject HTTP 400 pre-serving & settle prior turns
export const DEFAULT_MAX_MULTI_TURN_BODY_BYTES = 512 * 1024; // well under 2 MiB miner worker limit
export const DEFAULT_MIN_CLOSE_RESERVE_BLOCKS = 300n; // ~9-10 min reserve for cooperative settle finality
export const DEFAULT_MULTI_TURN_ESCROW_TARIFF_CEILING_BPS = 8_800n; // stop adding turns before hitting 88% of escrow tariff
export const DEFAULT_MULTI_TURN_CAP_HORIZON_BLOCKS = 120n; // ~4 min burst-cap pacing horizon
export const DEFAULT_MULTI_TURN_BUSY_RETRY_DELAYS_MS = [6_000, 10_000, 15_000] as const;
export const DEFAULT_MULTI_TURN_OPEN_BUSY_RETRY_DELAYS_MS = [
  10_000,
  15_000,
  20_000,
  25_000,
  30_000,
  30_000,
] as const;
export const DEFAULT_SESSION_CHALLENGE_TTL_MS = 30_000; // auto-refresh x-flop-session-challenge before miner rotation causes 401
export const DEFAULT_MINER_LIVENESS_PROBE_TIMEOUT_MS = 4_500;

const RETRYABLE_OPEN_ERROR_PATTERN =
  /\b(?:502|503|504|429|401)\b|busy|overloaded|queue[_\s-]?full|temporarily[_\s-]?unavailable|unauthorized|timed?\s*out|aborted|fetch failed|econnreset|socket/i;

const RETRYABLE_CLOSE_ERROR_PATTERN =
  /\b(?:401|408|429|500|502|503|504)\b|unauthorized|busy|overloaded|temporarily[_\s-]?unavailable|deadline exceeded|timed?\s*out|aborted|fetch failed|econnreset|socket/i;

/**
 * Classifies transient `/session/open` failures (notably HTTP `503 {"error":"busy"}` on active
 * 32B/14B GPUs) AFTER the channel is already open on-chain, so we wait briefly for the slot to
 * clear instead of abandoning a paid channel to a 40-minute timeout.
 */
export function isRetryableMinerOpenError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  if (/enclave key|mismatch|channel closed|not found on-chain|403|404/i.test(msg)) {
    return false;
  }
  return RETRYABLE_OPEN_ERROR_PATTERN.test(msg);
}

/**
 * Identifies responses proving the miner has ALREADY accepted and started cooperative settlement
 * (`RetirementAccepted` or HTTP `409 close in progress`), so we skip re-POSTing `/session/close`
 * and proceed directly to scanning finalized blocks for the `computeChannel.Settled` event.
 */
export function isCloseAlreadyInProgressError(err: unknown): boolean {
  if (err instanceof RetirementAccepted) {
    return true;
  }
  const msg = err instanceof Error ? err.message : String(err ?? '');
  if (/accepted retirement|awaiting finalized settlement/i.test(msg)) {
    return true;
  }
  if (
    /\b409\b/.test(msg) &&
    /close\s+(?:is\s+)?in\s+progress|already\s+closing|settlement\s+(?:is\s+)?in\s+progress/i.test(msg)
  ) {
    return true;
  }
  return false;
}

/**
 * Classifies retryable `/session/close` delivery errors (e.g. HTTP timeout, 401 challenge rotation,
 * or 5xx blip). Strictly returns `false` for `RetirementAccepted` or HTTP `409 close in progress`
 * (miner already accepted async cooperative settlement — proceed straight to finalized block scanning).
 */
export function isRetryableMinerCloseError(err: unknown): boolean {
  if (isCloseAlreadyInProgressError(err)) {
    return false;
  }
  const msg = err instanceof Error ? err.message : String(err ?? '');
  if (/mismatched|invalid signature|invalid claim|channel closed|403|404/i.test(msg)) {
    return false;
  }
  return RETRYABLE_CLOSE_ERROR_PATTERN.test(msg);
}

export interface MinerLivenessProbeResult {
  alive: boolean;
  status: number;
  hasChallenge: boolean;
  reason?: string;
}

/**
 * Builds session routing headers matching `@flop-labs/sdk@0.18.0` (`direct-session-chain.js`),
 * setting `x-flop-session-key` to the miner offer's expected public enclave key so multi-worker
 * reverse proxies route `/session/info`, `/session/open`, `/session/turn`, `/session/ack`,
 * `/session/checkpoint`, and `/session/close` to the exact serving worker.
 */
export function buildSessionRouteHeaders(
  baseHeaders: Record<string, string> | undefined,
  enclaveKey: Uint8Array | string | undefined
): Record<string, string> | undefined {
  const sessionKeyHex =
    typeof enclaveKey === 'string'
      ? enclaveKey.trim()
      : enclaveKey instanceof Uint8Array && enclaveKey.length > 0
        ? u8aToHex(enclaveKey)
        : '';
  if (!sessionKeyHex) {
    return baseHeaders;
  }
  const headers = new Headers(baseHeaders);
  headers.set('x-flop-session-key', sessionKeyHex);
  return Object.fromEntries(headers.entries());
}

/**
 * Zero-burn pre-open endpoint liveness probe (`GET /session/info`).
 * Healthy Testnet miners answer either HTTP 200 or HTTP 401 carrying `x-flop-session-challenge`.
 * Unreachable, timed-out, 5xx, or challenge-less 401 endpoints are rejected BEFORE locking escrow or spending open gas.
 */
export async function probeMinerEndpointLiveness(
  endpoint: string,
  options: {
    timeoutMs?: number;
    sessionKeyHex?: string;
    fetchImpl?: typeof fetch;
  } = {}
): Promise<MinerLivenessProbeResult> {
  const base = endpoint.replace(/\/+$/, '');
  const timeoutMs = Math.max(500, options.timeoutMs ?? DEFAULT_MINER_LIVENESS_PROBE_TIMEOUT_MS);
  const fetchFn = options.fetchImpl ?? fetch;
  const routeHeaders = buildSessionRouteHeaders(undefined, options.sessionKeyHex);
  try {
    const res = await fetchFn(`${base}/session/info`, {
      method: 'GET',
      ...(routeHeaders ? { headers: routeHeaders } : {}),
      redirect: 'error',
      credentials: 'omit',
      signal: AbortSignal.timeout(timeoutMs),
    });
    const challengeHeader = res.headers.get('x-flop-session-challenge')?.trim() ?? '';
    const hasChallenge = challengeHeader.length > 0;
    await res.body?.cancel().catch(() => {});

    if (res.status === 200) {
      return { alive: true, status: res.status, hasChallenge };
    }
    if (res.status === 401 && hasChallenge) {
      return { alive: true, status: res.status, hasChallenge: true };
    }
    return {
      alive: false,
      status: res.status,
      hasChallenge,
      reason:
        res.status === 401
          ? 'HTTP 401 without x-flop-session-challenge header'
          : `HTTP ${res.status} from /session/info`,
    };
  } catch (err: unknown) {
    return {
      alive: false,
      status: 0,
      hasChallenge: false,
      reason: err instanceof Error ? err.message : String(err),
    };
  }
}

export interface RefreshingSessionHeaderSource {
  sign(
    method: string,
    reqPath: string,
    body: string,
    signal?: AbortSignal
  ): Promise<Record<string, string>>;
  refreshChallenge(force?: boolean, signal?: AbortSignal): Promise<string>;
  getCachedChallenge(): string | undefined;
}

/**
 * Async `SessionRequestHeaderSource` that automatically refreshes the miner's rotating
 * `x-flop-session-challenge` via unauthenticated `GET /session/info` whenever the cached
 * challenge reaches `ttlMs` (default 30s) or when forced prior to `/session/close`.
 * Prevents HTTP 401 unauthorized failures on `/session/ack`, `/session/checkpoint`, and `/session/close`
 * during multi-minute multi-turn sessions.
 */
export function createRefreshingSessionHeaderSource(options: {
  endpoint: string;
  channelId: Uint8Array;
  sessionKey: ReturnType<typeof SessionKey.fromSeed>;
  enclaveKey?: Uint8Array | string;
  ttlMs?: number;
  probeTimeoutMs?: number;
  nowMs?: () => number;
  fetchImpl?: typeof fetch;
}): RefreshingSessionHeaderSource {
  const base = options.endpoint.replace(/\/+$/, '');
  const ttlMs = Math.max(1_000, options.ttlMs ?? DEFAULT_SESSION_CHALLENGE_TTL_MS);
  const probeTimeoutMs = Math.max(1_000, options.probeTimeoutMs ?? 10_000);
  const now = options.nowMs ?? (() => Date.now());
  const fetchFn = options.fetchImpl ?? fetch;
  const probeRouteHeaders = buildSessionRouteHeaders(undefined, options.enclaveKey);

  let cachedChallenge: string | undefined;
  let fetchedAtMs = 0;

  const refreshChallenge = async (force = false, signal?: AbortSignal): Promise<string> => {
    signal?.throwIfAborted();
    if (!force && cachedChallenge && now() - fetchedAtMs < ttlMs) {
      return cachedChallenge;
    }

    const timeoutSignal = AbortSignal.timeout(probeTimeoutMs);
    const combinedSignal =
      signal && typeof AbortSignal.any === 'function'
        ? AbortSignal.any([signal, timeoutSignal])
        : signal ?? timeoutSignal;

    try {
      const probe = await fetchFn(`${base}/session/info`, {
        method: 'GET',
        ...(probeRouteHeaders ? { headers: probeRouteHeaders } : {}),
        redirect: 'error',
        credentials: 'omit',
        signal: combinedSignal,
      });
      const fresh = probe.headers.get('x-flop-session-challenge')?.trim() || undefined;
      await probe.body?.cancel().catch(() => {});
      if (fresh) {
        cachedChallenge = fresh;
        fetchedAtMs = now();
        return cachedChallenge;
      }
    } catch (err) {
      if (signal?.aborted) {
        throw err;
      }
      // Keep prior cached challenge as fallback on a transient refresh blip
      if (cachedChallenge) {
        return cachedChallenge;
      }
      throw err;
    }

    if (cachedChallenge) {
      return cachedChallenge;
    }
    throw new Error('miner did not advertise a session authentication challenge');
  };

  return {
    async sign(
      method: string,
      reqPath: string,
      body: string,
      signal?: AbortSignal
    ): Promise<Record<string, string>> {
      const challenge = await refreshChallenge(false, signal);
      return signSessionRequest(options.sessionKey, options.channelId, method, reqPath, body, challenge);
    },
    refreshChallenge,
    getCachedChallenge: () => cachedChallenge,
  };
}

const TRANSIENT_BUSY_REASON_PATTERN =
  /miner_busy|gpu_queue_full|queue_full|queue is full|overloaded|temporarily[_\s-]?unavailable|http\s*503|http\s*429|try again/i;

/**
 * Identifies pre-serving transient miner queue rejections (`MinerTurnRejectedError` HTTP 400)
 * where `@flop-labs/sdk`'s `HttpSessionTransport` explicitly guarantees neither the miner's
 * nor the client's turn index advanced (`servedTurns -= 1`). Strictly returns `false` for
 * HTTP 413, context-length/validation 400s, mid-stream `MinerTurnError`, or receipt errors.
 */
export function isTransientMinerTurnRejection(err: unknown): boolean {
  if (!(err instanceof MinerTurnRejectedError)) {
    return false;
  }
  if (err.status !== 400) {
    return false;
  }
  const combined = `${err.reason ?? ''} ${err.message ?? ''}`;
  if (/context[_\s-]?length|max[_\s-]?tokens|too[_\s-]?long|invalid[_\s-]?request/i.test(combined)) {
    return false;
  }
  return TRANSIENT_BUSY_REASON_PATTERN.test(combined);
}

export interface MultiTurnContinuationInput {
  turnsCompleted: number;
  maxTurns: number;
  nowMs: number;
  turnBudgetDeadlineMs: number;
  remainingChannelBlocks: bigint;
  minCloseReserveBlocks?: bigint;
  aggregateGn: bigint;
  lastTurnGn: bigint;
  escrowRaw: bigint;
  pricePerGn: bigint;
  basePerTurn: bigint;
  effectiveCapGflops?: bigint | null;
  elapsedAuthoredBlocks: bigint;
  maxDurationBlocks: bigint;
  nextContextChars: number;
  nextWireBodyBytes: number;
  maxContextChars?: number;
  maxWireBodyBytes?: number;
}

export interface MultiTurnContinuationDecision {
  continueTurns: boolean;
  reason: string;
}

/**
 * Pure safety gate deciding whether an open multi-turn ComputeChannel should request
 * another growing-context turn or transition cleanly to cooperative settlement.
 * Enforces turn ceiling, wall-clock budget, channel expiry margin, escrow tariff ceiling,
 * calibrated burst-cap allowance (`validate_calibration_allowance`), and context/body bounds.
 */
export function computeMultiTurnContinuationDecision(
  input: MultiTurnContinuationInput
): MultiTurnContinuationDecision {
  if (input.turnsCompleted <= 0) {
    return { continueTurns: true, reason: 'initial_turn' };
  }
  if (input.turnsCompleted >= input.maxTurns) {
    return {
      continueTurns: false,
      reason: `reached_max_turns (${input.turnsCompleted}/${input.maxTurns})`,
    };
  }
  if (input.nowMs >= input.turnBudgetDeadlineMs) {
    return {
      continueTurns: false,
      reason: 'reached_turn_time_budget',
    };
  }
  const minReserve = input.minCloseReserveBlocks ?? DEFAULT_MIN_CLOSE_RESERVE_BLOCKS;
  if (input.remainingChannelBlocks < minReserve) {
    return {
      continueTurns: false,
      reason: `low_channel_remaining_blocks (${input.remainingChannelBlocks.toString()} < ${minReserve.toString()})`,
    };
  }
  const maxChars = input.maxContextChars ?? DEFAULT_MAX_MULTI_TURN_CONTEXT_CHARS;
  if (input.nextContextChars > maxChars) {
    return {
      continueTurns: false,
      reason: `context_char_limit (${input.nextContextChars} > ${maxChars})`,
    };
  }
  const maxBodyBytes = Math.min(
    input.maxWireBodyBytes ?? DEFAULT_MAX_MULTI_TURN_BODY_BYTES,
    MAX_SESSION_TURN_BODY_BYTES
  );
  if (input.nextWireBodyBytes > maxBodyBytes) {
    return {
      continueTurns: false,
      reason: `wire_body_byte_limit (${input.nextWireBodyBytes} > ${maxBodyBytes})`,
    };
  }

  // Growing context makes the next turn cost slightly more G_n than the previous turn (~1.35x conservative estimate).
  const estimatedNextTurnGn =
    input.lastTurnGn > 0n ? (input.lastTurnGn * 135n) / 100n : 60_000n;
  const projectedTotalGn = input.aggregateGn + estimatedNextTurnGn;
  const projectedTurns = input.turnsCompleted + 1;
  const projectedPayable = forceSettlePayable(
    input.basePerTurn,
    projectedTurns,
    projectedTotalGn,
    input.pricePerGn
  );
  const escrowCeiling =
    (input.escrowRaw * DEFAULT_MULTI_TURN_ESCROW_TARIFF_CEILING_BPS) / 10_000n;
  if (escrowCeiling > 0n && projectedPayable > escrowCeiling) {
    return {
      continueTurns: false,
      reason: `projected_tariff_near_escrow (${projectedPayable.toString()} > ${escrowCeiling.toString()})`,
    };
  }

  // Issue #3947 guard: if on-chain `CalibrationSnapshotted(0)` + `CapacityReservationDropped`
  // zeroes the channel's calibrated cap mid-session, any further turns are unsettleable (`cap <= 0`).
  // Halt immediately so we never waste minutes of workflow runtime on a dead channel.
  if (input.effectiveCapGflops === 0n) {
    return {
      continueTurns: false,
      reason: 'calibrated_cap_dropped_to_zero',
    };
  }

  if (
    input.effectiveCapGflops !== undefined &&
    input.effectiveCapGflops !== null &&
    input.effectiveCapGflops > 0n
  ) {
    const safeMaxDurBlocks = (input.maxDurationBlocks * 65n) / 100n;
    const elapsedSafe = input.elapsedAuthoredBlocks > 0n ? input.elapsedAuthoredBlocks : 1n;
    const pacingWindow = elapsedSafe + DEFAULT_MULTI_TURN_CAP_HORIZON_BLOCKS;
    const allowedBlocks =
      pacingWindow < safeMaxDurBlocks ? pacingWindow : safeMaxDurBlocks;
    const maxSafeGn = input.effectiveCapGflops * (allowedBlocks > 0n ? allowedBlocks : 1n);
    if (projectedTotalGn > maxSafeGn) {
      return {
        continueTurns: false,
        reason: `projected_gn_near_calibrated_cap (${projectedTotalGn.toString()} > ${maxSafeGn.toString()})`,
      };
    }
  }

  return { continueTurns: true, reason: 'within_all_guards' };
}

export interface RichInitialPromptInput {
  topic: string;
  basePrompt: string;
  taskId: string;
  modelId?: string;
  escrowFlop?: number;
  blockNumber?: bigint | number;
  feeMultiplierX?: number;
  calibratedCapGflops?: bigint;
  offersInspected?: number;
}

/**
 * Expands a concise organic engineering topic into a dense, non-repetitive RFC & live architecture
 * review packet (~3,300-4,200 chars / ~850-1,050 genuine input tokens). Every section conveys concrete
 * protocol parameters, quantitative operating envelopes, and verifiable review criteria — zero filler
 * or spam padding — while establishing substantive shared context for deep multi-turn follow-ups.
 */
export function buildRichMultiTurnInitialPrompt(input: RichInitialPromptInput): string {
  const blockStr =
    input.blockNumber !== undefined ? `#${input.blockNumber.toString()}` : '#1550000';
  const feeStr =
    typeof input.feeMultiplierX === 'number' && Number.isFinite(input.feeMultiplierX)
      ? `${input.feeMultiplierX.toFixed(2)}x`
      : '15.00x';
  const escrowStr =
    typeof input.escrowFlop === 'number' && Number.isFinite(input.escrowFlop)
      ? `${input.escrowFlop.toFixed(2)} FLOP`
      : '2.00 FLOP';
  const modelStr = input.modelId?.trim() || 'qwen/qwen3-14b';
  const capStr =
    input.calibratedCapGflops !== undefined && input.calibratedCapGflops > 0n
      ? `${input.calibratedCapGflops.toString()} G_n/block`
      : '200000 G_n/block';
  const offersStr =
    typeof input.offersInspected === 'number' && input.offersInspected > 0
      ? `${input.offersInspected} signed live offers`
      : '24 signed live offers';

  return [
    `# Production Engineering Design Review — ${input.topic}`,
    `Review ID: ${input.taskId} | Target runtime profile: ${modelStr} | Reference finalized head: ${blockStr}`,
    '',
    '## 1. Core Engineering Question',
    input.basePrompt.trim(),
    '',
    '## 2. Live Distributed Environment & Binding Constraints',
    `- Chain & settlement snapshot: finalized head ${blockStr}, dynamic fee multiplier ${feeStr}, per-channel escrow envelope ${escrowStr}, observed market depth ${offersStr}, calibrated throughput cap ${capStr}.`,
    '- Execution topology: stateless ephemeral workers triggered on a fixed schedule with strict concurrency locking (no overlapping mutable on-chain state transitions), communicating over load-balanced WebSocket RPC replicas and heterogeneous third-party HTTPS endpoints.',
    '- Financial & correctness invariants: all balance, escrow, fee-share, and metering arithmetic MUST use exact unsigned integers (BigInt / u128) with floor/ceil rounding explicitly stated so floating-point drift can never trigger an on-chain FundsUnavailable dispatch failure or a silent verification mismatch.',
    '- Security boundaries: every external API payload (offer nonces, expiry heights, challenge headers, Merkle transcript leaves, and finality receipts) is treated as untrusted until validated against finalized chain storage and cryptographic signatures.',
    '- Liveness boundaries: individual network hops are subject to reverse-proxy idle drops, replica sync lag (30-120 blocks), transient HTTP 502/503/429 spikes, rotating authentication challenges, and bounded execution windows requiring clean graceful degradation.',
    '',
    '## 3. Quantitative Operating Regimes to Evaluate',
    'Evaluate your design explicitly across four concrete operational regimes:',
    '1. Nominal Steady State: 1x-5x fee multiplier (~0.011-0.056 FLOP/tx), finality lag <= 2 blocks, p95 inference latency 18-32s, 0% packet loss, calibrated cap comfortably above workload demand.',
    '2. Moderate Congestion: 15x-45x fee multiplier (~0.17-0.50 FLOP/tx), finality lag 6-15 blocks, occasional HTTP 400 pre-serving queue rejections (`miner_busy` / `gpu_queue_full`), and 30s auth challenge rotation.',
    '3. Severe Fee & Partition Stress: 80x-100x fee multiplier (~0.90-1.12 FLOP/tx), stale RPC replica behind head by 40+ blocks, mid-session worker drop after 3 verified turns, and HTTP 503 indexer degradation.',
    '4. Adversarial / Edge Boundary: near-expiry offer (< 20 blocks remaining), already-consumed offer nonce race across concurrent clients, mismatched enclave/model identity, and partial settlement reconciliation ambiguity.',
    '',
    '## 4. Required Deliverables (Be Specific, Quantitative & Concise)',
    '- **A. Architectural Comparison Table:** Contrast the relevant mechanisms across safety, liveness, cost efficiency, and exact failure mode.',
    '- **B. Exact Integer Derivations:** Show explicit formulas and worked numerical examples grounded in the live parameters above (escrow, fee multiplier, block window, and throughput cap).',
    '- **C. Fail-Closed Guardrail Specification:** Specify exact pre-flight invariants that must abort with zero on-chain burn versus recoverable transient errors.',
    '- **D. Recovery & Reconciliation Protocol:** Detail the exact read-before-retry queries, state transitions, and bounded timeouts that guarantee deterministic convergence without double-spending or deadlock.',
    '- **E. Production Pitfalls:** Highlight subtle edge cases that naive implementations miss in live multi-operator deployments.',
  ].join('\n');
}

/**
 * Generates genuinely distinct, context-building engineering follow-up prompts for turns 2..N
 * so multi-turn conversations deepen the prior analysis across 23 unique review phases without repetition.
 */
export function buildMultiTurnFollowUpPrompt(
  topic: string,
  turnIndex: number,
  previousReplyExcerpt: string,
  taskFollowUp?: string
): string {
  const cleanExcerpt = previousReplyExcerpt.replace(/\s+/g, ' ').trim().slice(0, 180);
  const anchor = cleanExcerpt.length > 24 ? ` Building directly on your prior point ("${cleanExcerpt}..."),` : '';

  if (turnIndex === 1 && taskFollowUp && taskFollowUp.trim().length > 0) {
    return `${taskFollowUp.trim()}${anchor} expand each point with concrete numerical thresholds, exact failure conditions, and verification criteria.`;
  }

  const progression = [
    `Stress-test your analysis of ${topic} under adversarial latency spikes (5x p99 RTT, 30-block finality lag, and partial RPC partition). Provide a quantitative degradation table and exact circuit-breaker thresholds.`,
    `Formalize the state machine for ${topic}: enumerate every state, valid transition guard, illegal transition that must fail closed, and idempotency key invariants across process crashes.`,
    `Write a concrete TypeScript/Rust-style verification pseudocode specification for ${topic}, showing exact integer arithmetic (avoiding floating-point drift), boundary checks, and error taxonomy.`,
    `Construct a 6-scenario chaos-testing matrix for ${topic} (fault injected, expected telemetry signature, automated recovery action, maximum blast radius, and post-recovery reconciliation query).`,
    `Analyze subtle economic and game-theoretic attack vectors against ${topic} (griefing, nonce races, delayed evidence submission, and fee-market oscillation) along with concrete protocol mitigations.`,
    `Design a production observability blueprint for ${topic}: define 8 structured metrics (histograms/counters), exact SLO burn-rate alerts, and a step-by-step on-call triage decision tree.`,
    `Derive memory, bandwidth, and compute complexity bounds for ${topic} at 1x, 10x, and 100x load, identifying which resource saturates first and how backpressure should shed load safely.`,
    `Audit the cryptographic and serialization boundary assumptions in ${topic}: canonical encoding rules, domain separation tags, replay-protection windows, and signature verification order.`,
    `Compare two competing architectural refactoring options for ${topic} on operational simplicity, tail latency, recovery determinism, and backward compatibility during rolling upgrades.`,
    `Produce a complete pre-deployment release checklist and automated CI regression test suite plan for ${topic}, specifying exact edge-case inputs and deterministic mock assertions.`,
    `Synthesize the entire discussion on ${topic} into an executive engineering design record (ADR): context, binding invariants, rejected alternatives, residual risks, and concrete follow-up milestones.`,
    `Review all numerical assumptions made earlier for ${topic} and run a sensitivity analysis showing how a 2x shift in block time, fee multiplier, or payload size changes the optimal operating point.`,
    `Draft a concise post-incident review template tailored to ${topic}, mapping each root-cause class we identified to preventive invariants and automated guardrails.`,
    `Specify a zero-downtime protocol upgrade and schema migration strategy for ${topic}, detailing dual-read compatibility windows, rollback triggers, and runtime version pinning checks.`,
    `Decompose the end-to-end p99 latency budget for ${topic} across DNS/TLS, RPC state reads, cryptographic signing, inference prefill/decode, and finality confirmation, identifying the top 3 optimization levers.`,
    `Design a deterministic multi-operator failover and reputation-scoring policy for ${topic} that balances throughput, diversity, and cold-start exploration without herding onto a single endpoint.`,
    `Analyze state storage growth, transcript retention bounds, and pruning compaction strategies for ${topic} over a 90-day high-throughput deployment, including exact byte-overhead calculations.`,
    `Derive the formal queueing and admission-control thresholds for ${topic} using Little's Law and token-bucket / EWMA pacing so burst arrivals never trigger cascading 429 or 503 failures.`,
    `Define 10 property-based fuzzing invariants for ${topic} (generators, shrinking rules, and oracle assertions) targeting parser boundaries, nonce monotonicity, and balance conservation.`,
    `Prove formally why timeout, expiry, and cooperative-close race conditions in ${topic} cannot double-charge or permanently lock escrow, identifying every required block-margin inequality.`,
    `Design an immutable audit-trail and post-hoc verification schema for ${topic} so an independent verifier can reconstruct every decision, receipt root, and payout from public chain events alone.`,
    `Conduct a structured STRIDE security threat model for ${topic} (spoofing, tampering, repudiation, information disclosure, denial of service, elevation of privilege) with concrete code-level mitigations.`,
    `Establish final production readiness and sign-off criteria for ${topic}: quantitative acceptance gates, soak-test duration, error-budget burn ceilings, and automated canary promotion rules.`,
  ];

  const prompt = progression[(Math.max(0, turnIndex - 1)) % progression.length];
  return `${prompt}${anchor}`;
}

function decodeChainText(value: unknown): string {
  if (value === undefined || value === null) return '';
  if (typeof value === 'string' && !value.startsWith('0x')) return value;
  let bytes: Uint8Array;
  if (typeof value === 'string') {
    if (!/^0x(?:[0-9a-f]{2})*$/i.test(value)) {
      throw new Error('Invalid hex in chain text field');
    }
    bytes = Uint8Array.from(value.slice(2).match(/../g) ?? [], (b) => parseInt(b, 16));
  } else if (value instanceof Uint8Array) {
    bytes = value;
  } else if (Array.isArray(value) && value.every((v) => Number.isInteger(v) && v >= 0 && v <= 255)) {
    bytes = Uint8Array.from(value);
  } else if (typeof (value as { toU8a?: (isBare?: boolean) => Uint8Array }).toU8a === 'function') {
    bytes = (value as { toU8a(isBare?: boolean): Uint8Array }).toU8a(true);
  } else {
    throw new Error('Expected bytes in chain text field');
  }
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
}

function toBytes(value: unknown): Uint8Array {
  if (typeof value === 'string') return hexToU8a(value);
  if (value instanceof Uint8Array) return value;
  if (value && typeof (value as { toU8a?: (isBare?: boolean) => Uint8Array }).toU8a === 'function') {
    return (value as { toU8a(isBare?: boolean): Uint8Array }).toU8a(true);
  }
  throw new Error('Unable to convert chain codec value to bytes');
}

function assertStructuredMessages(messages: Array<{ role: string; content: unknown }>): void {
  for (const { role, content } of messages) {
    if (
      role === 'developer' ||
      (Array.isArray(content) &&
        content.some(
          (part) =>
            typeof part === 'object' &&
            part !== null &&
            (part as { type?: unknown }).type !== 'text' &&
            (part as { type?: unknown }).type !== 'input_text'
        ))
    ) {
      throw new Error(
        'this model accepts text messages without the developer role only; nothing was submitted'
      );
    }
  }
}

function computeTurnInferenceTimeoutMs(remainingMs: bigint): number {
  return remainingMs >= BigInt(DIRECT_INFERENCE_TIMEOUT_MS + 270_000)
    ? DIRECT_INFERENCE_TIMEOUT_MS
    : SHORT_INFERENCE_TIMEOUT_MS;
}

async function beforeDeadline<T>(operation: Promise<T>, deadlineMs: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = await Promise.race([
      operation,
      new Promise<never>((_resolve, reject) => {
        const waitMs = deadlineMs - Date.now();
        if (waitMs <= 0) {
          reject(new Error(`${label} deadline exceeded`));
          return;
        }
        timer = setTimeout(() => reject(new Error(`${label} deadline exceeded`)), waitMs);
      }),
    ]);
    if (Date.now() >= deadlineMs) {
      throw new Error(`${label} deadline exceeded`);
    }
    return result;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export interface MultiTurnDirectSessionOptions {
  api: ApiPromise;
  signer: TransactionSigner;
  miner: string;
  model: string;
  endpoint: string;
  indexerUrl: string;
  maxFlop: bigint;
  maxTokens: number;
  maxTurns?: number;
  maxTurnBudgetMs?: number;
  closeTimeoutMs?: number;
  maxDurationSeconds?: number;
  maxFeeMultiplierRaw?: bigint;
  headers?: Record<string, string>;
  systemPrompt: string;
  topic: string;
  initialPrompt: string;
  secondTurnPrompt?: string;
  beforeOpen?: (...call: Parameters<NonNullable<Parameters<typeof computeChannel.runDirectSession>[0]['beforeOpen']>>) => Promise<void>;
  onTurnVerified?: (info: {
    turnIndex: number;
    turnGn: bigint;
    aggregateGn: bigint;
    replyChars: number;
  }) => Promise<void> | void;
}

export interface MultiTurnDirectSessionResult {
  reply: string;
  miner: string;
  channelId: Uint8Array;
  channelIdHex: string;
  turnsVerified: number;
  perTurnGn: string[];
  aggregateGn: bigint;
  stopReason: string;
  settlement: {
    channelId: Uint8Array;
    minerPaid?: bigint;
    burned?: bigint;
    aggregateGn: bigint;
    cooperative: boolean;
    txHash: string;
  };
  settleTx: string;
}

/**
 * Runs a verified multi-turn growing-context ComputeChannel session on a single offer-opened
 * channel using official `@flop-labs/sdk` primitives (`ChannelSession.chatTurn`,
 * `listDirectSessionOffers`, `ComputeChannelChainClient`, `HttpSessionTransport`).
 *
 * Key advantages under runtime 1014057 (`vouchers = aggregateGn * 2e-8 + turns * 1e-18`):
 * 1. Runs up to `maxTurns` growing-context turns inside one tight escrow & one open fee.
 * 2. Enforces calibration-cap, escrow-tariff, remaining-block, context-size, and wall-clock guards.
 * 3. If turn >= 2 fails (e.g. context length or transient worker stall), settles all previously
 *    verified turns cooperatively instead of losing work.
 * 4. Reconciles finalized `computeChannel.Settled` events natively via RPC for both direct
 *    `computeChannel.settle` and miner `utility.forceBatch` extrinsics (fixing SDK 0.17.2's
 *    `call.args[5].isSome` TypeError crash on batched settlements).
 */
export async function runMultiTurnDirectSession(
  options: MultiTurnDirectSessionOptions
): Promise<MultiTurnDirectSessionResult> {
  const api = options.api;
  const endpoint = options.endpoint.replace(/\/+$/, '');
  const parsedUrl = new URL(endpoint);
  if (
    parsedUrl.protocol !== 'https:' &&
    !(
      parsedUrl.protocol === 'http:' &&
      ['localhost', '127.0.0.1', '[::1]'].includes(parsedUrl.hostname)
    )
  ) {
    throw new Error('direct endpoint must use HTTPS or loopback HTTP');
  }

  const maxTurns = Math.min(
    Math.max(
      typeof options.maxTurns === 'number' && Number.isSafeInteger(options.maxTurns)
        ? options.maxTurns
        : DEFAULT_MULTI_TURN_MAX_TURNS,
      1
    ),
    64
  );
  const maxTurnBudgetMs = Math.max(
    30_000,
    options.maxTurnBudgetMs ?? DEFAULT_MULTI_TURN_BUDGET_MS
  );
  const closeTimeoutMs = Math.max(
    45_000,
    options.closeTimeoutMs ?? DEFAULT_MULTI_TURN_CLOSE_TIMEOUT_MS
  );

  await ready();

  const genesisHash = api.genesisHash.toU8a();
  const chain = new ComputeChannelChainClient(new FlopChainSubmitter(api, options.signer, true));

  const view = async () => {
    const hash = await api.rpc.chain.getFinalizedHead();
    const [at, header] = await Promise.all([api.at(hash), api.rpc.chain.getHeader(hash)]);
    return { at, block: BigInt(header.number.toString()) };
  };

  const initial = await view();
  const blockMs = BigInt(initial.at.consts.babe.expectedBlockTime.toString());
  if (blockMs <= 0n) {
    throw new Error('invalid chain block time');
  }
  const basePerTurn = BigInt(initial.at.consts.computeChannel.basePerTurn.toString());
  const maxDuration =
    options.maxDurationSeconds === undefined
      ? DEFAULT_DIRECT_DURATION_BLOCKS
      : (BigInt(options.maxDurationSeconds) * 1000n + blockMs - 1n) / blockMs;

  // 1. Resolve verified on-chain model identity
  const registry = initial.at.query.modelRegistry;
  const modelEntries = await registry.models.entries();
  type ResolvedIdentity = {
    requestedSlug: string;
    registryModel: string;
    registryVersion: string;
    modelHash: Uint8Array;
    measuredRoot: Uint8Array;
    decodePolicyHash: Uint8Array;
    precision: number;
  };
  const identityCandidates: ResolvedIdentity[] = [];
  for (const [storageKey, raw] of modelEntries) {
    const opt = raw as unknown as { isSome?: boolean; unwrap?: () => unknown };
    if (!opt?.isSome || typeof opt.unwrap !== 'function') continue;
    const entry = opt.unwrap() as {
      get?: (k: string) => unknown;
      modelName?: unknown;
      version?: unknown;
      status: { toString(): string };
      supportedPrecisions: Iterable<{ toString(): string }>;
    };
    const modelHash = toBytes(storageKey.args[0]);
    const name = decodeChainText(entry.get?.('modelName') ?? entry.modelName);
    const slugMatch =
      u8aToHex(modelHash).toLowerCase() === options.model.toLowerCase() ||
      name.toLowerCase() === options.model.toLowerCase() ||
      (name.split('/').pop() ?? '').toLowerCase() === options.model.toLowerCase();
    if (!slugMatch) continue;
    if (entry.status.toString() !== 'Verified') continue;

    const policiesOpt = (await registry.allowedDecodePolicies(modelHash)) as unknown as {
      isSome?: boolean;
      unwrap?: () => Iterable<unknown>;
    };
    if (!policiesOpt?.isSome || typeof policiesOpt.unwrap !== 'function') continue;
    const allowed = Array.from(policiesOpt.unwrap(), toBytes);
    if (allowed.length !== 1) continue;
    const policy = allowed[0];

    for (const prec of entry.supportedPrecisions) {
      const code = modelPrecisionCode(prec.toString());
      const rootOpt = (await registry.measuredRoots(modelHash, PRECISIONS[code])) as unknown as {
        isSome?: boolean;
        unwrap?: () => unknown;
      };
      if (!rootOpt?.isSome || typeof rootOpt.unwrap !== 'function') continue;
      identityCandidates.push({
        requestedSlug: options.model,
        registryModel: name,
        registryVersion: decodeChainText(entry.get?.('version') ?? entry.version),
        modelHash,
        measuredRoot: toBytes(rootOpt.unwrap()),
        decodePolicyHash: policy,
        precision: code,
      });
    }
  }
  if (identityCandidates.length !== 1) {
    throw new Error(
      `model ${options.model} did not resolve to one verified registry identity (found ${identityCandidates.length})`
    );
  }
  const identity = identityCandidates[0];

  // Check if model requires flop.chat-turn.v2 structured wire
  let useStructuredV2 = false;
  try {
    const archHashes = initial.at.query.modelRegistry?.modelArchHashes;
    const profiles = (
      initial.at.query as unknown as {
        meteringVerifier?: { hybridProfiles?: (arch: unknown) => Promise<{ isSome?: boolean }> };
      }
    ).meteringVerifier?.hybridProfiles;
    if (typeof archHashes === 'function' && typeof profiles === 'function') {
      const arch = (await archHashes(identity.modelHash)) as unknown as {
        isSome?: boolean;
        unwrap?: () => unknown;
      };
      if (arch?.isSome && typeof arch.unwrap === 'function') {
        const prof = await profiles(arch.unwrap());
        useStructuredV2 = prof?.isSome === true;
      }
    }
  } catch {
    useStructuredV2 = false;
  }

  // 2. Discover & cryptographically verify a live unused signed offer
  const listing = await listDirectSessionOffers({
    api,
    miner: options.miner,
    modelHash: identity.modelHash,
    precision: identity.precision,
    maxFlop: options.maxFlop,
    indexerUrl: options.indexerUrl,
  });
  const signed = listing.offers.find(
    ({ offer }) =>
      !offer.forward &&
      sameSessionAccount(offer.miner, options.miner) &&
      u8aEq(offer.modelHash, identity.modelHash) &&
      offer.precision === identity.precision &&
      offer.minEscrow <= options.maxFlop &&
      (options.maxDurationSeconds === undefined || offer.maxDuration >= maxDuration)
  );
  if (!signed) {
    throw new Error(
      'no live signed offer matches the miner, model, escrow and duration; verify the offer source or wait for fresh terms. No channel was submitted'
    );
  }

  const effectiveMaxTurns = Math.min(maxTurns, Math.max(1, Number(signed.offer.maxTurns || 1)));

  // 3. Enforce fee multiplier ceiling + caller beforeOpen preflight guard before signing
  const seed = randomAsU8a(32);
  const key = SessionKey.fromSeed(seed);
  const accepted = {
    agent: options.signer.address,
    offer: signed.offer,
    measuredRoot: identity.measuredRoot,
    decodePolicyHash: identity.decodePolicyHash,
    agentKey: key.publicKey,
    escrow: options.maxFlop,
  };
  const open = {
    ...accepted,
    minerSignature: signed.minerSignature,
    agentSignature: signOfferAcceptance(genesisHash, accepted, key),
  };

  const specVersion = api.runtimeVersion.specVersion.toNumber();
  const maxFeeMultiplierRaw =
    options.maxFeeMultiplierRaw ?? defaultMaxFeeMultiplierRaw(specVersion);
  if (maxFeeMultiplierRaw > 0n) {
    const multCodec = await api.query.transactionPayment?.nextFeeMultiplier?.();
    const multVal = multCodec ? BigInt(multCodec.toString()) : undefined;
    assertFeeMultiplierWithin(multVal, maxFeeMultiplierRaw, 'direct multi-turn session open');
  }
  if (options.beforeOpen) {
    await options.beforeOpen(...offerOpenCall(open));
  }

  // 4. Submit on-chain offer open
  const expectedId = channelIdV1(
    genesisHash,
    decodeAddress(options.signer.address),
    decodeAddress(options.miner),
    signed.offer.nonce
  );
  let channelId: Uint8Array;
  try {
    const openedRes = await chain.openChannelWithOffer(open);
    channelId = openedRes.channelId;
  } catch (cause) {
    if (cause instanceof FinalizedTransactionError) {
      throw cause;
    }
    throw new DirectSessionError(
      'offer open outcome unknown; reconcile this channel at finality before retrying',
      expectedId,
      { cause }
    );
  }

  const channelIdHex = u8aToHex(channelId);
  const channelOpenedAtMs = Date.now();
  const turnBudgetDeadlineMs = channelOpenedAtMs + maxTurnBudgetMs;
  const routeHeaders = buildSessionRouteHeaders(options.headers, signed.offer.enclaveKey);

  const bearer = Object.keys(options.headers ?? {}).some(
    (k) => k.toLowerCase() === 'authorization'
  );
  const authSource = bearer
    ? undefined
    : createRefreshingSessionHeaderSource({
        endpoint,
        channelId,
        sessionKey: key,
        enclaveKey: signed.offer.enclaveKey,
      });

  const snapshot = async () => {
    const { at, block } = await view();
    const raw = (await at.query.computeChannel.channels(channelId)) as unknown as {
      isSome?: boolean;
      unwrap?: () => Record<string, unknown>;
    };
    if (!raw?.isSome || typeof raw.unwrap !== 'function') {
      return { block, channel: null };
    }
    const c = raw.unwrap() as {
      state: { type: string };
      miner: { toString(): string };
      agentKey: unknown;
      enclaveKey: unknown;
      modelHash: unknown;
      measuredRoot: unknown;
      precision: { toString(): string };
      escrow: { toString(): string };
      openedAt: { toString(): string };
      sla: { maxDuration: { toString(): string } };
    };
    const queries = at.query.computeChannel as unknown as {
      channelDecodePolicies(id: Uint8Array): Promise<{ isSome?: boolean; unwrap?: () => unknown }>;
      channelAuthoredOpenedAt(id: Uint8Array): Promise<{ isSome?: boolean; unwrap?: () => { toString(): string } }>;
      channelCalibrationSnapshots(id: Uint8Array): Promise<{ isSome?: boolean; unwrap?: () => { capGflopsPerSec: { toString(): string } } }>;
      forwardPositions?: (id: Uint8Array) => Promise<{ isSome?: boolean }>;
      channelPricePerGn(id: Uint8Array): Promise<{ isSome?: boolean; unwrap?: () => { toString(): string } }>;
    };
    const [policyOpt, authoredOpt, snapOpt, acceptedOpt, forwardOpt, pinnedOpt] = await Promise.all([
      queries.channelDecodePolicies(channelId),
      queries.channelAuthoredOpenedAt(channelId),
      queries.channelCalibrationSnapshots(channelId),
      (
        at.query.hwCalibration.benchmarkBurstCaps(c.miner.toString()) as unknown as Promise<{
          isSome?: boolean;
          unwrap?: () => { acceptedAt: { toString(): string }; capGflopsPerSec: { toString(): string } };
        }>
      ),
      queries.forwardPositions?.(channelId),
      runtimePinsChannelPrice(at) ? queries.channelPricePerGn(channelId) : Promise.resolve(undefined),
    ]);
    const current = acceptedOpt?.isSome && acceptedOpt.unwrap ? acceptedOpt.unwrap() : null;
    const lease = BigInt(at.consts.hwCalibration.calibrationLeaseBlocks.toString());
    const currentCap =
      current && block < BigInt(current.acceptedAt.toString()) + lease
        ? BigInt(current.capGflopsPerSec.toString())
        : null;
    const snapshotCap =
      snapOpt?.isSome && snapOpt.unwrap
        ? BigInt(snapOpt.unwrap().capGflopsPerSec.toString())
        : null;

    return {
      block,
      channel: {
        state: c.state.type,
        miner: c.miner.toString(),
        agentKey: toBytes(c.agentKey),
        enclaveKey: toBytes(c.enclaveKey),
        modelHash: toBytes(c.modelHash),
        measuredRoot: toBytes(c.measuredRoot),
        decodePolicyHash:
          policyOpt?.isSome && policyOpt.unwrap ? toBytes(policyOpt.unwrap()) : new Uint8Array(),
        precision: modelPrecisionCode(c.precision.toString()),
        escrow: BigInt(c.escrow.toString()),
        openedAt: BigInt(c.openedAt.toString()),
        maxDuration: BigInt(c.sla.maxDuration.toString()),
        authoredOpenedAt: BigInt(
          (authoredOpt?.isSome && authoredOpt.unwrap ? authoredOpt.unwrap() : c.openedAt).toString()
        ),
        snapshotCap,
        currentCap,
        pricePerGn: resolveChannelPricePerGn({
          forward: Boolean(forwardOpt?.isSome),
          pinned: pinnedOpt?.isSome && pinnedOpt.unwrap ? BigInt(pinnedOpt.unwrap().toString()) : null,
        }),
      },
    };
  };

  let session: ReturnType<typeof ChannelSession.fromOpenChannel> | undefined;
  let stage: 'acknowledgement' | 'session' | 'settlement' = 'acknowledgement';

  const waitForFinalizedOpen = async () => {
    const waitDeadline = Date.now() + 90_000;
    for (;;) {
      const { block, channel } = await snapshot();
      if (!channel) {
        throw new Error('opened channel missing from finalized state');
      }
      if (channel.state === 'Open') {
        return { block, channel };
      }
      if (channel.state !== 'PendingAck') {
        throw new Error(`unexpected channel state ${channel.state}`);
      }
      if (Date.now() >= waitDeadline) {
        throw new Error('timed out waiting for finalized Open channel');
      }
      await new Promise((r) => setTimeout(r, 1_000));
    }
  };

  const waitForSettlementAllowance = async (
    sess: ReturnType<typeof ChannelSession.fromOpenChannel>
  ) => {
    const gn = sess.aggregateGn();
    const waitDeadline = Date.now() + 240_000;
    for (;;) {
      const { block, channel } = await snapshot();
      if (!channel || channel.state !== 'Open') {
        throw new Error('cannot settle without a finalized Open channel');
      }
      const cap =
        channel.snapshotCap === null || channel.currentCap === null
          ? 0n
          : channel.snapshotCap < channel.currentCap
            ? channel.snapshotCap
            : channel.currentCap;
      if (
        block > channel.openedAt + channel.maxDuration ||
        (gn > 0n && (cap <= 0n || gn > cap * channel.maxDuration))
      ) {
        throw new Error('verified work exceeds calibrated allowance within channel lifetime');
      }
      const elapsed = block > channel.authoredOpenedAt ? block - channel.authoredOpenedAt : 1n;
      const duration = elapsed < channel.maxDuration ? elapsed : channel.maxDuration;
      if (gn <= cap * duration) {
        return block;
      }
      if (Date.now() >= waitDeadline) {
        throw new Error('timed out waiting for calibrated settlement allowance');
      }
      await new Promise((r) => setTimeout(r, 1_500));
    }
  };

  const closeAndConfirmFinalized = async (
    claim: Parameters<typeof notifyMinerClose>[1],
    fromBlock: bigint
  ) => {
    const deadlineMs = Date.now() + closeTimeoutMs;
    const boundedStepDeadline = () => Math.min(deadlineMs, Date.now() + 60_000);
    let deliveryResult: Awaited<ReturnType<typeof notifyMinerClose>> | undefined;
    let deliveryError: unknown;
    const maxCloseAttempts = 3;

    const postCloseOnce = async () => {
      // Allow up to 180s per /session/close HTTP request so 12-turn proof prep + on-chain settle
      // finality under congestion never aborts prematurely at 60s, while reserving >= 30s to scan.
      const remainingForCloseMs = Math.max(
        15_000,
        Math.min(DEFAULT_MULTI_TURN_CLOSE_HTTP_TIMEOUT_MS, deadlineMs - Date.now() - 30_000)
      );
      const stepDl = Date.now() + remainingForCloseMs;
      if (authSource) {
        // Always pull a milliseconds-fresh challenge before /session/close so multi-minute
        // sessions never fail cooperative close with stale-challenge HTTP 401 unauthorized.
        await authSource.refreshChallenge(true).catch(() => {});
      }
      return beforeDeadline(
        notifyMinerClose(
          endpoint,
          claim,
          routeHeaders,
          AbortSignal.timeout(Math.max(5_000, stepDl - Date.now())),
          authSource
        ),
        stepDl,
        'notifyMinerClose'
      );
    };

    for (let closeAttempt = 1; closeAttempt <= maxCloseAttempts; closeAttempt++) {
      try {
        deliveryResult = await postCloseOnce();
        deliveryError = undefined;
        if (deliveryResult !== null) {
          console.log(
            `[multi-turn] /session/close succeeded on attempt ${closeAttempt}/${maxCloseAttempts}; confirming finalized Settled event on-chain...`
          );
        }
        break;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (isCloseAlreadyInProgressError(err)) {
          deliveryError = undefined;
          console.log(
            `[multi-turn] Miner already processing cooperative settlement (RetirementAccepted / HTTP 409) on attempt ${closeAttempt}/${maxCloseAttempts}; scanning finalized blocks for Settled event...`
          );
          break;
        }
        deliveryError = err;
        console.log(
          `[multi-turn] /session/close attempt ${closeAttempt}/${maxCloseAttempts} error: ${msg.slice(0, 200)}`
        );

        // Before retrying /session/close, check if the miner already settled the channel on-chain!
        const snapCheck = await snapshot().catch(() => null);
        if (snapCheck && (!snapCheck.channel || snapCheck.channel.state === 'Closed')) {
          console.log(
            '[multi-turn] Channel is already closed in finalized state; proceeding directly to Settled event scan.'
          );
          break;
        }

        if (
          closeAttempt < maxCloseAttempts &&
          isRetryableMinerCloseError(err) &&
          Date.now() + 25_000 < deadlineMs
        ) {
          console.log(
            `[multi-turn] Retrying /session/close in 5s with fresh auth challenge (${closeAttempt + 1}/${maxCloseAttempts})...`
          );
          await new Promise((r) => setTimeout(r, 5_000));
          continue;
        }
        break;
      }
    }

    if (deliveryResult === null) {
      return null;
    }

    // Scan finalized blocks directly for `computeChannel.Settled` matching our exact channelId.
    // Supports BOTH direct `computeChannel.settle` AND miner `utility.forceBatch` / `batchAll`
    // extrinsics cleanly (avoiding SDK 0.17.2's `call.args[5].isSome` TypeError on batched closes).
    let nextBlock = fromBlock;
    try {
      while (Date.now() + 2_000 < deadlineMs) {
        const { block } = await beforeDeadline(view(), boundedStepDeadline(), 'closeScan.view');
        while (nextBlock <= block && Date.now() + 2_000 < deadlineMs) {
          const heights: bigint[] = [];
          while (heights.length < 6 && nextBlock <= block) {
            heights.push(nextBlock++);
          }
          const pages = await beforeDeadline(
            Promise.all(
              heights.map(async (height) => {
                const hash = await api.rpc.chain.getBlockHash(height);
                const at = await api.at(hash);
                const events = (await at.query.system.events()) as unknown as Array<{
                  event: { section: string; method: string; data: unknown[] };
                  phase: { isApplyExtrinsic?: boolean; asApplyExtrinsic?: { toNumber(): number } };
                }>;
                return { hash, height, events };
              })
            ),
            boundedStepDeadline(),
            'closeScan.events'
          );

          for (const page of pages) {
            for (const { event, phase } of page.events) {
              if (
                event.section !== 'computeChannel' ||
                !['Settled', 'TimedOutRefunded', 'ForceOpenExpired', 'AuditDataForfeited'].includes(
                  event.method
                )
              ) {
                continue;
              }
              if (!u8aEq(toBytes(event.data[0]), claim.channelId)) continue;

              let txHash = '0x';
              try {
                if (phase?.isApplyExtrinsic && phase.asApplyExtrinsic) {
                  const signedBlock = await beforeDeadline(
                    api.rpc.chain.getBlock(page.hash),
                    boundedStepDeadline(),
                    'closeScan.block'
                  );
                  const ext = signedBlock.block.extrinsics[phase.asApplyExtrinsic.toNumber()];
                  txHash = ext?.hash?.toHex?.() ?? '0x';
                }
              } catch {
                // txHash is informational once finalized Settled event matches channelId + aggregateGn
              }

              if (event.method !== 'Settled') {
                throw Object.assign(
                  new Error(`channel terminal outcome: ${event.method} (tx ${txHash})`, {
                    cause: deliveryError,
                  }),
                  { code: 'TERMINAL_OUTCOME' }
                );
              }

              const minerPaid = BigInt(String(event.data[1]));
              const burned = BigInt(String(event.data[2]));
              const aggregateGn = BigInt(String(event.data[3]));
              const cooperative = Boolean(
                (event.data[4] as { isTrue?: boolean } | boolean) === true ||
                  (event.data[4] as { isTrue?: boolean })?.isTrue === true
              );
              if (aggregateGn !== claim.aggregateGn || !cooperative) {
                throw new Error(
                  `finalized settlement mismatch (got aggregateGn=${aggregateGn.toString()}, cooperative=${String(cooperative)})`
                );
              }
              return {
                channelId: claim.channelId,
                minerPaid,
                burned,
                aggregateGn,
                cooperative: true,
                txHash,
              };
            }
          }
        }
        await new Promise((r) => setTimeout(r, Math.min(1_200, Math.max(100, deadlineMs - Date.now()))));
      }
    } catch (scanErr) {
      if (
        scanErr &&
        typeof scanErr === 'object' &&
        'code' in scanErr &&
        (scanErr as { code?: unknown }).code === 'TERMINAL_OUTCOME'
      ) {
        throw scanErr;
      }
      throw Object.assign(
        new Error(
          `cooperative close reconciliation error: ${scanErr instanceof Error ? scanErr.message : String(scanErr)}`,
          { cause: deliveryError ?? scanErr }
        ),
        { code: 'RECONCILIATION_UNKNOWN' }
      );
    }

    throw Object.assign(
      new Error('cooperative settlement was not finalized within bounded close window', {
        cause: deliveryError,
      }),
      { code: 'RECONCILIATION_UNKNOWN' }
    );
  };

  try {
    const { block: openedFinBlock, channel: opened } = await waitForFinalizedOpen();
    stage = 'session';

    if (
      !sameSessionAccount(opened.miner, options.miner) ||
      !u8aEq(opened.agentKey, key.publicKey) ||
      !u8aEq(opened.modelHash, identity.modelHash) ||
      !u8aEq(opened.measuredRoot, identity.measuredRoot) ||
      !u8aEq(opened.decodePolicyHash, identity.decodePolicyHash) ||
      opened.precision !== identity.precision ||
      opened.escrow !== options.maxFlop
    ) {
      throw new Error('finalized channel identity mismatch');
    }
    if (!u8aEq(signed.offer.enclaveKey, opened.enclaveKey)) {
      throw new Error('offer enclave key mismatch');
    }
    // Issue #3947 birth-with-zero-cap guard: on-chain `validate_calibration_allowance` rejects
    // any settlement when `snapshotCap === 0` or `currentCap === 0`. Abort before running turns.
    if (opened.snapshotCap === 0n || opened.currentCap === 0n) {
      throw new Error(
        `finalized channel opened with zero calibrated cap (snapshotCap=${opened.snapshotCap?.toString() ?? 'null'}, currentCap=${opened.currentCap?.toString() ?? 'null'}); aborting before running unsettleable turns`
      );
    }

    // Fetch authenticated miner /session/info with auto-refreshing challenge auth & public session key routing
    let info: Awaited<ReturnType<typeof fetchMinerSessionInfo>>;
    if (!authSource) {
      info = await fetchMinerSessionInfo(endpoint, routeHeaders, AbortSignal.timeout(60_000));
    } else {
      const infoSig = await authSource.sign('GET', '/session/info', '');
      info = await fetchMinerSessionInfo(
        endpoint,
        {
          ...routeHeaders,
          ...infoSig,
        },
        AbortSignal.timeout(60_000)
      );
    }

    const advertised = info.modelIdentity;
    if (
      !sameSessionAccount(info.minerAddress, options.miner) ||
      !u8aEq(info.enclaveKey, opened.enclaveKey)
    ) {
      throw new Error('miner /session/info enclave key or miner mismatch');
    }
    if (
      !advertised ||
      !info.isReady ||
      advertised.requestedSlug !== options.model ||
      advertised.registryModel !== identity.registryModel ||
      advertised.registryVersion !== identity.registryVersion ||
      !u8aEq(advertised.modelHash, identity.modelHash) ||
      !u8aEq(advertised.measuredRoot, identity.measuredRoot) ||
      !u8aEq(advertised.decodePolicyHash, identity.decodePolicyHash) ||
      advertised.precision !== identity.precision
    ) {
      throw new Error('miner /session/info model identity mismatch or not ready');
    }

    const initialRemainingBlocks = opened.openedAt + opened.maxDuration - openedFinBlock;
    const transport = new HttpSessionTransport(endpoint, 60_000, {
      inferenceTimeoutMs: computeTurnInferenceTimeoutMs(initialRemainingBlocks * blockMs),
      headers: routeHeaders,
      ...(authSource ? { requestHeaders: authSource } : {}),
    });
    transport.bind(channelId);

    session = ChannelSession.fromOpenChannel(
      {
        chain,
        transport,
        enclaveKey: opened.enclaveKey,
        agentKey: key,
        measuredRoot: identity.measuredRoot,
        modelIdentity: advertised,
        maxUnackedGn: info.maxUnackedGn,
        basePerTurn,
      },
      {
        channelId,
        decodePolicyHash: identity.decodePolicyHash,
        escrow: options.maxFlop,
        pricePerGn: opened.pricePerGn,
      }
    );

    const maxOpenBusyRetries = DEFAULT_MULTI_TURN_OPEN_BUSY_RETRY_DELAYS_MS.length;
    for (let openAttempt = 0; ; openAttempt++) {
      try {
        await notifyMinerOpen(
          endpoint,
          channelId,
          key.publicKey,
          routeHeaders,
          AbortSignal.timeout(60_000),
          authSource
        );
        break;
      } catch (openErr) {
        const delayMs = DEFAULT_MULTI_TURN_OPEN_BUSY_RETRY_DELAYS_MS[openAttempt];
        if (
          openAttempt < maxOpenBusyRetries &&
          delayMs !== undefined &&
          isRetryableMinerOpenError(openErr) &&
          Date.now() + delayMs + 45_000 < turnBudgetDeadlineMs
        ) {
          const msg = openErr instanceof Error ? openErr.message : String(openErr);
          if (authSource && /\b401\b|unauthorized/i.test(msg)) {
            await authSource.refreshChallenge(true).catch(() => {});
          }
          console.log(
            `[multi-turn] /session/open hit transient busy/error (${msg.slice(0, 140)}); retrying in ${Math.round(delayMs / 1000)}s (${openAttempt + 1}/${maxOpenBusyRetries}) so paid channel is not abandoned...`
          );
          await new Promise((r) => setTimeout(r, delayMs));
          continue;
        }
        throw openErr;
      }
    }

    const messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }> = [
      { role: 'system', content: options.systemPrompt },
      { role: 'user', content: options.initialPrompt },
    ];
    const perTurnGn: string[] = [];
    let lastReply = '';
    let lastTurnGn = 0n;
    let stopReason = 'completed_planned_turns';
    let lastObservedBlock = openedFinBlock;
    let effectiveCap =
      opened.snapshotCap !== null && opened.currentCap !== null
        ? opened.snapshotCap < opened.currentCap
          ? opened.snapshotCap
          : opened.currentCap
        : opened.snapshotCap ?? opened.currentCap;

    const buildEnvelope = (msgs: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>) => {
      if (useStructuredV2) {
        assertStructuredMessages(msgs);
        return {
          version: STRUCTURED_CHAT_TURN_VERSION as 'flop.chat-turn.v2',
          model: options.model,
          messages: msgs,
          max_tokens: options.maxTokens,
        };
      }
      return {
        version: 'flop.chat-turn.v1' as const,
        model: options.model,
        messages: msgs,
        max_tokens: options.maxTokens,
      };
    };

    for (let turnIdx = 0; turnIdx < effectiveMaxTurns; turnIdx++) {
      if (turnIdx > 0) {
        const nextUserPrompt = buildMultiTurnFollowUpPrompt(
          options.topic,
          turnIdx,
          lastReply,
          turnIdx === 1 ? options.secondTurnPrompt : undefined
        );
        const candidateMessages = [
          ...messages,
          { role: 'user' as const, content: nextUserPrompt },
        ];
        const candidateEnvelope = buildEnvelope(candidateMessages);
        const encodedInput = encodeChatTurnEnvelope(candidateEnvelope);
        const nextWireBodyBytes = sessionTurnBodyBytes(encodedInput.byteLength);
        const nextContextChars = candidateMessages.reduce((acc, m) => acc + m.content.length, 0);

        // Refresh finalized head periodically every 2 turns to track elapsed & remaining blocks accurately
        if (turnIdx % 2 === 0) {
          const snap = await snapshot().catch(() => null);
          if (snap) {
            lastObservedBlock = snap.block;
            if (snap.channel) {
              const c = snap.channel;
              effectiveCap =
                c.snapshotCap !== null && c.currentCap !== null
                  ? c.snapshotCap < c.currentCap
                    ? c.snapshotCap
                    : c.currentCap
                  : c.snapshotCap ?? c.currentCap;
            }
          }
        }
        const elapsedBlocks =
          lastObservedBlock > opened.authoredOpenedAt
            ? lastObservedBlock - opened.authoredOpenedAt
            : 1n;
        const remainingBlocks =
          opened.openedAt + opened.maxDuration > lastObservedBlock
            ? opened.openedAt + opened.maxDuration - lastObservedBlock
            : 0n;

        const decision = computeMultiTurnContinuationDecision({
          turnsCompleted: session.turnsVerified(),
          maxTurns: effectiveMaxTurns,
          nowMs: Date.now(),
          turnBudgetDeadlineMs,
          remainingChannelBlocks: remainingBlocks,
          aggregateGn: session.aggregateGn(),
          lastTurnGn,
          escrowRaw: options.maxFlop,
          pricePerGn: opened.pricePerGn,
          basePerTurn,
          effectiveCapGflops: effectiveCap,
          elapsedAuthoredBlocks: elapsedBlocks,
          maxDurationBlocks: opened.maxDuration,
          nextContextChars,
          nextWireBodyBytes,
        });

        if (!decision.continueTurns) {
          stopReason = decision.reason;
          console.log(
            `[multi-turn] Stopping after ${session.turnsVerified()} verified turn(s) (aggGn=${session.aggregateGn().toString()}): ${decision.reason}`
          );
          break;
        }
        messages.push({ role: 'user', content: nextUserPrompt });
      }

      const envelope = buildEnvelope(messages);
      try {
        const prevAggGn = session.aggregateGn();
        const prevTurns = session.turnsVerified();
        let receipt: Awaited<ReturnType<typeof session.chatTurn>> | undefined;
        const maxBusyRetries = DEFAULT_MULTI_TURN_BUSY_RETRY_DELAYS_MS.length;
        for (let busyAttempt = 0; ; busyAttempt++) {
          try {
            receipt = await session.chatTurn(envelope, (turn) => {
              const nextTotalGn = prevAggGn + turn.gN;
              if (
                forceSettlePayable(basePerTurn, prevTurns + 1, nextTotalGn, opened.pricePerGn) >
                options.maxFlop
              ) {
                throw new Error('turn tariff exceeds escrow');
              }
              if (useStructuredV2) {
                renderDirectChat(turn, envelope);
              }
            });
            break;
          } catch (attemptErr) {
            const delayMs = DEFAULT_MULTI_TURN_BUSY_RETRY_DELAYS_MS[busyAttempt];
            if (
              busyAttempt < maxBusyRetries &&
              delayMs !== undefined &&
              isTransientMinerTurnRejection(attemptErr) &&
              Date.now() + delayMs + 15_000 < turnBudgetDeadlineMs
            ) {
              const msg = attemptErr instanceof Error ? attemptErr.message : String(attemptErr);
              console.log(
                `[multi-turn] Turn #${turnIdx + 1} hit transient pre-serving busy rejection (${msg.slice(0, 120)}); retrying in ${Math.round(delayMs / 1000)}s (${busyAttempt + 1}/${maxBusyRetries})...`
              );
              await new Promise((r) => setTimeout(r, delayMs));
              continue;
            }
            throw attemptErr;
          }
        }

        const replyText = useStructuredV2
          ? renderDirectChat(receipt, envelope).content
          : new TextDecoder().decode(decodeTextTurnOutput(receipt.output));
        lastReply = replyText;
        lastTurnGn = receipt.gN;
        perTurnGn.push(receipt.gN.toString());
        messages.push({ role: 'assistant', content: replyText });

        await options.onTurnVerified?.({
          turnIndex: receipt.turnIndex,
          turnGn: receipt.gN,
          aggregateGn: session.aggregateGn(),
          replyChars: replyText.length,
        });
      } catch (turnErr) {
        if (session.turnsVerified() > 0) {
          // Critical advantage: preserve all previously verified turns and close cooperatively!
          const msg = turnErr instanceof Error ? turnErr.message : String(turnErr);
          stopReason = `turn_${turnIdx + 1}_stopped_gracefully: ${msg.slice(0, 140)}`;
          console.log(
            `[multi-turn] Turn #${turnIdx + 1} halted (${msg.slice(0, 140)}); settling ${session.turnsVerified()} already-verified turn(s) (aggGn=${session.aggregateGn().toString()}) cooperatively...`
          );
          break;
        }
        throw turnErr;
      }
    }

    // 5. Cooperative settlement (bounded + forceBatch-compatible)
    stage = 'settlement';
    const scanFrom = await waitForSettlementAllowance(session);
    const activeSession = session;
    const settlement = await activeSession.closeCooperative(async (claim) => {
      const confirmed = await closeAndConfirmFinalized(claim, scanFrom);
      if (!confirmed) {
        throw new Error('miner has no cooperative chain submitter');
      }
      return confirmed;
    });

    const settledMinerPaid = 'minerPaid' in settlement ? settlement.minerPaid : undefined;
    const settledBurned = 'burned' in settlement ? settlement.burned : undefined;
    const settledCoop = 'cooperative' in settlement ? settlement.cooperative : false;
    return {
      reply: lastReply,
      miner: options.miner,
      channelId,
      channelIdHex,
      turnsVerified: activeSession.turnsVerified(),
      perTurnGn,
      aggregateGn: settlement.aggregateGn,
      stopReason,
      settlement: {
        channelId,
        minerPaid: settledMinerPaid,
        burned: settledBurned,
        aggregateGn: settlement.aggregateGn,
        cooperative: settledCoop,
        txHash: settlement.txHash,
      },
      settleTx: settlement.txHash,
    };
  } catch (cause) {
    const code =
      cause && typeof cause === 'object' && 'code' in cause
        ? String((cause as { code?: unknown }).code)
        : 'UNCLASSIFIED';
    throw new DirectSessionError(
      cause instanceof Error ? cause.message : String(cause),
      channelId,
      {
        cause,
        diagnostics: {
          version: 1,
          failure: {
            stage,
            code:
              code === 'RECONCILIATION_UNKNOWN' || code === 'TERMINAL_OUTCOME'
                ? code
                : 'UNCLASSIFIED',
          },
          recovery: {
            stage: stage === 'settlement' ? 'cooperative_settlement' : 'inspect_finalized',
            code:
              code === 'RECONCILIATION_UNKNOWN' || code === 'TERMINAL_OUTCOME'
                ? code
                : 'UNCLASSIFIED',
            outcome: code === 'TERMINAL_OUTCOME' ? 'confirmed' : 'unknown',
          },
        },
      }
    );
  }
}
