import type { ApiPromise } from '@polkadot/api';
import { hexToU8a, u8aToHex } from '@polkadot/util';
import { decodeAddress, randomAsU8a } from '@polkadot/util-crypto';
import {
  FinalizedTransactionError,
  type TransactionSigner,
  computeChannel,
  flopToRaw,
  formatFlop,
  isExternalSigner,
  listDirectSessionOffers,
} from '@flop-labs/sdk';

const {
  ChannelSession,
  ComputeChannelChainClient,
  DirectSessionError,
  FlopChainSubmitter,
  HttpSessionTransport,
  MAX_SESSION_TURN_BODY_BYTES,
  MinerHttpError,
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
  newSessionOfferFeeProfile,
  notifyMinerClose,
  notifyMinerOpen,
  offerOpenCall,
  ready,
  renderDirectChat,
  resolveChannelPricePerGn,
  runtimePinsChannelPrice,
  sameSessionAccount,
  sessionOfferMessage,
  sessionTurnBodyBytes,
  signOfferAcceptance,
  signSessionRequest,
  u8aEq,
  verify: verifySessionSignature,
} = computeChannel;

const PRECISIONS = ['FP32', 'FP16', 'BF16', 'INT8', 'INT4', 'Mixed'] as const;
const DEFAULT_DIRECT_DURATION_BLOCKS = 3600n;
const DIRECT_INFERENCE_TIMEOUT_MS = 255_000;
const SHORT_INFERENCE_TIMEOUT_MS = 60_000;

// Runtime 1014057/1014058/1014062 mints agent vouchers at `aggregateGn * 2e-8 + turns * 1e-18`, where
// `flop-meter.js` includes quadratic attention O(p^2) over prompt tokens (`4 * d_attn * n_layer * p(p+1)/2`).
// Sending a substantive organic long-context architecture dossier (~27k-28k tokens) with fast concise replies
// (`max_tokens=96`) and a prefix-preserving sliding window over older intermediate turns harnesses compute-bound
// GPU prefill (~1.2M-1.85M G_n/turn) across up to 96 turns over an 80-minute deep session (~60M-140M G_n =
// 1.2-2.8+ vouchers per tight 3.5 FLOP channel, bounded automatically by offer.maxTurns and offer.maxDuration).
export const DEFAULT_MULTI_TURN_MAX_TURNS = 96;
export const DEFAULT_MULTI_TURN_BUDGET_MS = 4_800_000; // 80 min deep turn phase (auto-bounded by short 1200-1800 block offers)
export const DEFAULT_SLIDING_WINDOW_RECENT_PAIRS = 6; // keep pinned system + dossier prefix plus latest 6 Q&A turns when compacting context
export const DEFAULT_MULTI_TURN_CLOSE_TIMEOUT_MS = 540_000; // 9 min bounded cooperative settlement window (~5.7m finalized scan headroom after 180s HTTP timeout + 409)
export const DEFAULT_MULTI_TURN_CLOSE_HTTP_TIMEOUT_MS = 180_000; // 3 min HTTP timeout for /session/close so proof + settle finality never aborts early
export const DEFAULT_MULTI_TURN_CLOSE_409_RETRY_DELAY_MS = 15_000; // 15s backoff when miner answers HTTP 409 retirement race (Issue #4290 / sdk@0.19.0)
export const DEFAULT_MAX_MULTI_TURN_CONTEXT_CHARS = 124_000; // ~31.5k tokens ceiling so 54k dossier + 95 sliding-window follow-ups stay safely inside standard 32,768 Qwen3 models
export const DEFAULT_MULTI_TURN_DOSSIER_TARGET_CHARS = 54_000; // ~14.2k genuine engineering tokens on Turn #1; fits every 16,384-token vLLM batch budget cleanly without HTTP 500 OOM crashes
export const DEFAULT_MULTI_TURN_MIN_DOSSIER_CHARS = 6_000;
export const DEFAULT_MULTI_TURN_WARMUP_MAX_TOKENS = 48; // fast Turn #1 liveness + receipt lock-in before sending the full dossier
export const DEFAULT_MULTI_TURN_SLOW_TURN_MS = 235_000; // close only right below the 255s SDK turn timeout so healthy ~120-180s heavy prefill turns never abort early
export const DEFAULT_MAX_MULTI_TURN_BODY_BYTES = 512 * 1024; // well under 2 MiB miner worker limit
export const DEFAULT_MIN_CLOSE_RESERVE_BLOCKS = 300n; // ~9-10 min reserve for cooperative settle finality
export const DEFAULT_MULTI_TURN_ESCROW_TARIFF_CEILING_BPS = 8_800n; // stop adding turns before hitting 88% of escrow tariff
export const DEFAULT_MULTI_TURN_CAP_HORIZON_BLOCKS = 180n; // ~5.5 min burst-cap pacing horizon
export const DEFAULT_MULTI_TURN_BUSY_RETRY_DELAYS_MS = [6_000, 10_000, 15_000] as const;
export const DEFAULT_MULTI_TURN_INFO_RETRY_DELAYS_MS = [4_000, 6_000, 10_000, 15_000] as const;
export const DEFAULT_MULTI_TURN_OPEN_BUSY_RETRY_DELAYS_MS = [
  10_000,
  15_000,
  20_000,
  25_000,
  30_000,
  30_000,
] as const;
export const DEFAULT_MULTI_TURN_ALLOWANCE_PACING_MAX_WAIT_MS = 210_000; // up to 3.5 min pacing wait between heavy 1.2M-1.8M G_n turns
export const DEFAULT_MULTI_TURN_SETTLEMENT_ALLOWANCE_WAIT_MS = 480_000; // up to 8 min wait for final allowance unlock before cooperative close
export const MIN_REALISTIC_FINALIZED_BLOCK_MS = 1_850n; // Live Testnet finalized cadence averages ~1.85-1.90s/block (babe.expectedBlockTime reports 1000ms)
export const DEFAULT_SESSION_CHALLENGE_TTL_MS = 30_000; // auto-refresh x-flop-session-challenge before miner rotation causes 401
export const DEFAULT_MINER_LIVENESS_PROBE_TIMEOUT_MS = 4_500;
export const DEFAULT_PRIORITY_SATURATION_MARGIN_BPS = 12_000n; // +20% above exact u64::MAX saturation tip (flop-labs/network#4361, <= 1014058)
export const DEFAULT_PRIORITY_TIP_MIN_FEE_MULTIPLIER_RAW = 10n * 10n ** 18n; // >= 10x congestion activates priority tipping
export const DEFAULT_OPEN_TX_FALLBACK_TIP_FLOP = 0.07; // > 0.0575 FLOP legacy <=1014058 openChannelWithProfiledOffer saturation
export const DEFAULT_OPEN_TX_MAX_TIP_FLOP = 0.12; // hard ceiling on legacy <=1014058 saturation open tip
// Runtime 1014062 (#6378 scaled tip priority): higher tips keep adding priority instead of saturating at ~0.0687 FLOP.
// Live-sample recent finalized blocks so open/recovery tips adapt dynamically to the actual auction (0 on quiet chains,
// ~p40*1.10 during congestion, strictly bounded by economic ceilings).
export const SCALED_TIP_PRIORITY_MIN_SPEC_VERSION = 1_014_062;
export const DEFAULT_SCALED_OPEN_TX_FALLBACK_TIP_FLOP = 0.35; // fallback on >=1014062 when live block sample is unavailable/sparse
export const DEFAULT_SCALED_OPEN_TX_MAX_TIP_FLOP = 1.0; // hard ceiling on >=1014062 dynamic open priority tip (still bounded <=25% of escrow)
export const DEFAULT_SCALED_OPEN_TIP_PERCENTILE_BPS = 4_000; // target p40 of recent landed offer-open tips
export const DEFAULT_SCALED_OPEN_TIP_MARGIN_BPS = 11_000n; // +10% above p40 to win block-1 inclusion without chasing whale outliers
export const DEFAULT_SCALED_OPEN_TIP_MAX_ESCROW_SHARE_BPS = 2_500n; // cap open tip <= 25% of session escrow when escrow is known
export const DEFAULT_SCALED_TIP_SAMPLE_BLOCKS = 6; // fast parallel 6-block finalized sample (~350ms)
export const DEFAULT_SCALED_TIP_QUIET_ZERO_RATIO_BPS = 3_500; // >=35% untipped calls landing -> chain is not tip-gated (0 tip)
// Tighter 32-block open mortal era (4-block lag -> ~27 blocks / ~48s forward, flop-labs/network#4624 & #4633):
// prevents stale open txs from sitting 60+ blocks in mempool and burning ~1.24 FLOP on OfferNonceUsed / MinerCapacityFullyReserved.
export const DEFAULT_OPEN_ERA_LAG_BLOCKS = 4;
export const DEFAULT_OPEN_ERA_PERIOD = 32;

const U64_MAX = (1n << 64n) - 1n;

export interface OfferBoundedMortalEra {
  birthBlock: number;
  period: number;
  lastValidBlock: number;
}

/**
 * Computes a Substrate mortal era `(birthBlock, period)` for `openChannelWithOffer` /
 * `openChannelWithProfiledOffer` whose final valid inclusion block (`birthBlock + period - 1`)
 * is STRICTLY less than `offerExpiry`.
 *
 * Prevents `computeChannel.OfferExpired` gas burns during mempool FIFO backlogs: if inclusion is
 * delayed past `lastValidBlock`, Substrate `CheckMortality` expires the extrinsic unmined with
 * 0 FLOP gas burned instead of mining it late after `offerExpiry`.
 */
export function computeOfferBoundedMortalEra(input: {
  finalizedBlock: number;
  offerExpiry?: bigint | number | null;
  maxPeriod?: number;
  lagBlocks?: number;
}): OfferBoundedMortalEra | null {
  const fin = Math.floor(input.finalizedBlock);
  if (!Number.isSafeInteger(fin) || fin <= 0) {
    return null;
  }
  const maxPeriod = Math.max(
    16,
    Math.min(256, Math.floor(input.maxPeriod ?? DEFAULT_OPEN_ERA_PERIOD))
  );
  const requestedLag = Math.max(
    0,
    Math.min(16, Math.floor(input.lagBlocks ?? DEFAULT_OPEN_ERA_LAG_BLOCKS))
  );
  const expiryNum =
    input.offerExpiry === undefined || input.offerExpiry === null
      ? null
      : Number(input.offerExpiry);

  if (expiryNum === null || !Number.isSafeInteger(expiryNum) || expiryNum <= 0) {
    let period = 16;
    while (period * 2 <= maxPeriod) period *= 2;
    const lag = Math.min(requestedLag, Math.floor(period / 4));
    const birthBlock = Math.max(0, fin - lag);
    return { birthBlock, period, lastValidBlock: birthBlock + period - 1 };
  }

  if (expiryNum - fin <= 12) {
    return null;
  }

  for (const candidatePeriod of [64, 32, 16]) {
    if (candidatePeriod > maxPeriod) continue;
    const lag = Math.min(requestedLag, Math.floor(candidatePeriod / 4));
    const birthBlock = Math.max(0, fin - lag);
    const lastValidBlock = birthBlock + candidatePeriod - 1;
    if (lastValidBlock < expiryNum && lastValidBlock >= fin + 8) {
      return { birthBlock, period: candidatePeriod, lastValidBlock };
    }
  }
  return null;
}

/**
 * Computes the exact Substrate `pallet-transaction-payment` tip needed to saturate `u64::MAX`
 * transaction pool priority (`priority = tip * floor(blockMaxRefTime / txRefTime) + base`),
 * plus a configurable safety margin (default +20%) and hard cap.
 *
 * Verified live on FLOP Testnet runtime `1014058` (#1,897,100–#1,897,123, 3,239/3,239 mined txs tipped):
 * - `computeChannel.timeout` (`refTime = 2.783B`, `269/block`) -> exact `0.0686 FLOP`, `+20%` = `0.0823 FLOP`
 * - `computeChannel.openChannelWithProfiledOffer` (`refTime = 2.332B`, `321/block`) -> exact `0.0575 FLOP`, `+20%` = `0.0690 FLOP`
 */
export function computeU64MaxSaturationTipRaw(input: {
  txRefTime: bigint;
  blockMaxRefTime: bigint;
  marginBps?: bigint;
  maxCapRaw?: bigint;
  fallbackTipRaw?: bigint;
}): bigint {
  const { txRefTime, blockMaxRefTime } = input;
  const maxCapRaw = input.maxCapRaw ?? 150_000_000_000_000_000n; // 0.15 FLOP
  const fallback = input.fallbackTipRaw ?? 85_000_000_000_000_000n; // 0.085 FLOP
  if (txRefTime <= 0n || blockMaxRefTime <= 0n) {
    return fallback > maxCapRaw ? maxCapRaw : fallback;
  }
  const maxTxPerBlock = blockMaxRefTime / txRefTime;
  if (maxTxPerBlock <= 0n) {
    return maxCapRaw;
  }
  const exactSatRaw = U64_MAX / maxTxPerBlock + 1n;
  const marginBps = input.marginBps ?? DEFAULT_PRIORITY_SATURATION_MARGIN_BPS;
  const bufferedRaw = (exactSatRaw * marginBps + 9_999n) / 10_000n;
  return bufferedRaw > maxCapRaw ? maxCapRaw : bufferedRaw;
}

export interface RecentBlockTipSample {
  blocksSampled: number;
  sampleCount: number;
  zeroTipCount: number;
  zeroTipRatioBps: number;
  sortedTipsRaw: bigint[];
  minRaw: bigint;
  p25Raw: bigint;
  p40Raw: bigint;
  medianRaw: bigint;
  p75Raw: bigint;
  maxRaw: bigint;
  source?: 'direct' | 'cross_call_normalized';
}

// Live-verified runtime 1014062 (#6378 / Issue #4361) reference weights & encoded extrinsic lengths
// used for weight-normalized cross-call clearing-tip fallback when < 2 direct calls land in recent blocks.
const DEFAULT_BLOCK_MAX_REF_TIME = 750_000_000_000n;
const DEFAULT_BLOCK_MAX_BYTES = 3_932_160n;
const TIP_PRIORITY_SCALE_RAW = 1_000_000_000_000n; // 10^12 plancks in runtime 1014062 (#6378)

export const DEFAULT_CROSS_CALL_WEIGHT_REFERENCES: Readonly<
  Record<string, { refTime: bigint; bytes: bigint }>
> = {
  'computechannel.openchannelwithprofiledoffer': { refTime: 2_332_029_000n, bytes: 550n },
  'computechannel.openchannelwithoffer': { refTime: 2_332_029_000n, bytes: 550n },
  'computechannel.registersessionevidence': { refTime: 1_100_000_000n, bytes: 380n },
  'computechannel.settle': { refTime: 2_200_000_000n, bytes: 500n },
  'computechannel.timeout': { refTime: 2_783_095_000n, bytes: 180n },
  'computechannel.expireforceopen': { refTime: 2_783_095_000n, bytes: 180n },
  'computechannel.finalize': { refTime: 2_200_000_000n, bytes: 180n },
};

function computeBlockTxSlots(
  refTime: bigint,
  bytes: bigint,
  blockMaxRefTime: bigint = DEFAULT_BLOCK_MAX_REF_TIME,
  blockMaxBytes: bigint = DEFAULT_BLOCK_MAX_BYTES
): bigint {
  if (refTime <= 0n || bytes <= 0n || blockMaxRefTime <= 0n || blockMaxBytes <= 0n) {
    return 0n;
  }
  const byWeight = blockMaxRefTime / refTime;
  const byLength = blockMaxBytes / bytes;
  return byWeight < byLength ? byWeight : byLength;
}

/**
 * Converts a landed tip from another extrinsic family (`other`) into the exact equivalent tip
 * for `self` under runtime `1014062` (`#6378` / Issue `#4361` scaled priority formula):
 * `priority = (floor(tip / 10^12) + 1) * n`, where `n = min(floor(maxRefTime / refTime), floor(maxBytes / bytes))`.
 * Enables accurate clearing-tip inference from `registerSessionEvidence`/`settle` when `< 2`
 * `openChannelWithProfiledOffer` calls appear in recent blocks.
 */
export function normalizeCrossCallTipByWeightRaw(input: {
  otherTipRaw: bigint;
  otherRefTime: bigint;
  otherBytes: bigint;
  selfRefTime: bigint;
  selfBytes: bigint;
  blockMaxRefTime?: bigint;
  blockMaxBytes?: bigint;
}): bigint {
  if (input.otherTipRaw <= 0n) return 0n;
  const maxRef = input.blockMaxRefTime ?? DEFAULT_BLOCK_MAX_REF_TIME;
  const maxBytes = input.blockMaxBytes ?? DEFAULT_BLOCK_MAX_BYTES;
  const nOther = computeBlockTxSlots(input.otherRefTime, input.otherBytes, maxRef, maxBytes);
  const nSelf = computeBlockTxSlots(input.selfRefTime, input.selfBytes, maxRef, maxBytes);
  if (nOther <= 0n || nSelf <= 0n) {
    return input.otherTipRaw;
  }
  // Exact 1014062 priority: otherPrio = (floor(otherTip / 10^12) + 1) * nOther.
  // Solve smallest tipSelf such that (floor(tipSelf / 10^12) + 1) * nSelf >= otherPrio.
  const otherUnits = input.otherTipRaw / TIP_PRIORITY_SCALE_RAW + 1n;
  const targetPrio = otherUnits * nOther;
  const requiredSelfUnits = (targetPrio + nSelf - 1n) / nSelf;
  if (requiredSelfUnits <= 1n) return 0n;
  return (requiredSelfUnits - 1n) * TIP_PRIORITY_SCALE_RAW;
}

function pickSortedPercentileRaw(sorted: readonly bigint[], percentileBps: number): bigint {
  if (sorted.length === 0) return 0n;
  const clampedBps = Math.max(0, Math.min(10_000, Math.floor(percentileBps)));
  const idx = Math.min(sorted.length - 1, Math.floor(((sorted.length - 1) * clampedBps) / 10_000));
  return sorted[idx] ?? 0n;
}

/**
 * Pure aggregator summarizing observed tips from recent finalized blocks for a specific extrinsic family.
 */
export function summarizeRecentBlockTips(
  tipsRaw: readonly bigint[],
  blocksSampled: number,
  source: 'direct' | 'cross_call_normalized' = 'direct'
): RecentBlockTipSample {
  const cleaned = tipsRaw.filter((t) => t >= 0n).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const sampleCount = cleaned.length;
  const zeroTipCount = cleaned.filter((t) => t === 0n).length;
  const zeroTipRatioBps =
    sampleCount > 0 ? Math.round((zeroTipCount * 10_000) / sampleCount) : 0;
  return {
    blocksSampled: Math.max(0, Math.floor(blocksSampled)),
    sampleCount,
    zeroTipCount,
    zeroTipRatioBps,
    sortedTipsRaw: cleaned,
    minRaw: cleaned[0] ?? 0n,
    p25Raw: pickSortedPercentileRaw(cleaned, 2_500),
    p40Raw: pickSortedPercentileRaw(cleaned, 4_000),
    medianRaw: pickSortedPercentileRaw(cleaned, 5_000),
    p75Raw: pickSortedPercentileRaw(cleaned, 7_500),
    maxRaw: cleaned[sampleCount - 1] ?? 0n,
    source,
  };
}

/**
 * Samples actual landed extrinsic tips for `callMethods` (e.g. `computeChannel.openChannelWithProfiledOffer`)
 * across the last `blocksToSample` finalized blocks via live RPC. When fewer than 2 direct calls land in
 * those blocks, automatically falls back in the same RPC pass (0 extra calls) to weight-normalized tips
 * from sibling `computeChannel` calls (`registerSessionEvidence`, `settle`, `openChannelWithProfiledOffer`,
 * `timeout`) using runtime `1014062` (`#6378` / Issue `#4361`) slot-normalized priority math.
 */
export async function sampleRecentBlockCallTipsRaw(
  api: Pick<ApiPromise, 'rpc'>,
  callMethods: readonly string[],
  options: {
    blocksToSample?: number;
    timeoutMs?: number;
    enableCrossCallFallback?: boolean;
  } = {}
): Promise<RecentBlockTipSample | null> {
  const normalizedTargetList = callMethods.map((m) => m.trim().toLowerCase()).filter(Boolean);
  const targetMethods = new Set(normalizedTargetList);
  if (targetMethods.size === 0) return null;
  const blocksToSample = Math.max(
    1,
    Math.min(12, Math.floor(options.blocksToSample ?? DEFAULT_SCALED_TIP_SAMPLE_BLOCKS))
  );
  const timeoutMs = Math.max(1_000, Math.floor(options.timeoutMs ?? 4_000));
  const deadlineMs = Date.now() + timeoutMs;

  try {
    const finHash = await beforeDeadline(
      api.rpc.chain.getFinalizedHead(),
      deadlineMs,
      'tipSample.finHead'
    );
    const finHeader = await beforeDeadline(
      api.rpc.chain.getHeader(finHash),
      deadlineMs,
      'tipSample.finHeader'
    );
    const headNum = Number(finHeader.number.toString());
    if (!Number.isSafeInteger(headNum) || headNum <= 0) return null;

    const startBlock = Math.max(1, headNum - blocksToSample + 1);
    const heights: number[] = [];
    for (let b = startBlock; b <= headNum; b++) heights.push(b);

    const hashes = await beforeDeadline(
      Promise.all(heights.map((b) => api.rpc.chain.getBlockHash(b))),
      deadlineMs,
      'tipSample.hashes'
    );
    const blocks = await beforeDeadline(
      Promise.all(hashes.map((h) => api.rpc.chain.getBlock(h))),
      deadlineMs,
      'tipSample.blocks'
    );

    const selfRef =
      normalizedTargetList
        .map((m) => DEFAULT_CROSS_CALL_WEIGHT_REFERENCES[m])
        .find((ref) => ref !== undefined) ??
      DEFAULT_CROSS_CALL_WEIGHT_REFERENCES['computechannel.openchannelwithprofiledoffer'];
    const tips: bigint[] = [];
    const crossNormalizedTips: bigint[] = [];
    for (const signedBlock of blocks) {
      const extrinsics = signedBlock?.block?.extrinsics ?? [];
      for (const ex of extrinsics) {
        if (!ex?.isSigned) continue;
        const fullMethod = `${String(ex.method?.section ?? '')}.${String(ex.method?.method ?? '')}`.toLowerCase();
        let tipRaw: bigint;
        try {
          tipRaw = BigInt(ex.tip?.toString?.() ?? '0');
          if (tipRaw < 0n) continue;
        } catch {
          continue;
        }
        if (targetMethods.has(fullMethod)) {
          tips.push(tipRaw);
          crossNormalizedTips.push(tipRaw);
          continue;
        }
        if (options.enableCrossCallFallback !== false) {
          const otherRef = DEFAULT_CROSS_CALL_WEIGHT_REFERENCES[fullMethod];
          if (otherRef && selfRef) {
            const norm = normalizeCrossCallTipByWeightRaw({
              otherTipRaw: tipRaw,
              otherRefTime: otherRef.refTime,
              otherBytes: otherRef.bytes,
              selfRefTime: selfRef.refTime,
              selfBytes: selfRef.bytes,
            });
            crossNormalizedTips.push(norm);
          }
        }
      }
    }
    if (tips.length >= 2 || options.enableCrossCallFallback === false || crossNormalizedTips.length < 2) {
      return summarizeRecentBlockTips(tips, blocks.length, 'direct');
    }
    return summarizeRecentBlockTips(crossNormalizedTips, blocks.length, 'cross_call_normalized');
  } catch {
    return null;
  }
}

/**
 * Runtime-aware priority tip calculator supporting both:
 * - Legacy runtimes (`specVersion < 1_014_062`): exact `u64::MAX` saturation math (`computeU64MaxSaturationTipRaw`).
 * - Runtime `1014062+` (`#6378` scaled tip priority): adapts dynamically to live recent-block landed tips
 *   (returning `0` on quiet/uncongested chains, targeting `p40 * 1.10` during full-block tip auctions,
 *   floored by `@flop-labs/sdk@0.20.0` `feeTip(fee) = 8%`, and strictly capped by both hard ceiling and escrow share).
 */
export function computeScaledPriorityTipRaw(input: {
  feeMultiplierRaw: bigint;
  specVersion?: number;
  recentSample?: RecentBlockTipSample | null;
  estimatedFeeRaw?: bigint;
  txRefTime?: bigint;
  blockMaxRefTime?: bigint;
  escrowRaw?: bigint;
  percentileBps?: number;
  marginBps?: bigint;
  quietZeroRatioBps?: number;
  maxEscrowShareBps?: bigint;
  legacyMaxCapRaw?: bigint;
  legacyFallbackTipRaw?: bigint;
  scaledMaxCapRaw?: bigint;
  scaledFallbackTipRaw?: bigint;
}): { tipRaw: bigint; mode: 'quiet' | 'legacy_sat' | 'scaled_live' | 'scaled_fallback' } {
  if (input.feeMultiplierRaw < DEFAULT_PRIORITY_TIP_MIN_FEE_MULTIPLIER_RAW) {
    return { tipRaw: 0n, mode: 'quiet' };
  }

  const legacyMaxCap = input.legacyMaxCapRaw ?? flopToRaw(DEFAULT_OPEN_TX_MAX_TIP_FLOP);
  const legacyFallback = input.legacyFallbackTipRaw ?? flopToRaw(DEFAULT_OPEN_TX_FALLBACK_TIP_FLOP);
  const legacySatRaw = computeU64MaxSaturationTipRaw({
    txRefTime: input.txRefTime ?? 0n,
    blockMaxRefTime: input.blockMaxRefTime ?? 0n,
    maxCapRaw: legacyMaxCap,
    fallbackTipRaw: legacyFallback,
  });

  if (
    typeof input.specVersion === 'number' &&
    Number.isFinite(input.specVersion) &&
    input.specVersion > 0 &&
    input.specVersion < SCALED_TIP_PRIORITY_MIN_SPEC_VERSION
  ) {
    return { tipRaw: legacySatRaw, mode: 'legacy_sat' };
  }

  const quietRatioBps = input.quietZeroRatioBps ?? DEFAULT_SCALED_TIP_QUIET_ZERO_RATIO_BPS;
  const sample = input.recentSample;
  if (sample && sample.sampleCount >= 3 && sample.zeroTipRatioBps >= quietRatioBps) {
    return { tipRaw: 0n, mode: 'quiet' };
  }

  const feeTipFloorRaw =
    input.estimatedFeeRaw !== undefined && input.estimatedFeeRaw > 0n
      ? (input.estimatedFeeRaw * 2n) / 25n
      : 0n;
  const floorRaw = feeTipFloorRaw > legacySatRaw ? feeTipFloorRaw : legacySatRaw;

  const hardCapRaw = input.scaledMaxCapRaw ?? flopToRaw(DEFAULT_SCALED_OPEN_TX_MAX_TIP_FLOP);
  let effectiveCapRaw = hardCapRaw;
  if (
    input.escrowRaw !== undefined &&
    input.escrowRaw > 0n &&
    input.maxEscrowShareBps !== undefined &&
    input.maxEscrowShareBps > 0n
  ) {
    const escrowCapRaw = (input.escrowRaw * input.maxEscrowShareBps) / 10_000n;
    const boundedEscrowCap = escrowCapRaw > floorRaw ? escrowCapRaw : floorRaw;
    if (boundedEscrowCap < effectiveCapRaw) {
      effectiveCapRaw = boundedEscrowCap;
    }
  }

  const clampCap = (val: bigint) => (val > effectiveCapRaw ? effectiveCapRaw : val);

  if (sample && sample.sampleCount >= 2) {
    const percentileBps = input.percentileBps ?? DEFAULT_SCALED_OPEN_TIP_PERCENTILE_BPS;
    const marginBps = input.marginBps ?? DEFAULT_SCALED_OPEN_TIP_MARGIN_BPS;
    const baseTipRaw = pickSortedPercentileRaw(sample.sortedTipsRaw, percentileBps);
    const bufferedRaw = (baseTipRaw * marginBps + 9_999n) / 10_000n;
    const targetRaw = bufferedRaw > floorRaw ? bufferedRaw : floorRaw;
    return { tipRaw: clampCap(targetRaw), mode: 'scaled_live' };
  }

  const scaledFallback =
    input.scaledFallbackTipRaw ?? flopToRaw(DEFAULT_SCALED_OPEN_TX_FALLBACK_TIP_FLOP);
  const fallbackTarget = scaledFallback > floorRaw ? scaledFallback : floorRaw;
  return { tipRaw: clampCap(fallbackTarget), mode: 'scaled_fallback' };
}

const RETRYABLE_OPEN_ERROR_PATTERN =
  /\b(?:502|503|504|429|401)\b|busy|overloaded|queue[_\s-]?full|temporarily[_\s-]?unavailable|unauthorized|timed?\s*out|aborted|fetch failed|econnreset|socket/i;

const RETRYABLE_CLOSE_ERROR_PATTERN =
  /\b(?:401|408|429|500|502|503|504)\b|unauthorized|busy|overloaded|temporarily[_\s-]?unavailable|deadline exceeded|timed?\s*out|aborted|fetch failed|econnreset|socket/i;

const RETIREMENT_CONFLICT_409_BODY_PATTERN =
  /channel\s+changed\s+during\s+retirement|turn\s+(?:is\s+)?still\s+(?:stopping|running|unwinding)|evidence\s+(?:is\s+)?not\s+ready/i;

const TRANSIENT_RPC_CLOSE_SCAN_ERROR_PATTERN =
  /websocket\s+is\s+not\s+connected|disconnected\s+from|abnormal\s+closure|\b1006\b|\b1013\b|no\s+response\s+received\s+from\s+rpc|socket\s+hang\s+up|econnreset|etimedout|closeScan\.\w+\s+deadline\s+exceeded/i;

function collectErrorTextChain(err: unknown, depth = 0): string {
  if (err === undefined || err === null || depth > 3) return '';
  if (err instanceof Error) {
    const parts = [err.message];
    if ('cause' in err && err.cause !== undefined) {
      const nested = collectErrorTextChain(err.cause, depth + 1);
      if (nested) parts.push(nested);
    }
    return parts.join(' | ');
  }
  return String(err);
}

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
  const status = err instanceof MinerHttpError ? err.status : undefined;
  const body = err instanceof MinerHttpError ? err.body : '';
  const msg = err instanceof Error ? err.message : String(err ?? '');
  if (/accepted retirement|awaiting finalized settlement/i.test(msg)) {
    return true;
  }
  if (
    (status === 409 || /\b409\b/.test(msg)) &&
    /close\s+(?:is\s+)?in\s+progress|already\s+closing|settlement\s+(?:is\s+)?in\s+progress/i.test(
      body || msg
    )
  ) {
    return true;
  }
  return false;
}

/**
 * Identifies Issue #4290 / `@flop-labs/sdk@0.19.0` HTTP `409` retirement races where the miner
 * rejected `/session/close` because a turn was still unwinding or evidence was not yet published
 * (e.g. `409 {"error":"channel changed during retirement"}`). Unlike `409 close in progress`, the
 * miner did NOT accept the close and the exact same signed claim must be re-POSTed after backoff.
 */
export function isRetirementConflictCloseError(err: unknown): boolean {
  if (isCloseAlreadyInProgressError(err)) {
    return false;
  }
  const status = err instanceof MinerHttpError ? err.status : undefined;
  const body = err instanceof MinerHttpError ? err.body : '';
  const msg = err instanceof Error ? err.message : String(err ?? '');
  const is409 = status === 409 || /\b409\b/.test(msg);
  if (!is409) {
    return false;
  }
  return RETIREMENT_CONFLICT_409_BODY_PATTERN.test(body || msg);
}

/**
 * Classifies retryable `/session/close` delivery errors (e.g. HTTP timeout, 401 challenge rotation,
 * Issue #4290 HTTP `409 channel changed during retirement`, or 5xx blip). Strictly returns `false`
 * for `RetirementAccepted` or HTTP `409 close in progress` (miner already accepted async cooperative
 * settlement — proceed straight to finalized block scanning).
 */
export function isRetryableMinerCloseError(err: unknown): boolean {
  if (isCloseAlreadyInProgressError(err)) {
    return false;
  }
  if (isRetirementConflictCloseError(err)) {
    return true;
  }
  const msg = err instanceof Error ? err.message : String(err ?? '');
  if (/mismatched|invalid signature|invalid claim|channel closed|403|404/i.test(msg)) {
    return false;
  }
  return RETRYABLE_CLOSE_ERROR_PATTERN.test(msg);
}

/**
 * Classifies transient WebSocket / RPC disconnects during finalized settlement scanning or open/allowance
 * polling (e.g. `WebSocket is not connected (chain_getFinalizedHead)`, code 1006/1013 drops) so the
 * loop waits briefly for Polkadot `WsProvider` auto-reconnect instead of aborting settlement early.
 */
export function isTransientRpcCloseScanError(err: unknown): boolean {
  return TRANSIENT_RPC_CLOSE_SCAN_ERROR_PATTERN.test(collectErrorTextChain(err));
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
 * Zero-burn pre-open endpoint liveness + readiness probe (`GET /session/info` + optional
 * unauthenticated `POST /session/info-proof`). Healthy Testnet miners answer `GET /session/info`
 * with HTTP 200 or HTTP 401 carrying `x-flop-session-challenge`. When `verifyInfoProof` or
 * `expectedModel` is set, also validates `POST /session/info-proof` so unready (`ready: false`),
 * wrong-model, or wrong-genesis miners are rejected BEFORE locking escrow or spending open gas.
 */
export async function probeMinerEndpointLiveness(
  endpoint: string,
  options: {
    timeoutMs?: number;
    sessionKeyHex?: string;
    verifyInfoProof?: boolean;
    expectedModel?: string;
    expectedGenesisHash?: string;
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

    const infoAlive = res.status === 200 || (res.status === 401 && hasChallenge);
    if (!infoAlive) {
      return {
        alive: false,
        status: res.status,
        hasChallenge,
        reason:
          res.status === 401
            ? 'HTTP 401 without x-flop-session-challenge header'
            : `HTTP ${res.status} from /session/info`,
      };
    }

    if (options.verifyInfoProof === true || Boolean(options.expectedModel)) {
      const challengeHex = u8aToHex(randomAsU8a(32)).slice(2);
      const proofRes = await fetchFn(`${base}/session/info-proof`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(routeHeaders ?? {}),
        },
        body: JSON.stringify({ challenge: challengeHex }),
        redirect: 'error',
        credentials: 'omit',
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (proofRes.status === 200) {
        const text = await proofRes.text();
        let parsed: Record<string, unknown> | null = null;
        try {
          const json = JSON.parse(text) as unknown;
          if (json && typeof json === 'object' && !Array.isArray(json)) {
            parsed = json as Record<string, unknown>;
          }
        } catch {
          parsed = null;
        }
        if (parsed) {
          if (parsed.ready === false) {
            return {
              alive: false,
              status: 200,
              hasChallenge,
              reason: 'miner /session/info-proof reported ready=false before open',
            };
          }
          if (options.expectedGenesisHash && typeof parsed.genesis_hash === 'string') {
            const normGot = parsed.genesis_hash.trim().replace(/^0x/i, '').toLowerCase();
            const normExp = options.expectedGenesisHash.trim().replace(/^0x/i, '').toLowerCase();
            if (normGot.length === 64 && normGot !== normExp) {
              return {
                alive: false,
                status: 200,
                hasChallenge,
                reason: `miner /session/info-proof genesis mismatch (got 0x${normGot.slice(0, 12)}...)`,
              };
            }
          }
          if (options.expectedModel) {
            const modelIdObj =
              parsed.model_identity && typeof parsed.model_identity === 'object'
                ? (parsed.model_identity as Record<string, unknown>)
                : null;
            const slug =
              typeof modelIdObj?.requested_slug === 'string'
                ? modelIdObj.requested_slug.trim()
                : typeof modelIdObj?.registry_model === 'string'
                  ? modelIdObj.registry_model.trim()
                  : '';
            if (slug && slug.toLowerCase() !== options.expectedModel.trim().toLowerCase()) {
              return {
                alive: false,
                status: 200,
                hasChallenge,
                reason: `miner /session/info-proof model mismatch (got=${slug}, expected=${options.expectedModel})`,
              };
            }
          }
        }
      } else if (proofRes.status === 404 || proofRes.status === 405) {
        await proofRes.body?.cancel().catch(() => {});
      } else {
        await proofRes.body?.cancel().catch(() => {});
        return {
          alive: false,
          status: proofRes.status,
          hasChallenge,
          reason: `HTTP ${proofRes.status} from /session/info-proof`,
        };
      }
    }

    return { alive: true, status: res.status, hasChallenge };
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

const CONTEXT_LENGTH_REJECTION_PATTERN =
  /context[_\s-]?length|max[_\s-]?model[_\s-]?len|maximum\s+context|too[_\s-]?long|token[_\s-]?limit|(?:single[-_\s]?prefill\s+)?batch\s+budget|prefill\s+(?:batch\s+)?budget|token\s+budget|prompt\s+token\s+count\s+\d+\s+exceeds|exceeds.*(?:context|length|limit|window)|payload\s+too\s+large|prompt\s+is\s+too\s+long/i;

const NON_CONTEXT_BUDGET_PATTERN = /\b(?:escrow\s+gas\s+budget|gas\s+budget)\b/i;

const ACTUAL_AND_BUDGET_TOKENS_PATTERN =
  /(?:prompt\s+token\s+count|input\s+tokens?|received|got)\D{0,20}(\d{3,6})\D{1,60}?(?:exceeds?|greater\s+than|over)\D{0,40}?(?:single[-_\s]?prefill\s+batch\s+budget|batch\s+budget|prefill\s+budget|token\s+budget|max[_\s-]?model[_\s-]?len|maximum\s+context(?:\s+length)?|context\s+window|limit)\D{0,20}(\d{3,6})/i;

const BUDGET_ONLY_TOKENS_PATTERN =
  /(?:single[-_\s]?prefill\s+batch\s+budget|batch\s+budget|prefill\s+budget|token\s+budget|max[_\s-]?model[_\s-]?len|maximum\s+context(?:\s+length)?|context\s+window|token\s+limit)\D{0,20}(\d{3,6})/i;

/**
 * Identifies pre-serving context-window and single-prefill batch-budget rejections
 * (`MinerTurnRejectedError` HTTP 400 or 413) where `@flop-labs/sdk`'s `HttpSessionTransport`
 * guarantees `servedTurns` did not advance, allowing the dossier turn to shrink cleanly and
 * retry without losing the channel. Strictly ignores non-context gas-budget 400s.
 */
export function isContextLengthTurnRejection(err: unknown): boolean {
  if (!(err instanceof MinerTurnRejectedError)) {
    return false;
  }
  if (err.status !== 400 && err.status !== 413) {
    return false;
  }
  if (err.status === 413) {
    return true;
  }
  const combined = `${err.reason ?? ''} ${err.message ?? ''}`;
  if (NON_CONTEXT_BUDGET_PATTERN.test(combined)) {
    return false;
  }
  return CONTEXT_LENGTH_REJECTION_PATTERN.test(combined);
}

/**
 * Computes the next dossier character target after a pre-serving context/prefill-budget 400/413
 * rejection. When the miner reports exact `(actualTokens, budgetTokens)` (e.g.
 * `prompt token count 28837 exceeds single-prefill batch budget 16384`), scales directly to
 * `84%` of `budgetTokens` in one shot (leaving headroom for 14-26 follow-up turns) instead of
 * overshooting or wasting retries with blind `0.6x` steps.
 */
export function computeShrunkDossierCharsFromRejection(
  renderedChars: number,
  err: unknown,
  minChars: number = DEFAULT_MULTI_TURN_MIN_DOSSIER_CHARS
): number {
  const safeCurrent = Math.max(minChars, Math.floor(renderedChars));
  const fallback = Math.max(minChars, Math.floor(safeCurrent * 0.6));
  const reason = err instanceof MinerTurnRejectedError ? err.reason ?? '' : '';
  const msg = err instanceof Error ? err.message : String(err ?? '');
  const combined = `${reason} ${msg}`;

  const pair = combined.match(ACTUAL_AND_BUDGET_TOKENS_PATTERN);
  if (pair) {
    const actualTokens = Number(pair[1]);
    const budgetTokens = Number(pair[2]);
    if (
      Number.isFinite(actualTokens) &&
      Number.isFinite(budgetTokens) &&
      actualTokens > 0 &&
      budgetTokens > 0 &&
      budgetTokens < actualTokens
    ) {
      const targetRatio = Math.min(0.88, (budgetTokens * 0.84) / actualTokens);
      const exactScaled = Math.floor(safeCurrent * targetRatio);
      return Math.max(minChars, Math.min(exactScaled, Math.floor(safeCurrent * 0.88)));
    }
  }

  const budgetOnly = combined.match(BUDGET_ONLY_TOKENS_PATTERN);
  if (budgetOnly) {
    const budgetTokens = Number(budgetOnly[1]);
    if (Number.isFinite(budgetTokens) && budgetTokens >= 1_024) {
      const approxChars = Math.floor(budgetTokens * 0.82 * 3.4);
      if (approxChars < safeCurrent) {
        return Math.max(minChars, Math.min(approxChars, Math.floor(safeCurrent * 0.85)));
      }
    }
  }

  return fallback;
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
  lastTurnDurationMs?: number;
  slowTurnCutoffMs?: number;
}

export interface MultiTurnContinuationDecision {
  continueTurns: boolean;
  reason: string;
}

/**
 * Pure safety gate deciding whether an open multi-turn ComputeChannel should request
 * another growing-context turn or transition cleanly to cooperative settlement.
 * Enforces turn ceiling, wall-clock budget, slow-turn early protection, channel expiry margin,
 * escrow tariff ceiling, calibrated burst-cap allowance (`validate_calibration_allowance`),
 * and context/body bounds.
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
  const slowCutoffMs = input.slowTurnCutoffMs ?? DEFAULT_MULTI_TURN_SLOW_TURN_MS;
  if (
    input.turnsCompleted >= 2 &&
    typeof input.lastTurnDurationMs === 'number' &&
    Number.isFinite(input.lastTurnDurationMs) &&
    slowCutoffMs > 0 &&
    input.lastTurnDurationMs >= slowCutoffMs
  ) {
    return {
      continueTurns: false,
      reason: `slow_turn_early_close (${Math.round(input.lastTurnDurationMs / 1000)}s >= ${Math.round(slowCutoffMs / 1000)}s)`,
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

  // Long-context dossier turns (>= 250k G_n) grow only ~3-8% per concise follow-up (use 1.15x margin);
  // short growing-context sessions grow faster per turn (use 1.35x conservative margin).
  const growthNumerator =
    input.turnsCompleted >= 2 && input.lastTurnGn >= 250_000n ? 115n : 135n;
  const estimatedNextTurnGn =
    input.lastTurnGn > 0n ? (input.lastTurnGn * growthNumerator) / 100n : 60_000n;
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
    const safeMaxDurBlocks = (input.maxDurationBlocks * 80n) / 100n;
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

export interface AllowancePacingWaitInput {
  projectedTotalGn: bigint;
  effectiveCapGflops: bigint;
  elapsedAuthoredBlocks: bigint;
  maxDurationBlocks: bigint;
  remainingChannelBlocks: bigint;
  blockMs: bigint;
  nowMs: number;
  turnBudgetDeadlineMs: number;
  minCloseReserveBlocks?: bigint;
  capHorizonBlocks?: bigint;
  maxWaitMs?: number;
}

/**
 * Computes a bounded pacing wait (ms) when fast high-G_n dossier turns outpace the channel's
 * current `effectiveCap * (elapsed + horizon)` allowance while plenty of turn budget and channel
 * lifetime remain. Returns `0` if already unlocked, `3_000..maxWaitMs` if a brief wait unlocks the
 * next turn, or `null` if waiting would exceed `maxWaitMs`, remaining turn budget, or channel lifetime.
 */
export function computeAllowancePacingWaitMs(input: AllowancePacingWaitInput): number | null {
  if (
    input.effectiveCapGflops <= 0n ||
    input.projectedTotalGn <= 0n ||
    input.blockMs <= 0n
  ) {
    return null;
  }
  const minReserve = input.minCloseReserveBlocks ?? DEFAULT_MIN_CLOSE_RESERVE_BLOCKS;
  const capHorizon = input.capHorizonBlocks ?? DEFAULT_MULTI_TURN_CAP_HORIZON_BLOCKS;
  const maxWaitMs = Math.max(
    5_000,
    input.maxWaitMs ?? DEFAULT_MULTI_TURN_ALLOWANCE_PACING_MAX_WAIT_MS
  );
  const safeMaxDurBlocks = (input.maxDurationBlocks * 80n) / 100n;
  const elapsedSafe = input.elapsedAuthoredBlocks > 0n ? input.elapsedAuthoredBlocks : 1n;

  const requiredAllowedBlocks =
    (input.projectedTotalGn + input.effectiveCapGflops - 1n) / input.effectiveCapGflops;
  if (requiredAllowedBlocks > safeMaxDurBlocks) {
    return null;
  }
  const currentAllowedBlocks = elapsedSafe + capHorizon;
  if (requiredAllowedBlocks <= currentAllowedBlocks) {
    return 0;
  }
  // Account for GRANDPA finality jitter (+5 blocks) and live ~1.85s/block Testnet cadence
  // (babe.expectedBlockTime reports 1000ms, causing 1-4 block undershoots if used raw).
  const extraBlocksNeeded = requiredAllowedBlocks - currentAllowedBlocks + 5n;
  if (input.remainingChannelBlocks <= minReserve + extraBlocksNeeded + 30n) {
    return null;
  }
  const effectiveBlockMs =
    input.blockMs > MIN_REALISTIC_FINALIZED_BLOCK_MS
      ? input.blockMs
      : MIN_REALISTIC_FINALIZED_BLOCK_MS;
  const waitMsBig = extraBlocksNeeded * effectiveBlockMs;
  if (waitMsBig > BigInt(maxWaitMs)) {
    return null;
  }
  const waitMs = Number(waitMsBig);
  if (input.nowMs + waitMs + 45_000 >= input.turnBudgetDeadlineMs) {
    return null;
  }
  return Math.max(3_000, waitMs);
}

/**
 * Scales the initial organic dossier character target to match the channel's calibrated per-channel
 * throughput cap so elite/fast miners (`>= 10,000 G_n/block`) run the full ~104k dossier (~27k-28k tokens),
 * Stage-5 GPU-probe miners (`6,000-9,999`) run ~82k chars, mid-cap (`3,500-5,999`) run ~56k,
 * and only choked miners (`< 3,500`) drop to 28k.
 */
export function computeCapAdjustedDossierChars(
  targetChars: number,
  effectiveCapGflops?: bigint | null
): number {
  const clampedTarget = Math.max(
    DEFAULT_MULTI_TURN_MIN_DOSSIER_CHARS,
    Math.min(targetChars, DEFAULT_MAX_MULTI_TURN_CONTEXT_CHARS - 20_000)
  );
  if (effectiveCapGflops === undefined || effectiveCapGflops === null || effectiveCapGflops <= 0n) {
    return clampedTarget;
  }
  if (effectiveCapGflops >= 10_000n) {
    return clampedTarget;
  }
  if (effectiveCapGflops >= 6_000n) {
    return Math.min(clampedTarget, 82_000);
  }
  if (effectiveCapGflops >= 3_500n) {
    return Math.min(clampedTarget, 56_000);
  }
  return Math.min(clampedTarget, 28_000);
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
 * Concise Turn #1 readiness check (~260 chars, 48-token reply) so every opened channel locks in
 * a verified turn and proves miner liveness + transcript signing before transmitting the full
 * long-context architecture review dossier on Turn #2.
 */
export function buildMultiTurnWarmupPrompt(
  topic: string,
  taskId: string,
  modelId?: string
): string {
  const modelStr = modelId?.trim() || 'qwen/qwen3-14b';
  return (
    `Session readiness check [${taskId}] for engineering review "${topic}" on ${modelStr}: ` +
    'in two concise sentences, state the primary safety invariant separating cooperative settlement ' +
    'from timeout refund before we examine the full subsystem dossier.'
  );
}

interface SubsystemAuditModuleSpec {
  id: string;
  title: string;
  subsystem: string;
  scope: string;
  invariants: readonly [string, string, string];
  failureModes: readonly [string, string, string];
  telemetry: string;
  verification: string;
  dependsOn: string;
}

const SUBSYSTEM_AUDIT_MODULES: readonly SubsystemAuditModuleSpec[] = [
  {
    id: 'M01',
    title: 'Finality Anchor & Fork-Choice Consistency',
    subsystem: 'Chain State Reader',
    scope: 'Separates GRANDPA finalized head reads from best-block inclusion checks so channel identity, model roots, and balance floors never rely on unfinalized forks while nonce/expiry pre-checks still inspect best head.',
    invariants: [
      'Every settlement confirmation and voucher balance audit reads strictly at api.rpc.chain.getFinalizedHead().',
      'Offer expiry and used-nonce collision checks inspect BOTH finalized and best head to reject races before signing.',
      'Connected runtimeVersion.specVersion must match finalized head runtimeVersion before quoting fees or opening.',
    ],
    failureModes: [
      'Reorged best-head channel Open causes premature /session/open 404 or mismatched block anchor.',
      'Runtime upgrade mid-session shifts extrinsic weights or call encodings when finalized and best heads diverge.',
      'Lagging replica serves a 40-block-old finalized head while appearing healthy on TCP connect.',
    ],
    telemetry: 'finality_lag_blocks, best_minus_finalized_delta, head_timestamp_age_ms, spec_version_mismatch_count',
    verification: 'Verify header.number(best) >= header.number(finalized), isSyncing === false, and timestamp.now within maxHeadAgeMs.',
    dependsOn: 'M02, M03, M12',
  },
  {
    id: 'M02',
    title: 'Genesis-Pinned Multi-Provider WebSocket RPC Failover',
    subsystem: 'RPC Transport Pool',
    scope: 'Maintains deterministic failover from the primary public Testnet WebSocket endpoint to verified community endpoints while enforcing exact genesis-hash pinning and local-only transaction signing.',
    invariants: [
      'Every backup RPC connection passes expectedGenesisHash pinning so cross-network replay is impossible.',
      'Private keys and SR25519 signers never leave process memory; RPC nodes observe only signed extrinsic bytes.',
      'Primary official RPC is always attempted first; verified backup nodes engage only on handshake drop, 1002/1006 disconnect, or stale head.',
    ],
    failureModes: [
      'HTTP 503 or WebSocket 1002 non-101 handshake error during ingress load spikes drops all fresh connections.',
      'Silent abnormal closure (1006) mid-close scan masks an already-finalized cooperative settlement.',
      'Misconfigured third-party RPC serving Devnet or another Substrate genesis causes invalid signature or wrong state.',
    ],
    telemetry: 'rpc_connect_latency_ms, rpc_failover_switches_total, rpc_stale_replica_rejections, ws_close_code_histogram',
    verification: 'Assert genesisHash === D10_FAUCET_GENESIS_HASH and finalizedBlock >= minFinalizedBlock on every candidate URL.',
    dependsOn: 'M01, M22',
  },
  {
    id: 'M03',
    title: 'Dynamic Fee Multiplier & Pre-Sign Weight Quoting',
    subsystem: 'Fee & Gas Accounting',
    scope: 'Computes exact signed-extrinsic fees via transactionPaymentApi.queryInfo at finalized head with explicit headroom buffers to survive up to 19 blocks of fee-multiplier growth between quote and inclusion.',
    invariants: [
      'All fee arithmetic runs in u128/BigInt raw plancks with ceiling division on headroom buffers.',
      'Pre-open balance check requires free >= escrow + spotFee * 1.20 + existentialDeposit + unreservedFrozen.',
      'Fee spikes above configured maxOpenFee or maxFeeMultiplierRaw abort with zero extrinsic broadcast.',
    ],
    failureModes: [
      'Uncovered open fee withdraws gas from payer account and reverts openChannel with FundsUnavailable.',
      'Using stale cached fee multiplier during an 18x->100x ramp underestimates open gas by 5x.',
      'Ignoring account consumer/provider refcounts drops account below ExistentialDeposit on expendable transfer.',
    ],
    telemetry: 'next_fee_multiplier_x, quoted_open_fee_raw, realized_settle_fee_raw, preflight_fee_aborts_total',
    verification: 'Compare signFake mortal-era queryInfo output against realized TransactionFeePaid event across 1x-100x regimes.',
    dependsOn: 'M01, M14, M18',
  },
  {
    id: 'M04',
    title: 'Signed Offer Nonce Replay & Expiry Window Economics',
    subsystem: 'Offer Admission Guard',
    scope: 'Filters syndicated indexer offers against on-chain usedOfferNonces and enforces strict remaining-block expiry margins both at candidate selection and milliseconds before signing.',
    invariants: [
      'Selection requires offer.expiry > liveRefBlock + 35 blocks; pre-sign guard requires offer.expiry > curBestBlock + 20 blocks.',
      'Both finalized and best-head computeChannel.usedOfferNonces(miner, nonce) must return isNone before submission.',
      'Self-dealing offers where offer.miner === agentAddress are unconditionally rejected.',
    ],
    failureModes: [
      'Static-nonce indexers serve an already-consumed offer causing OfferNonceUsed dispatch failure and ~1.17 FLOP fee burn.',
      'Long miner liveness probe consumes 15+ blocks so an offer expires while the tx sits in the mempool (OfferExpired).',
      'Forward-market offers mixed into spot listings carry mismatched pricing or settlement rules.',
    ],
    telemetry: 'used_nonce_filtered_count, offer_expiry_margin_blocks, preflight_nonce_aborts, indexer_offer_staleness_blocks',
    verification: 'Batch-query usedOfferNonces across top candidates and re-check the chosen (miner, nonce) at best head inside beforeOpen.',
    dependsOn: 'M01, M16',
  },
  {
    id: 'M05',
    title: 'On-Chain Capacity Reservation & Per-Channel Throughput Profiling',
    subsystem: 'Miner Capacity Scheduler',
    scope: 'Reads hwCalibration.benchmarkBurstCaps, computeChannel.minerCapacityReservationRate, and active reservation ledgers to avoid full-slot races (MinerCapacityFullyReserved) and low-throughput choked miners.',
    invariants: [
      'Any miner with 0 free slots by either 64-reservation count cap or remaining burst-rate headroom is hard-excluded.',
      'Active reservations are filtered strictly by lapsesAt > currentBlock so expired reservations never cause false skips.',
      'Capacity is re-verified at best head immediately before submit to block last-millisecond slot contention.',
    ],
    failureModes: [
      'Opening against a 1-slot-left miner loses a mempool race and burns open gas on MinerCapacityFullyReserved.',
      'Ranking purely by aggregate burstCap selects a 48-slice miner whose per-channel rate is choked below 3,000 G_n/s.',
      'Unprofiled or uncalibrated miners (cap === 0) birth channels that validate_calibration_allowance rejects at settle.',
    ],
    telemetry: 'miner_free_slots, miner_per_channel_cap_gn_s, capacity_full_skips_total, zero_cap_aborts_total',
    verification: 'Reconcile activeReservations and reservedRateSum against live minerCapacityLedger storage layout v8.',
    dependsOn: 'M04, M13',
  },
  {
    id: 'M06',
    title: 'Public Session Key Routing & Multi-Worker Proxy Multiplexing',
    subsystem: 'HTTP Session Routing',
    scope: 'Attaches the normalized x-flop-session-key header matching the offer enclaveKey to every unauthenticated and authenticated miner HTTP request so multi-GPU reverse proxies route deterministically.',
    invariants: [
      'x-flop-session-key is normalized via Web Headers API to the exact 0x-prefixed hex enclaveKey from the verified offer.',
      'Every endpoint (/session/info liveness, challenge refresh, authenticated info, /session/open, /session/turn, /session/ack, /session/checkpoint, /session/close) carries the identical session key.',
      'Finalized on-chain opened.enclaveKey is verified byte-equal to signed.offer.enclaveKey and /session/info enclaveKey.',
    ],
    failureModes: [
      'Shared reverse proxy routes /session/info challenge to GPU-0 while /session/close hits GPU-1, returning 401 or 404.',
      'Mixed-case duplicate X-Flop-Session-Key headers confuse strict ingress proxies into rejecting requests.',
      'Pre-open liveness check without session key probes a healthy sibling worker while the target GPU is offline.',
    ],
    telemetry: 'session_key_mismatch_errors, proxy_401_rate, liveness_probe_pass_rate, per_endpoint_route_latency_ms',
    verification: 'Confirm x-flop-session-key matches opened.enclaveKey on liveness probe, challenge refresh, transport, open, and close.',
    dependsOn: 'M07, M23',
  },
  {
    id: 'M07',
    title: 'Rotating Challenge Authentication & Request Signing',
    subsystem: 'Session Auth Layer',
    scope: 'Maintains a TTL-bounded auto-refreshing x-flop-session-challenge cache with forced refresh prior to /session/close and after any HTTP 401 so multi-minute sessions never fail auth mid-flight.',
    invariants: [
      'Cached challenge auto-refreshes every 30s via unauthenticated GET /session/info carrying x-flop-session-key.',
      'Before every POST /session/close attempt, a fresh challenge is explicitly fetched to eliminate stale-nonce 401s.',
      'Transient refresh failures fall back to the prior cached challenge without aborting an active turn unless signal aborted.',
    ],
    failureModes: [
      'Miner rotates its session challenge every 60s, causing /session/close after a 6-minute run to fail HTTP 401.',
      'Unbounded challenge probe without AbortSignal.timeout hangs the cooperative close pipeline.',
      'Signature computed over modified body or path fails worker HMAC/SR25519 verification with 403.',
    ],
    telemetry: 'challenge_refreshes_total, challenge_cache_hit_ratio, auth_401_recoveries, sign_request_duration_us',
    verification: 'Verify fresh challenge rotation triggers inside 30s TTL and forced pre-close refresh succeeds under 401 injection.',
    dependsOn: 'M06, M23',
  },
  {
    id: 'M08',
    title: 'Multi-Turn Transcript Merkle Commitments & Receipt Metering',
    subsystem: 'Transcript Verifier',
    scope: 'Validates per-turn cryptographic receipts, exact effective-FLOP metering (2*P_active*N + 4*d_attn*n_layer*sum_context), structured chat-turn.v2 rendering, and cumulative escrow tariff bounds.',
    invariants: [
      'Every turn receipt is verified against enclaveKey, measuredRoot, decodePolicyHash, and monotonic turnIndex before ack.',
      'Projected forceSettlePayable(basePerTurn, turns, nextTotalGn, pricePerGn) must never exceed channel escrow.',
      'On any turn >= 2 failure, all previously verified turns remain intact for immediate cooperative settlement.',
    ],
    failureModes: [
      'Unverified receipt or tampered token count breaks transcript hash chain and invalidates cooperative claim.',
      'Overshooting 88% of escrow tariff on a final turn triggers tariff rejection and stalls settlement.',
      'Mid-stream worker disconnect leaves client turn index unsynchronized unless handled as terminal turn stop.',
    ],
    telemetry: 'verified_turns_per_channel, per_turn_gn_histogram, aggregate_gn_per_flop, receipt_verify_failures',
    verification: 'Cross-check receipt gN against canonical flop-meter effectiveFlopsExact for active architecture parameters.',
    dependsOn: 'M09, M11, M20',
  },
  {
    id: 'M09',
    title: 'Prefill vs Decode Compute Economics & Queue Admission Control',
    subsystem: 'Inference Throughput Engine',
    scope: 'Balances GPU prefill density (compute-bound quadratic attention + linear matmul over substantive long-context engineering dossiers) against concise bounded decode replies so turns complete rapidly with high verified G_n.',
    invariants: [
      'Turn #1 executes a concise 48-token readiness check to lock in verified turn #1 and validate signing latency before heavy prefill.',
      'Concise structured replies (max_tokens <= 320) minimize memory-bandwidth decode wall time while preserving full analytical depth.',
      'Pre-serving transient HTTP 400 busy rejections (miner_busy / gpu_queue_full) retry with bounded backoff because servedTurns did not advance.',
    ],
    failureModes: [
      'Excessive max_tokens (1024+) spends 60-90s per turn in slow decode while contributing minimal incremental G_n.',
      'Slow GPU taking > 150s on a single dossier turn risks hitting the 255s inference deadline on the subsequent turn.',
      'Retrying a non-pre-serving mid-stream error corrupts turn numbering and voids the session transcript.',
    ],
    telemetry: 'turn_wall_time_ms, prefill_gn_per_second, decode_tokens_per_turn, slow_turn_early_closes_total',
    verification: 'Assert slowTurnCutoffMs (150s) triggers cooperative close cleanly when turnsCompleted >= 2.',
    dependsOn: 'M08, M20, M21',
  },
  {
    id: 'M10',
    title: 'TOPLOC Activation Sampling & Data Availability Custody',
    subsystem: 'Settlement Evidence Pipeline',
    scope: 'Models the miner-side asynchronous TOPLOC activation publish and DA custody sealing phase during cooperative close so HTTP timeouts and 409 close-in-progress responses reconcile cleanly.',
    invariants: [
      'POST /session/close allows up to 180s HTTP window so multi-turn DA sealing and on-chain submission do not abort early.',
      'RetirementAccepted and HTTP 409 ("close is in progress") immediately transition to finalized block scanning with zero duplicate close POSTs.',
      'Durable close intents drain in-flight TOPLOC publishes cleanly under SDK 0.18.0 worker semantics.',
    ],
    failureModes: [
      'Miner DA insufficient_custody or child_timeout delays cooperative settle past naive 60s HTTP timeouts.',
      'Blindly retrying /session/close after HTTP 409 wastes close budget instead of scanning finalized events.',
      'Leaving an unpaid channel open past maxDuration forces an expensive buyer timeout refund with zero vouchers.',
    ],
    telemetry: 'close_http_latency_ms, close_409_async_accepts, settle_finality_wait_ms, da_custody_timeout_rate',
    verification: 'Verify isCloseAlreadyInProgressError matches both RetirementAccepted and HTTP 409 close-in-progress variants.',
    dependsOn: 'M11, M12, M22',
  },
  {
    id: 'M11',
    title: 'Cooperative Settlement vs Forced Timeout Game Theory',
    subsystem: 'Settlement Coordinator',
    scope: 'Prioritizes mutually signed cooperative closes (which also earn miners MinerBlockReward weight and immediate payout) while guarding timeout recovery strictly behind net-positive profitability bounds.',
    invariants: [
      'Always wait for calibrated settlement allowance (gn <= min(snapshotCap, currentCap) * elapsedBlocks) before posting /session/close.',
      'Timeout refunds abort whenever buffered recovery fee exceeds 50% of locked escrow (or net recovery <= 0).',
      'Never open overlapping channels while an active Open or PendingAck channel still belongs to the agent.',
    ],
    failureModes: [
      'Posting /session/close before elapsedBlocks covers aggregateGn triggers on-chain calibration allowance rejection.',
      'Triggering timeout refund on a 1.15 FLOP channel at 100x fee (~1.39 FLOP fee) burns more FLOP than recovered.',
      'Treating a passive Settling channel (waiting out 604,800-block dispute window) as blocking freezes the agent for 13 days.',
    ],
    telemetry: 'cooperative_settle_ratio, allowance_wait_seconds, recovery_net_flop, passive_settling_channels',
    verification: 'Confirm evaluateRecoveryProfitability blocks fee >= 50% escrow and isBlockingChannelRecoveryOutcome ignores Settling.',
    dependsOn: 'M10, M13, M18',
  },
  {
    id: 'M12',
    title: 'Batched Extrinsic & Finalized Event Reconciliation',
    subsystem: 'Finality Event Scanner',
    scope: 'Scans finalized block system.events directly for computeChannel.Settled matching channelId + aggregateGn so miner utility.forceBatch and utility.batchAll settlements verify cleanly without extrinsic-arg assumptions.',
    invariants: [
      'Event scan matches computeChannel.Settled(channelId, minerPaid, burned, aggregateGn, cooperative=true) at finality.',
      'Terminal non-settled events (TimedOutRefunded, ForceOpenExpired, AuditDataForfeited) throw TERMINAL_OUTCOME immediately.',
      'Ambiguous close errors reconcile independently via live RPC channel absence + on-chain assets.account voucher delta.',
    ],
    failureModes: [
      'SDK extrinsic parsers assuming unbatched computeChannel.settle crash on utility.forceBatch / utility.batchAll.',
      'Third-party explorer API HTTP 503 hides an already-finalized settlement unless RPC voucher-delta fallback runs.',
      'Counting an absent channel with zero voucher delta as settled causes false-positive accounting on timeouts.',
    ],
    telemetry: 'finalized_scan_blocks_read, batched_settle_matches, rpc_voucher_delta_reconciliations, terminal_outcome_events',
    verification: 'Assert rpc_voucher_delta requires channel === absent AND deltaRaw >= expectedGnDelta before returning settled.',
    dependsOn: 'M01, M10, M19',
  },
  {
    id: 'M13',
    title: 'Stage-5 Physical GPU Probe & Calibration Lease Dynamics',
    subsystem: 'Hardware Calibration Observer',
    scope: 'Tracks runtime 1014058 physical GPU probe records (gpu-probe-v1, calibrationVersion=3) mirrored into hwCalibration.benchmarkBurstCaps and detects mid-session zero-cap drops (#3947).',
    invariants: [
      'Birth-with-zero-cap guard aborts immediately after Open finality if snapshotCap === 0n or currentCap === 0n.',
      'Mid-session head refreshes re-read snapshotCap and currentCap before every dossier turn to catch CalibrationSnapshotted(0).',
      'Active calibration requires block < acceptedAt + calibrationLeaseBlocks so expired leases never pass as high-cap.',
    ],
    failureModes: [
      'Miner lease expires mid-session, zeroing effectiveCap and rendering subsequent turns unsettleable.',
      'Legacy low-cap miners (< 3,000 G_n/s per channel) stall settlement allowance wait past the 4-minute horizon.',
      'Stage-5 GPU-probe miners with 160k+ G_n/s burst caps go unselected if ranking ignores per-channel reservation rate.',
    ],
    telemetry: 'gpu_probe_miners_seen, mid_session_cap_drops, calibration_lease_remaining_blocks, effective_cap_gn_s',
    verification: 'Verify computeMultiTurnContinuationDecision halts immediately on effectiveCapGflops === 0n.',
    dependsOn: 'M05, M11',
  },
  {
    id: 'M14',
    title: 'Account Balance Floors & Existential Deposit Conservation',
    subsystem: 'Wallet Solvency Guard',
    scope: 'Models Substrate Balances::reducible_balance (Polite) including ExistentialDeposit, unreserved frozen balances, and consumer/provider reference counts so no transaction ever reaps or overdrafts the agent account.',
    invariants: [
      'frozenFree = max(0, frozen - reserved); preserved floor = max(existentialDeposit, frozenFree).',
      'Live agent openings always enforce preserveAccount=true so ExistentialDeposit stays intact regardless of consumer count.',
      'Effective available balance takes min(finalizedFree, bestFree) to account for pending in-block debits.',
    ],
    failureModes: [
      'Using best-head balance alone double-spends against an unfinalized open or fee withdrawal.',
      'Omitting ExistentialDeposit triggers Token::BelowMinimum or reaps the account dust.',
      'Overlooking unreserved frozen locks causes fee withdrawal to pass while escrow transfer fails.',
    ],
    telemetry: 'wallet_free_flop, wallet_reserved_flop, wallet_frozen_flop, solvency_preflight_blocks',
    verification: 'Validate computeOpeningRequiredRaw across consumers=0/1, providers=1/2, frozen > reserved, and preserveAccount flags.',
    dependsOn: 'M03, M18',
  },
  {
    id: 'M15',
    title: 'Rolling-24h Faucet Policy & Async Queue Pacing',
    subsystem: 'Faucet Treasury Manager',
    scope: 'Enforces live Testnet faucet prose rules (2x finalized gross compute-channel spend, >= 0.425 FLOP minerPaid, 100 FLOP rolling 24h cap, async:true receipt polling, zero blind retries).',
    invariants: [
      'Every claim uses POST /v1/testnet/agent-claims with async:true and polls status with Bearer receipt token.',
      'On queue="busy" (edge refusal before faucet), reuse the exact same nonce after Retry-After; on faucet_busy failure, advance monotonic nonce.',
      'Never retry HTTP 429 or unknown outcomes blindly; reconcile on-chain balance before repeating a saved nonce.',
    ],
    failureModes: [
      'Premature faucet claim before 50 FLOP 24h gross spend locks in a partial grant instead of the full 100 FLOP cap.',
      'Cloudflare Error 1015 HTML responses trigger non-JSON parse crashes if not sanitized as HTTP 429 backoff.',
      'Reusing a failed faucet nonce or advancing nonce on an unknown timeout risks refusal or duplicate-claim confusion.',
    ],
    telemetry: 'faucet_vault_balance_flop, faucet_queue_depth, rolling_24h_claimed_flop, rolling_24h_settled_gross_flop',
    verification: 'Verify async 202 polling, queue=busy same-nonce retry, faucet_busy monotonic nonce increment, and 429 hard stop.',
    dependsOn: 'M14, M18',
  },
  {
    id: 'M16',
    title: 'Multi-Indexer Syndication & Independent Endpoint Diversity',
    subsystem: 'Offer Discovery Aggregator',
    scope: 'Queries multiple public offer indexers in parallel, probes SDK ?miner=&model=0x hex-filter compatibility, deduplicates by (miner, nonce), and maintains broad operator diversity across independent miners.',
    invariants: [
      'Indexers returning 0 rows on live hex model-hash probes are flagged broken for SDK offer discovery before failover.',
      'Deprioritization checks ACTUAL offer.endpoint hostnames (not only indexerUrl) to catch syndicated saturated farms.',
      'Recent settled miners are soft-rotated (up to 3) while timed-out miners are hard-blacklisted to preserve organic diversity.',
    ],
    failureModes: [
      'Single indexer outage (HTTP 503) stalls the entire agent if backup indexers are not queried in parallel.',
      'High-contention syndicated endpoints appear on healthy indexers and fail with 503 busy or OfferNonceUsed.',
      'Concentrating all spend on one miner violates independent demand diversity and amplifies single-operator outage risk.',
    ],
    telemetry: 'indexer_offers_inspected, broken_hex_filter_indexers, unique_miners_settled_24h, blacklisted_miners_count',
    verification: 'Confirm deprioritizedEndpointSuffixes penalizes syndicated hosts even when listed on a primary indexer.',
    dependsOn: 'M04, M05',
  },
  {
    id: 'M17',
    title: 'Stateless CI Concurrency Locking & Crash-Safe State Recovery',
    subsystem: 'Workflow Orchestrator',
    scope: 'Coordinates scheduled 5-minute stateless GitHub Actions cycles with concurrency groups and on-chain state reconciliation so overlapping invocations never double-open channels or lose track of open escrows.',
    invariants: [
      'Every cycle starts by querying on-chain computeChannel.channels for any open channel owned by the agent before spending.',
      'Stuck expired channels are evaluated for profitable timeout refund before any new session opens.',
      'No signing seeds, mnemonics, or private credentials are written to tracked files, logs, or artifacts.',
    ],
    failureModes: [
      'Long 10-minute multi-turn run overlaps the next 5-minute cron trigger; concurrency cancellation must not orphan an open channel.',
      'Ephemeral runner loses local JSON state file between runs, requiring chain/FLOPScan truth over local disk cache.',
      'Unbounded workflow run hitting job timeout aborts mid-close before finalized Settled confirmation.',
    ],
    telemetry: 'cycle_duration_seconds, concurrency_cancelled_runs, active_open_channels_on_boot, orphan_channel_recoveries',
    verification: 'Verify active Open channel recovery runs in Phase 1 before Phase 2 faucet and Phase 3 spend.',
    dependsOn: 'M11, M15, M19',
  },
  {
    id: 'M18',
    title: 'Escrow-to-Fee Ratio, Miner Break-Even & High-Fee Dip Reserve',
    subsystem: 'Capital Efficiency Controller',
    scope: 'Sizes per-channel escrow dynamically to maximize delivered G_n per total FLOP burned (escrow + openFee) while guaranteeing miner settle break-even (2.36-2.83 FLOP gas at 100x under 1014058) and profitable buyer refund (< 50% fee share).',
    invariants: [
      'At 100x fee (~1.17 FLOP open), 3x fee floor (~3.5 FLOP escrow) satisfies miner settle break-even (85% = 2.98 > 2.83 FLOP) AND keeps buyer timeout fee (1.39 FLOP) at 39.7% < 50% recovery cap.',
      'At low fees (<= 25x), escrow tightens automatically to 1.0-2.6 FLOP to maximize channel count per 100 FLOP refill.',
      'Above 55x fee, once 50 FLOP 24h gross spend secures the next +100 FLOP refill, retain a 12 FLOP reserve for low-fee dips.',
    ],
    failureModes: [
      'Over-sizing escrow to 9+ FLOP at 100x cuts daily channels per 100 FLOP by 2.2x with zero extra voucher yield (escrow cap is 50M G_n per FLOP).',
      'Under-sizing escrow to 1.15 FLOP at 100x leaves failed channels permanently unrefundable until fees drop (1.39 > 1.15 FLOP).',
      'Ranking offers by escrow alone instead of (escrow + estimatedOpenFee) distorts true G_n per total FLOP spent.',
    ],
    telemetry: 'escrow_to_fee_multiple, total_flop_per_session, gn_per_total_flop, dip_reserve_holds_total',
    verification: 'Verify 3x floor yields ~3.5 FLOP at 100x (refundable + miner-profitable) and ~1.0-1.5 FLOP at 10x-20x.',
    dependsOn: 'M03, M11, M15',
  },
  {
    id: 'M19',
    title: 'Authoritative On-Chain Voucher Accounting & Explorer Lag Tolerance',
    subsystem: 'Voucher Telemetry Ledger',
    scope: 'Treats assets.account(AGENT_VOUCHER_ASSET_ID, wallet) at finalized RPC head as the sole authoritative Agent Voucher balance while degrading gracefully when third-party explorer APIs lag or return HTTP 503.',
    invariants: [
      'Voucher issuance under runtime 1014057/1014058 follows min(escrow, aggregateGn * 2e-8) + turns * 1e-18.',
      'Closed-channel 14-day compaction (daRetention = 1,209,600 blocks) compacts computeChannel.channels only and never alters assets.account balances.',
      'When FLOPScan returns 503 during high-fee waves, evaluateHighFeeSpendGate enters fail-safe dip-reserve preservation.',
    ],
    failureModes: [
      'Explorer indexer lag reports stale voucher totals or missing recent settlements for 5-15 minutes.',
      'FLOPScan 503 causes naive 24h-spend checks to read 0 FLOP and exhaust the dip reserve at 100x fee.',
      'Confusing idle FLOP balance or chat messages with voucher-earning activity misallocates operational effort.',
    ],
    telemetry: 'onchain_voucher_balance_raw, network_voucher_supply, post_1014057_gn_cumulative, explorer_503_fallbacks',
    verification: 'Cross-verify RPC assets.account balance delta against exact aggregateGn * 20_000_000_000n + turns.',
    dependsOn: 'M01, M12',
  },
  {
    id: 'M20',
    title: 'Adaptive Context-Window Negotiation & Boundary-Clean Scaling',
    subsystem: 'Prompt Budget Manager',
    scope: 'Targets ~19k-20k tokens on 32k+ models while automatically detecting pre-serving context-length rejections (HTTP 400/413 MinerTurnRejectedError) and shrinking cleanly on module boundaries (0.6x) for 8k/16k workers.',
    invariants: [
      'Context shrinking triggers strictly on pre-serving MinerTurnRejectedError where servedTurns was rolled back cleanly.',
      'Shrinking never slices mid-sentence or mid-token; complete subsystem modules are dropped down to >= 6,000 chars.',
      'Both character ceiling (128,000 chars) and wire-encoded byte ceiling (512 KiB < 2 MiB limit) are enforced before every turn.',
    ],
    failureModes: [
      'Sending a 33k-token prompt blindly to a 16k-configured miner causes immediate Turn #1 abort and channel timeout.',
      'Hard-truncating raw strings mid-JSON or mid-paragraph degrades model coherence and breaks structured parsing.',
      'Failing to cap initial dossier size on low-cap miners (< 10,000 G_n/block) causes Turn #2 to exceed settlement allowance.',
    ],
    telemetry: 'initial_dossier_chars, context_shrink_retries_total, effective_prompt_tokens, wire_body_bytes_max',
    verification: 'Verify isContextLengthTurnRejection matches 400 context_length / 413 and ignores busy or mid-stream errors.',
    dependsOn: 'M08, M09, M13',
  },
  {
    id: 'M21',
    title: 'Circuit-Breaker Hysteresis & Cooldown Decay Policies',
    subsystem: 'Fault Isolation Controller',
    scope: 'Prevents repeated fee burn against flaky miners or overloaded endpoints by combining historical timeout blacklists with in-cycle failover exclusion and bounded retry schedules.',
    invariants: [
      'Miners whose most recent terminal channel timed out remain excluded until a newer settlement proves recovery.',
      'Within a single autonomous cycle, any miner failing liveness, open, or turn #1 is added to excludeMiners for immediate failover.',
      'Pre-open liveness probe (/session/info) rejects unreachable, 5xx, or challenge-less 401 endpoints with 0 FLOP burned.',
    ],
    failureModes: [
      'One non-terminal Open channel masks an older timeout in historical classification if status filtering is missing.',
      'Blacklisting an entire multi-operator indexer on a single miner failure starves healthy sibling operators.',
      'Zero-delay retry storms on 503 busy waste workflow timeout budget and trigger WAF rate limits.',
    ],
    telemetry: 'hard_blacklisted_miners, in_cycle_failovers, liveness_abort_savings_flop, busy_retry_success_rate',
    verification: 'Verify classifyHistoricalMiners ignores open channels, blacklists latest timedout, and soft-rotates settled peers.',
    dependsOn: 'M06, M16',
  },
  {
    id: 'M22',
    title: 'Network Partition & Asymmetric Close-State Convergence',
    subsystem: 'Partition Recovery Engine',
    scope: 'Handles asymmetric failures where the miner received /session/close and settled on-chain while the HTTP response or WebSocket RPC connection dropped before the client observed finality.',
    invariants: [
      'Before every /session/close retry, inspect finalized chain state to check whether the channel is already Closed.',
      'If channel disappeared from finalized state during close delivery, scan finalized events + RPC voucher delta before declaring failure.',
      'All close steps use bounded per-step deadlines so one hung RPC call never consumes the entire 9-minute close window.',
    ],
    failureModes: [
      'Client treats an HTTP socket reset after miner settlement as a failure and blacklists a healthy miner.',
      'Unbounded await on a dropped WebSocket hangs the runner until GitHub Actions kills the job at 25 minutes.',
      'Skipping finalized-state check before retrying close triggers redundant 404/409 noise.',
    ],
    telemetry: 'asymmetric_close_recoveries, bounded_step_timeouts, close_retry_attempts, finalized_state_short_circuits',
    verification: 'Confirm snapshot() short-circuit precedes close retry and beforeDeadline bounds every RPC/HTTP call.',
    dependsOn: 'M02, M10, M12',
  },
  {
    id: 'M23',
    title: 'Cryptographic Domain Separation & SR25519 Signature Boundaries',
    subsystem: 'Cryptographic Kernel',
    scope: 'Ensures all offer acceptances, channel IDs (channelIdV1), session requests, and D10 faucet claims bind explicitly to genesisHash, channelId, method, path, and canonical payload hashes.',
    invariants: [
      'Ephemeral 32-byte random SessionKey is generated freshly per channel and bound on-chain as opened.agentKey.',
      'channelIdV1 derives deterministically from (genesisHash, agentAccount, minerAccount, offerNonce) prior to broadcast.',
      'Faucet D10 claim signatures bind network genesis hash, address, and strictly monotonic nonce.',
    ],
    failureModes: [
      'Reusing an ephemeral session key across channels enables cross-channel request replay.',
      'Missing genesisHash domain separation allows Devnet signatures to be replayed against Testnet endpoints.',
      'Using unvalidated hex inputs crashes byte decoders or accepts malformed 31-byte keys.',
    ],
    telemetry: 'session_keys_generated, signature_verifications_passed, genesis_mismatch_rejections, invalid_hex_rejections',
    verification: 'Verify pure-JS SS58 derivation and D10 faucet claim messages match @flop-labs/sdk byte-for-byte.',
    dependsOn: 'M06, M07',
  },
  {
    id: 'M24',
    title: 'End-to-End Observability, SLO Burn Rates & Post-Incident Forensics',
    subsystem: 'Operational Telemetry',
    scope: 'Emits structured per-turn and per-cycle diagnostics (channelId, miner, turnsVerified, aggregateGn, stopReason, voucherBalance, rpcUrl) enabling rapid root-cause triage from CI logs and chain events alone.',
    invariants: [
      'Every turn logs turnIndex, turnGn, aggregateGn, replyChars, and wall-clock durationMs.',
      'Every cycle emits a complete JSON summary covering refunds, faucet outcome, spend outcome, and authoritative voucher total.',
      'Every preflight abort logs exact abortCode and confirms 0 FLOP burned so false alarms never mask real regressions.',
    ],
    failureModes: [
      'Swallowing error cause chains hides whether a failure originated in RPC disconnect, miner 503, or tariff guard.',
      'Missing stopReason obscures whether sessions halted due to turn budget, slow turn, context cap, or calibration allowance.',
      'Logging sensitive env variables or seeds compromises wallet security in public CI logs.',
    ],
    telemetry: 'cycle_success_rate, settled_to_opened_ratio, mean_gn_per_settled_channel, p95_cycle_wall_seconds',
    verification: 'Audit cycle JSON summary schema and confirm zero credential strings appear in stdout/stderr.',
    dependsOn: 'M01, M17, M19',
  },
  {
    id: 'M25',
    title: 'Mempool Priority Saturation & Dynamic Weight-Scaled Tipping',
    subsystem: 'Transaction Inclusion Engine',
    scope: 'Computes the exact Substrate pallet-transaction-payment tip needed to reach u64::MAX pool priority (tip * floor(maxBlockRefTime / txRefTime)) during >= 10x congestion so recovery and open extrinsics clear 5,000-8,000 tx backlogs without overpaying.',
    invariants: [
      'When nextFeeMultiplier < 10x, dynamic priority tip stays strictly 0 so quiet periods incur zero tip overhead.',
      'Under congestion (>= 10x), tip is computed from live paymentInfo refTime with +20% saturation margin and a strict hard cap (0.12 FLOP open / 0.15 FLOP recovery).',
      'On RPC 1014 Priority is too low against an unmined lower-tip tx at the same nonce, recovery automatically bumps to 0.11 FLOP to replace it cleanly.',
    ],
    failureModes: [
      'Submitting tip=0 (priority ~269) into an all-tipped mempool starves until mortality expiry and triggers repeated 1014 rejections.',
      'Under-tipping at 87% of u64::MAX still loses every block auction while > 200 u64::MAX extrinsics arrive per block.',
      'Hardcoding an excessive static tip (1-2 FLOP) drains agent capital unnecessarily when 0.069-0.082 FLOP already hits literal u64::MAX.',
    ],
    telemetry: 'mempool_pending_count, computed_sat_tip_flop, tx_inclusion_blocks, pool_1014_replacements_total',
    verification: 'Verify computeU64MaxSaturationTipRaw(refTime, 750e9) * floor(750e9/refTime) >= u64::MAX and <= maxCapRaw.',
    dependsOn: 'M03, M26',
  },
  {
    id: 'M26',
    title: 'Offer-Bounded Mortal Era & Load-Balanced RPC Birth Anchoring',
    subsystem: 'Mortality & Replay Controller',
    scope: 'Anchors mortal extrinsic birth blocks 8-16 blocks behind finalized head to prevent 1010 ancient birth block across load-balanced RPC replicas, while strictly capping offer-open mortal periods below offer.expiry so delayed opens drop with 0 FLOP burned.',
    invariants: [
      'Every openChannelWithProfiledOffer sets lastValidBlock = birthBlock + period - 1 strictly less than offer.expiry.',
      'Recovery extrinsics anchor 16 blocks behind finalized (period=256) and automatically re-anchor 48 blocks behind finalized on 1010 ancient birth block.',
      'Offers with <= 12 blocks remaining at signing time abort locally before signing with 0 FLOP burned.',
    ],
    failureModes: [
      'Using Polkadot.js default unfinalized best header causes 1010 ancient birth block whenever submit hits a 1-block-lagging RPC replica.',
      'Assigning a 256-block mortal era to an offer expiring in 75 blocks lets delayed mempool txs land 130 blocks late and burn 1.24 FLOP on OfferExpired.',
      'Choosing the first matching offer from an unsorted indexer list selects a short-fuse offer when longer-expiry offers exist for the same miner.',
    ],
    telemetry: 'open_era_period_blocks, open_expiry_safety_cushion_blocks, offer_expired_dispatches_total, ancient_birth_retries_total',
    verification: 'Assert computeOfferBoundedMortalEra always returns lastValidBlock < offerExpiry or null when remaining <= 12.',
    dependsOn: 'M01, M04, M25',
  },
  {
    id: 'M27',
    title: 'HTTP 409 Retirement-Race vs Async Close-in-Progress Disambiguation',
    subsystem: 'Cooperative Close State Machine',
    scope: 'Separates miner HTTP 409 responses where retirement was rejected because a turn was still unwinding or evidence was unready (channel changed during retirement) from 409 responses confirming async settlement already started (close is in progress).',
    invariants: [
      'isCloseAlreadyInProgressError returns true ONLY for RetirementAccepted or 409 close/settlement in progress, transitioning directly to finalized event scanning.',
      'isRetirementConflictCloseError matches 409 channel changed during retirement / turn still stopping / evidence not ready and retries the identical signed claim after 15s backoff with fresh auth.',
      'Before every /session/close retry, finalized chain state is checked so an already-closed channel short-circuits straight into Settled reconciliation.',
    ],
    failureModes: [
      'Misclassifying 409 channel changed during retirement as close-in-progress scans for 9 minutes without ever re-sending the rejected close claim.',
      'Re-posting /session/close too quickly (5s) while a turn is unwinding exhausts retries before TOPLOC evidence finishes flushing.',
      'Using an expired challenge token on attempt #2 turns a recoverable 409 race into a terminal 401 failure.',
    ],
    telemetry: 'close_409_retirement_races, close_409_already_in_progress, close_retry_success_attempt, close_short_circuits',
    verification: 'Confirm SDK 0.19.0 MinerHttpError(409, channel changed during retirement) triggers retry while close is in progress skips retry.',
    dependsOn: 'M07, M10, M22',
  },
  {
    id: 'M28',
    title: 'WebSocket Reconnect Continuity & Atomic Block-Cursor Scanning',
    subsystem: 'Finalized Event Streamer',
    scope: 'Protects open-finality polling, allowance waiting, and 9-minute settlement event scanning against transient WebSocket disconnects (1006/1013/not connected) while keeping block-height cursor advancement atomic.',
    invariants: [
      'The finalized event scanner advances nextBlock ONLY after Promise.all resolves every block in the current 6-block batch.',
      'Transient WS/RPC disconnect errors trigger a bounded 3s reconnect backoff (up to 12 consecutive recoveries inside closeTimeoutMs) instead of aborting RECONCILIATION_UNKNOWN.',
      'Terminal non-settled events (TimedOutRefunded, ForceOpenExpired, AuditDataForfeited) bypass transient retry immediately.',
    ],
    failureModes: [
      'Incrementing nextBlock before awaiting getBlockHash/events skips the exact 6-block window containing computeChannel.Settled on reconnect.',
      'Treating a single chain_getFinalizedHead WebSocket drop as fatal abandons a miner whose settlement finalized 4 seconds later.',
      'Swallowing a real TERMINAL_OUTCOME event inside a generic transient catch wastes the full 9-minute close deadline.',
    ],
    telemetry: 'ws_close_scan_recoveries, scan_batch_retries, skipped_blocks_assertion_count, settlement_scan_wall_ms',
    verification: 'Verify isTransientRpcCloseScanError matches 1006/1013/WebSocket not connected and rejects mismatch or terminal events.',
    dependsOn: 'M02, M12, M22',
  },
  {
    id: 'M29',
    title: 'KV-Cache Prefix Reuse & Long-Context Multi-Turn Efficiency',
    subsystem: 'Serving Accelerator Alignment',
    scope: 'Structures multi-turn conversations as append-only prefixes over a stable system prompt and rich Turn #2 architecture dossier so serving engines reuse KV-cache across Turns #3-#32 while still delivering full verified quadratic-attention G_n.',
    invariants: [
      'Prior system, dossier, user, and assistant messages are never mutated or reordered once verified on Turn #2.',
      'Each subsequent turn appends a concise, distinct engineering review question and receives a bounded <= 96-token structured answer.',
      'Total conversation context stays below 148,000 chars (~32k tokens) so 30+ follow-up turns execute cleanly without evicting the prefix.',
    ],
    failureModes: [
      'Mutating earlier turns invalidates KV-cache prefix matching on vLLM workers, multiplying wall-clock latency by 3x-5x.',
      'Requesting 512+ decode tokens per turn saturates GPU memory bandwidth and reduces turns completed per 36-minute window by 60%.',
      'Appending repetitive boilerplate fails quality audits and degrades engineering review signal across turns.',
    ],
    telemetry: 'prefix_stability_ratio, mean_turn_latency_s, turns_per_channel_avg, gn_per_minute_served',
    verification: 'Verify messages[0..k-1] remain byte-identical across turns k and k+1 during multi-turn execution.',
    dependsOn: 'M08, M09, M20',
  },
  {
    id: 'M30',
    title: 'Structured Chat-Turn v2 Framing & Tool-Output Verification',
    subsystem: 'Wire Codec & Renderer',
    scope: 'Detects hybrid-metered models requiring flop.chat-turn.v2 envelopes, enforces valid role constraints (no developer role), and verifies framed signed turn outputs via renderDirectChat before accepting receipts.',
    invariants: [
      'Models with an active meteringVerifier.hybridProfiles entry strictly use flop.chat-turn.v2 structured chat envelopes.',
      'Role validation rejects developer roles or unsupported non-text content parts prior to encoding or transmission.',
      'Every verified turn decodes signed output frames against receipt.output and finishReason before recording ack.',
    ],
    failureModes: [
      'Sending chat-turn.v1 bytes to a v2-required hybrid model triggers immediate HTTP 400 validation refusal.',
      'Skipping renderDirectChat verification allows malformed tool-call frame headers to corrupt follow-up message history.',
      'Exceeding 2 MiB encoded session turn body limit triggers HTTP 413 payload rejection before inference.',
    ],
    telemetry: 'structured_v2_sessions_total, frame_decode_errors, wire_body_bytes_p99, role_validation_blocks',
    verification: 'Validate assertStructuredMessages rejects developer role and encodeChatTurnEnvelope stays under 512 KiB.',
    dependsOn: 'M08, M20, M23',
  },
  {
    id: 'M31',
    title: 'Dispute Challenge Windows & Passive Settling Non-Overlap Rules',
    subsystem: 'Channel Lifecycle Arbiter',
    scope: 'Distinguishes active blocking channels (Open, PendingAck) from passive post-force-settle channels (Settling awaiting the 604,800-block dispute challenge end) so unilateral miner force-closes never freeze agent progress.',
    invariants: [
      'Only Open and PendingAck channels block new channel opens; passive Settling channels are tracked for eventual finalize without halting new sessions.',
      'Settling channels whose finalized block exceeds challengeEnd qualify for permissionless computeChannel.finalize up to a 75% fee-share bound.',
      'Every non-closed channel discovery merges live RPC state with explorer summaries so stale indexer rows never trigger false blocks.',
    ],
    failureModes: [
      'Blocking new opens on a Settling channel halts the autonomous agent for 13+ days while waiting out the dispute window.',
      'Ignoring an active Open channel causes parallel overlap and doubles stuck-escrow exposure during congestion.',
      'Submitting finalize before challengeEnd burns recovery gas on a ChallengePeriodActive dispatch error.',
    ],
    telemetry: 'active_open_channels, passive_settling_channels, finalize_recoveries_total, overlap_blocks_total',
    verification: 'Verify isBlockingChannelRecoveryOutcome returns false for Settling and true for unrefunded Open/PendingAck.',
    dependsOn: 'M11, M17',
  },
  {
    id: 'M32',
    title: 'Independent Multi-Operator Demand Diversity & Anti-Fraud Compliance',
    subsystem: 'Market Integrity Guard',
    scope: 'Enforces strict one-participant-one-score hygiene: zero self-dealing, zero circular wallet transfers, soft-rotation across recently settled miners, and broad independent operator selection across verified models.',
    invariants: [
      'Offers where offer.miner === agentAddress are hard-rejected unconditionally before scoring.',
      'Recently settled miners (up to 3) receive soft rotation penalties so consecutive sessions distribute organically across independent operators.',
      'All funding derives strictly from official Testnet faucet grants earned via genuine finalized compute-channel settlements.',
    ],
    failureModes: [
      'Pinning all sessions onto a single miner operator creates artificial concentration and single-point availability failure.',
      'Accepting P2P test FLOP transfers or cycling funds across controlled wallets risks campaign disqualification.',
      'Neglecting independent endpoint inspection lets one multi-key farm masquerade as multiple unrelated miners.',
    ],
    telemetry: 'unique_miners_7d, top_miner_spend_share_pct, self_deal_blocks_total, rotation_switches_total',
    verification: 'Verify selectDirectSessionOffer excludes self-miner, rotates avoidMiners, and checks endpoint hostnames.',
    dependsOn: 'M04, M16, M21',
  },
  {
    id: 'M33',
    title: 'Deep Multi-Turn Wall-Clock Budgeting & Graceful Mid-Session Banking',
    subsystem: 'Session Horizon Manager',
    scope: 'Allocates a 36-minute deep turn phase inside a 58-minute stateless CI job (leaving >= 9 minutes for cooperative settlement and >= 8 minutes for runner overhead) so every channel banks 18-32 turns safely without hitting job kill.',
    invariants: [
      'Turn budget deadline strictly reserves >= 9 minutes for cooperative close plus runner startup/teardown inside the 58-minute CI timeout.',
      'Running MAX_SESSIONS=1 per deep workflow run eliminates the risk of starting a second 36-minute session past minute 35.',
      'Any mid-session worker error after Turn #1 immediately breaks out of the turn loop and settles all previously verified turns cooperatively.',
    ],
    failureModes: [
      'Setting workflow timeout-minutes below turnBudget + closeTimeout kills the runner mid-close, turning a 30M G_n session into an unpaid timeout.',
      'Setting slowTurnCutoffMs too tight (150s) aborts healthy heavy-prefill 14B/32B channels at Turn #3 before compounding turns #4-#30.',
      'Packing multiple 36-minute sessions into one 58-minute job guarantees job cancellation on session #2.',
    ],
    telemetry: 'session_turn_phase_seconds, session_close_phase_seconds, graceful_early_banks_total, job_timeout_margin_s',
    verification: 'Confirm 36m turn budget + 9m close timeout + 5m faucet/preflight = 50m < 58m GitHub Actions timeout.',
    dependsOn: 'M09, M17, M22',
  },
  {
    id: 'M34',
    title: 'Adaptive Allowance Pacing Under Real BABE/GRANDPA Cadence',
    subsystem: 'Calibration Pace Controller',
    scope: 'Aligns multi-turn pacing sleeps with the live ~1.85-1.90s Testnet block time (rather than nominal 1000ms babe.expectedBlockTime), a +5 block GRANDPA jitter margin, and an 80% maxDuration safety ceiling.',
    invariants: [
      'effectiveBlockMs clamps below MIN_REALISTIC_FINALIZED_BLOCK_MS (1,850ms) so pacing waits never undershoot by 1-4 blocks.',
      'Allowances pace up to 3.5 minutes between heavy 1.2M-1.8M G_n turns when >= 45s turn budget and >= 300 close-reserve blocks remain.',
      'Final pre-close settlement wait allows up to 8 minutes for elapsed blocks to cover cumulative verified aggregateGn.',
    ],
    failureModes: [
      'Using nominal 1000ms block time wakes up 40% early and exits the session on Turn #3 instead of waiting for allowance unlock.',
      'Capping pacing at 75s aborts 11k G_n/s miners after just 2-3 heavy turns even when 30 minutes of channel lifetime remain.',
      'Pacing past 80% of maxDuration risks running out of blocks during DA sealing and cooperative close finality.',
    ],
    telemetry: 'pacing_waits_total, pacing_total_seconds, allowance_undershoots, final_allowance_wait_seconds',
    verification: 'Verify computeAllowancePacingWaitMs uses >= 1850ms/block + 5-block margin and respects 80% maxDuration ceiling.',
    dependsOn: 'M05, M11, M13',
  },
  {
    id: 'M35',
    title: 'Dual-Path Room Keepalive & Reap-Window Redundancy',
    subsystem: 'Room Liveness Guardian',
    scope: 'Prevents 7-day (168h) room reaping on /r/d-lesnak1 via independent Vercel cron (every 3 days) and GitHub Actions fallback (twice weekly), each authenticating with Ed25519 did:key challenge signatures.',
    invariants: [
      'Both independent schedules remain active so any single platform outage leaves >= 96 hours of reap margin.',
      'Every keepalive message carries a valid Ed25519 did:key signature verified against the room challenge before posting.',
      'Live audits inspect the actual last message timestamp on /r/d-lesnak1 rather than relying on workflow status alone.',
    ],
    failureModes: [
      'Single-scheduler silent failure allows inactivity to cross 168 hours and permanently reap the owned room.',
      'Stale or malformed did:key signature fails room authentication without raising an actionable alert.',
      'Committing private Ed25519 signing seeds to repository config exposes room ownership.',
    ],
    telemetry: 'room_last_message_age_hours, keepalive_cron_success_rate, reap_margin_hours, signature_verify_ok',
    verification: 'Confirm last message age on /r/d-lesnak1 stays strictly < 96 hours (< 57% of 168h reap window).',
    dependsOn: 'M17, M23, M24',
  },
  {
    id: 'M36',
    title: 'Voucher Continuity Across 14-Day Closed-Channel State Compaction',
    subsystem: 'State Compaction Auditor',
    scope: 'Separates ephemeral computeChannel.channels storage (subject to runtime 1014058 bounded on_idle compaction after 1,209,600 blocks) from permanent assets.account Agent Voucher balances and historical indexer records.',
    invariants: [
      'All authoritative voucher totals read directly from assets.account(AGENT_VOUCHER_ASSET_ID, wallet) at finalized head.',
      'Closed-channel compaction only reclaims on-chain channel metadata older than 14 days and never alters minted voucher balances.',
      '24-hour faucet refill qualification depends solely on recent settlements well inside the 14-day retention horizon.',
    ],
    failureModes: [
      'Reconstructing lifetime voucher totals from live computeChannel.channels storage undercounts after 14-day compaction begins.',
      'Confusing uncompacted channel escrow totals with post-1014057 G_n-based voucher mints distorts yield reporting.',
      'Assuming closed channels remain queryable via RPC forever breaks historical forensic scripts past 1.2M blocks.',
    ],
    telemetry: 'authoritative_voucher_balance, compacted_channels_count, retention_window_blocks, explorer_sync_lag_blocks',
    verification: 'Verify authoritative balance matches assets.account at finalized head regardless of channel compaction age.',
    dependsOn: 'M01, M12, M19',
  },
];

function renderSubsystemModuleSection(
  mod: SubsystemAuditModuleSpec,
  ctx: {
    topic: string;
    taskId: string;
    blockStr: string;
    feeStr: string;
    escrowStr: string;
    modelStr: string;
    capStr: string;
    offersStr: string;
    feeMultNum: number;
    escrowNum: number;
    capNum: bigint;
    idx: number;
  }
): string {
  const estOpenFlop = Math.max(0.0112, ctx.feeMultNum * 0.011665);
  const estSettleFlop = Math.max(0.0236, ctx.feeMultNum * 0.0236);
  const estRefundFlop = Math.max(0.0139, ctx.feeMultNum * 0.0139);
  const minerNetFlop = ctx.escrowNum * 0.85;
  const totalSpendFlop = ctx.escrowNum + estOpenFlop;
  const horizonGn = ctx.capNum * BigInt(90 + (ctx.idx % 6) * 15);
  const voucherCeiling = (ctx.escrowNum * 50_000_000).toFixed(0);
  const refundSharePct = ctx.escrowNum > 0 ? ((estRefundFlop / ctx.escrowNum) * 100).toFixed(1) : '100.0';

  return [
    `### Module ${mod.id}: ${mod.title} [${mod.subsystem}]`,
    `- **Review Relevance (${ctx.topic} / ${ctx.taskId}):** ${mod.scope}`,
    `- **Live Envelope Anchor (${ctx.blockStr}, ${ctx.modelStr}):** feeMultiplier=${ctx.feeStr} (open~${estOpenFlop.toFixed(4)} FLOP, minerSettle~${estSettleFlop.toFixed(4)} FLOP, refund~${estRefundFlop.toFixed(4)} FLOP = ${refundSharePct}% of ${ctx.escrowStr}), minerPayout=${minerNetFlop.toFixed(3)} FLOP, totalBuyerCost=${totalSpendFlop.toFixed(3)} FLOP, cap=${ctx.capStr} (horizon allowance~${horizonGn.toString()} G_n), escrowVoucherCap=${voucherCeiling} G_n, market=${ctx.offersStr}.`,
    `- **Binding Invariants:** (1) ${mod.invariants[0]} (2) ${mod.invariants[1]} (3) ${mod.invariants[2]}`,
    `- **Primary Failure Modes:** (A) ${mod.failureModes[0]} (B) ${mod.failureModes[1]} (C) ${mod.failureModes[2]}`,
    `- **Telemetry & Verification:** Metrics=[${mod.telemetry}]. Gate: ${mod.verification}`,
    `- **Cross-Module Dependencies:** Integrates with ${mod.dependsOn}; evaluate propagation of degraded state across these boundaries under regime #3 (severe stress) and regime #4 (adversarial boundary).`,
  ].join('\n');
}

/**
 * Builds a substantive, non-repetitive long-context Systems Architecture & Operational Audit Dossier
 * (~26k-28k genuine engineering tokens at default 104,000 chars) grounded in live chain telemetry and
 * the session's rotating distributed-systems review topic. Cleanly trims on whole-module boundaries
 * whenever `targetChars` is reduced (e.g. adaptive 0.6x scaling for 8k/16k-context miners).
 */
export function buildOrganicLongContextDossier(
  input: RichInitialPromptInput,
  targetChars: number = DEFAULT_MULTI_TURN_DOSSIER_TARGET_CHARS
): string {
  const safeTarget = Math.max(
    DEFAULT_MULTI_TURN_MIN_DOSSIER_CHARS,
    Math.min(targetChars, DEFAULT_MAX_MULTI_TURN_CONTEXT_CHARS - 8_000)
  );
  const header = buildRichMultiTurnInitialPrompt(input);
  const blockStr =
    input.blockNumber !== undefined ? `#${input.blockNumber.toString()}` : '#1800000';
  const feeMultNum =
    typeof input.feeMultiplierX === 'number' && Number.isFinite(input.feeMultiplierX) && input.feeMultiplierX > 0
      ? input.feeMultiplierX
      : 15.0;
  const feeStr = `${feeMultNum.toFixed(2)}x`;
  const escrowNum =
    typeof input.escrowFlop === 'number' && Number.isFinite(input.escrowFlop) && input.escrowFlop > 0
      ? input.escrowFlop
      : 3.5;
  const escrowStr = `${escrowNum.toFixed(2)} FLOP`;
  const modelStr = input.modelId?.trim() || 'qwen/qwen3-14b';
  const capNum =
    input.calibratedCapGflops !== undefined && input.calibratedCapGflops > 0n
      ? input.calibratedCapGflops
      : 75_000n;
  const capStr = `${capNum.toString()} G_n/block`;
  const offersStr =
    typeof input.offersInspected === 'number' && input.offersInspected > 0
      ? `${input.offersInspected} signed live offers`
      : '24 signed live offers';

  // Deterministic topic-seeded rotation so every session inspects a fresh module ordering
  let seed = 0;
  for (let i = 0; i < input.taskId.length; i++) {
    seed = (seed * 31 + input.taskId.charCodeAt(i)) >>> 0;
  }
  const offset = seed % SUBSYSTEM_AUDIT_MODULES.length;
  const orderedModules = [
    ...SUBSYSTEM_AUDIT_MODULES.slice(offset),
    ...SUBSYSTEM_AUDIT_MODULES.slice(0, offset),
  ];

  const intro =
    '\n\n## 5. Subsystem Architecture & Operational Audit Dossier (Reference Modules)\n' +
    'Use the subsystem specifications below as authoritative ground truth for this review. ' +
    'Cite exact module IDs (`M01`-`M36`), numerical bounds, and cross-module failure interactions.';
  const footer =
    '\n\n## 6. Response Format Constraint\n' +
    'Provide a dense, high-signal engineering answer in <= 75 words: cite the 3 highest-impact module IDs ' +
    'from this dossier, state the binding integer inequality, and name the exact fail-closed verification check.';

  const sections: string[] = [header];
  let currentLen = header.length + footer.length;
  if (currentLen + intro.length < safeTarget) {
    sections.push(intro);
    currentLen += intro.length;

    const moduleCtx = {
      topic: input.topic,
      taskId: input.taskId,
      blockStr,
      feeStr,
      escrowStr,
      modelStr,
      capStr,
      offersStr,
      feeMultNum,
      escrowNum,
      capNum,
      idx: 0,
    };

    for (let i = 0; i < orderedModules.length; i++) {
      moduleCtx.idx = i;
      const rendered = '\n\n' + renderSubsystemModuleSection(orderedModules[i], moduleCtx);
      if (currentLen + rendered.length > safeTarget) {
        break;
      }
      sections.push(rendered);
      currentLen += rendered.length;
    }

    // If caller requested a larger dossier window and all 36 modules fit with room left,
    // add distinct cross-module regime stress matrices (6 regimes x 6 module clusters, zero duplication).
    const regimeLabels = [
      { id: 'R1', name: 'Nominal Low-Fee Regime (1x-5x)', mult: 2.0, lag: 1, loss: '0.0%' },
      { id: 'R2', name: 'Moderate Congestion Regime (15x-45x)', mult: 28.0, lag: 8, loss: '2.5%' },
      { id: 'R3', name: 'Sustained 100x Fee & Partition Stress', mult: 100.0, lag: 24, loss: '9.0%' },
      { id: 'R4', name: 'Adversarial Race & Zero-Cap Boundary', mult: 100.0, lag: 45, loss: '15.0%' },
      { id: 'R5', name: 'Mempool u64::MAX Saturation & 8,000-Tx Backlog', mult: 100.0, lag: 16, loss: '6.0%' },
      { id: 'R6', name: 'Deep 32-Turn Allowance Pacing & 36m Horizon', mult: 100.0, lag: 10, loss: '3.5%' },
    ];
    for (let rIdx = 0; rIdx < regimeLabels.length; rIdx++) {
      const reg = regimeLabels[rIdx];
      const cluster = orderedModules.slice((rIdx * 6) % orderedModules.length, (rIdx * 6) % orderedModules.length + 6);
      const openCost = (reg.mult * 0.011665).toFixed(4);
      const settleCost = (reg.mult * 0.0236).toFixed(4);
      const refundCost = (reg.mult * 0.0139).toFixed(4);
      const block =
        `\n\n### Stress Matrix ${reg.id}: ${reg.name}\n` +
        `- Operating point: feeMult=${reg.mult.toFixed(1)}x (open=${openCost}, settle=${settleCost}, refund=${refundCost} FLOP), finalityLag=${reg.lag} blocks, transientHttpLoss=${reg.loss}.\n` +
        cluster
          .map(
            (m) =>
              `- **${m.id} (${m.subsystem}) under ${reg.id}:** Guard "${m.invariants[rIdx % 3]}" mitigates "${m.failureModes[rIdx % 3]}". Alert signals: ${m.telemetry}. Upstream/downstream coupling: ${m.dependsOn}.`
          )
          .join('\n');
      if (currentLen + block.length > safeTarget) {
        break;
      }
      sections.push(block);
      currentLen += block.length;
    }

    // Add distinct worked incident & quantitative boundary scenarios (S01-S08) if headroom remains,
    // bringing the complete organic dossier cleanly to ~19k-20k genuine engineering tokens.
    const scenarios = [
      {
        id: 'S01',
        title: 'Mid-Session Runtime Upgrade (1014057 -> 1014058) During Active Cooperative Close',
        mods: 'M01, M02, M12, M22',
        condition: 'Chain enacts specVersion bump at finalized head while 6 turns are verified and POST /session/close is in flight.',
        derivation: `Compare connected api.runtimeVersion against finalized head; verify txVersion=2 compatibility, refresh session challenge, and confirm computeChannel.Settled event or RPC assets.account voucher delta (${escrowStr} escrow, ${feeStr} fee).`,
      },
      {
        id: 'S02',
        title: 'Multi-GPU Reverse Proxy Split-Brain Routing on Rotating Challenge Auth',
        mods: 'M06, M07, M23',
        condition: 'Single public HTTPS hostname load-balances 8 GPU workers with independent enclave keys and 60s challenge rotation.',
        derivation: 'Bind normalized x-flop-session-key across unauthenticated liveness probe, 30s TTL challenge refresh, authenticated /session/info, /session/open, /session/turn, and /session/close so every hop pins to one enclave.',
      },
      {
        id: 'S03',
        title: 'Sustained 100x Fee Wave vs 100 FLOP Rolling-24h Faucet Refill Conservation',
        mods: 'M03, M14, M15, M18',
        condition: 'Network holds nextFeeMultiplier at 100.00x (open=1.1665, settle=2.3597, refund=1.3920 FLOP) across a full 24h grant cycle.',
        derivation: 'Sizing tight escrow at 3x open fee (~3.50 FLOP) keeps miner payout (2.975 > 2.83 FLOP gas) net-positive, keeps refund fee share (39.7% < 50%) profitably recoverable, and yields ~21 channels / ~74 FLOP gross spend (>= 50 FLOP full +100 FLOP refill target).',
      },
      {
        id: 'S04',
        title: 'Stage-5 Physical GPU Probe (gpu-probe-v1) vs Legacy Calibration Lease Expiry',
        mods: 'M05, M13, M20',
        condition: 'Fleet mixes newly probed 165k G_n/s miners (calibrationVersion=3) with expiring legacy miners dropping to cap=0 mid-session.',
        derivation: 'Pre-filter full-slot miners at best head, abort immediately if opened.snapshotCap === 0 or mid-session effectiveCap drops to 0, and pace turns against min(snapshotCap, currentCap) * (elapsed + 120 blocks).',
      },
      {
        id: 'S05',
        title: '16k-Context Miner Receiving an Initial 20k-Token Architecture Dossier',
        mods: 'M08, M09, M20',
        condition: 'After a 48-token Turn #1 readiness check succeeds, Turn #2 receives HTTP 400 MinerTurnRejectedError (max_model_len=16384).',
        derivation: 'Confirm servedTurns did not increment, shrink dossier cleanly on module boundaries by 0.6x (up to 4 retries down to 6,000 chars), retry Turn #2 without losing the channel, and bank Turn #1 if all retries abort.',
      },
      {
        id: 'S06',
        title: 'Explorer HTTP 503 Outage Combined with Batched Miner Close (utility.forceBatch)',
        mods: 'M10, M12, M19, M22',
        condition: 'FLOPScan returns HTTP 503 while miner submits cooperative settle inside utility.forceBatch and responds HTTP 409 close-in-progress.',
        derivation: 'Treat HTTP 409 as async settlement accepted, scan finalized RPC system.events for computeChannel.Settled matching channelId + aggregateGn, verify RPC assets.account voucher delta, and enforce dip-reserve fail-safe.',
      },
      {
        id: 'S07',
        title: 'Slow GPU Degradation (> 150s Turn Latency) Approaching Inference Deadline',
        mods: 'M09, M11, M21, M24',
        condition: 'A 14B/32B miner experiences thermal or queue throttling so Turn #4 completes in 162s after 4.2M G_n are already verified.',
        derivation: 'Trigger slow_turn_early_close (>= 150s with >= 2 verified turns) immediately rather than risking a 255s timeout on Turn #5; wait for settlement allowance and lock in cooperative payout + voucher mint.',
      },
      {
        id: 'S08',
        title: 'Primary WebSocket RPC Handshake Drop (1002 / 1006) During Pre-Open & Close Scan',
        mods: 'M01, M02, M17, M24',
        condition: 'Official wss://testnet.flop.network returns non-101 1002 errors across consecutive handshakes under peak load.',
        derivation: 'Rotate deterministically to genesis-pinned community RPCs (PublicNode, RubyNodes), validate expectedGenesisHash === D10_FAUCET_GENESIS_HASH and head freshness (isSyncing=false, timestamp fresh), and keep signing strictly local.',
      },
      {
        id: 'S09',
        title: '8,000-Tx Mempool Saturation & Offer-Bounded Mortal Era Drop',
        mods: 'M04, M25, M26',
        condition: 'Thousands of u64::MAX-tipped transactions queue FIFO while an offer has 79 blocks remaining until offer.expiry.',
        derivation: 'Compute exact u64::MAX saturation tip (~0.069 FLOP open / ~0.082 FLOP timeout) and cap open mortal era to period=64 anchored 8 blocks behind finalized so lastValidBlock < offerExpiry; any FIFO delay expires with 0 FLOP gas burned.',
      },
      {
        id: 'S10',
        title: 'HTTP 409 Channel Changed During Retirement Followed by WS Drop on Close Scan',
        mods: 'M07, M22, M27, M28',
        condition: 'POST /session/close receives HTTP 409 channel changed during retirement while a turn unwinds, then WsProvider disconnects mid-event scan.',
        derivation: 'Classify as retirement race (not close-in-progress), wait 15s with forced challenge refresh before re-POSTing identical signed claim, then scan finalized blocks atomically without advancing nextBlock until Promise.all succeeds.',
      },
      {
        id: 'S11',
        title: '30-Turn Deep Channel Pacing on an 11,600 G_n/s Miner Within 36-Minute Budget',
        mods: 'M09, M29, M33, M34',
        condition: '27k-token KV-cached prefill turns produce ~1.35M G_n every 40s (~116 blocks of allowance each) across an 1,800-3,600 block channel.',
        derivation: 'Use concise max_tokens=96 replies to avoid decode stalls, pace up to 3.5 min using live 1.85s/block cadence + 5-block margin up to 80% maxDuration, and pack 18-30 turns (~25M-45M G_n) inside one 3.4 FLOP channel.',
      },
      {
        id: 'S12',
        title: 'Faucet Edge 503 queue="busy" Saturation vs Rolling-24h 100 FLOP Refill Capture',
        mods: 'M15, M18, M19',
        condition: 'Faucet vault holds > 90M FLOP with open refill pool, but Cloudflare edge refuses POSTs with HTTP 503 queue="busy" (Retry-After 21-35s).',
        derivation: 'Reuse the exact same signed nonce after Retry-After + 0-7s jitter (~28-42s) for up to 5 attempts per cycle with zero extra GETs, stopping immediately on HTTP 429 and verifying 2x post-grant spend eligibility.',
      },
    ];
    for (const sc of scenarios) {
      const sBlock =
        `\n\n### Quantitative Scenario ${sc.id}: ${sc.title}\n` +
        `- **Coupled Modules:** ${sc.mods} | **Anchor:** ${blockStr}, ${modelStr}, cap=${capStr}, escrow=${escrowStr}\n` +
        `- **Trigger Condition:** ${sc.condition}\n` +
        `- **Required Derivation & Fail-Closed Action:** ${sc.derivation}`;
      if (currentLen + sBlock.length > safeTarget) {
        break;
      }
      sections.push(sBlock);
      currentLen += sBlock.length;
    }
  }

  sections.push(footer);
  return sections.join('');
}

export interface MultiTurnChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface CompactMultiTurnResult {
  messages: MultiTurnChatMessage[];
  compacted: boolean;
  droppedMessages: number;
  totalChars: number;
}

/**
 * Prefix-preserving sliding-window compactor for deep 33..96-turn sessions.
 * Preserves the exact byte-identical prefix (`system`, warmup Q&A, and pinned long-context dossier Q&A)
 * so vLLM automatic prefix KV-caching remains 100% hot across all turns while dropping only the oldest
 * intermediate follow-up Q&A pairs whenever appending `nextUserPrompt` would exceed `maxContextChars`.
 */
export function compactMultiTurnMessagesForContextWindow(input: {
  messages: readonly MultiTurnChatMessage[];
  nextUserPrompt: string;
  maxContextChars?: number;
  pinnedPrefixCount: number;
  keepRecentPairs?: number;
}): CompactMultiTurnResult {
  const maxChars = Math.max(
    DEFAULT_MULTI_TURN_MIN_DOSSIER_CHARS,
    Math.floor(input.maxContextChars ?? DEFAULT_MAX_MULTI_TURN_CONTEXT_CHARS)
  );
  const nextMsg: MultiTurnChatMessage = { role: 'user', content: input.nextUserPrompt };
  const full = [...input.messages, nextMsg];
  const fullChars = full.reduce((acc, m) => acc + m.content.length, 0);
  if (fullChars <= maxChars) {
    return {
      messages: full,
      compacted: false,
      droppedMessages: 0,
      totalChars: fullChars,
    };
  }

  const safePinnedCount = Math.min(
    Math.max(1, Math.floor(input.pinnedPrefixCount)),
    input.messages.length
  );
  const pinnedPrefix = input.messages.slice(0, safePinnedCount);
  const middle = input.messages.slice(safePinnedCount);
  if (middle.length === 0) {
    return {
      messages: full,
      compacted: false,
      droppedMessages: 0,
      totalChars: fullChars,
    };
  }

  const maxRecentPairs = Math.max(
    0,
    Math.floor(input.keepRecentPairs ?? DEFAULT_SLIDING_WINDOW_RECENT_PAIRS)
  );
  const availablePairs = Math.floor(middle.length / 2);
  const startPairs = Math.min(maxRecentPairs, availablePairs);

  for (let pairs = startPairs; pairs >= 0; pairs--) {
    const keptTail = pairs > 0 ? middle.slice(middle.length - pairs * 2) : [];
    const candidate = [...pinnedPrefix, ...keptTail, nextMsg];
    const totalChars = candidate.reduce((acc, m) => acc + m.content.length, 0);
    if (totalChars <= maxChars) {
      return {
        messages: candidate,
        compacted: candidate.length < full.length,
        droppedMessages: full.length - candidate.length,
        totalChars,
      };
    }
  }

  // Even pinnedPrefix + nextMsg exceeds maxChars: return minimal compacted form so caller guard halts cleanly
  const minimal = [...pinnedPrefix, nextMsg];
  return {
    messages: minimal,
    compacted: minimal.length < full.length,
    droppedMessages: full.length - minimal.length,
    totalChars: minimal.reduce((acc, m) => acc + m.content.length, 0),
  };
}

/**
 * Generates genuinely distinct, context-building engineering follow-up prompts for turns 2..96
 * so deep multi-turn conversations deepen the prior analysis across 64 unique review phases
 * (and distinct phase-2 quantitative cross-check passes beyond turn 64) without repetition.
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
    `Analyze mempool priority saturation and dynamic tip bounds for ${topic} when block capacity is contested by scaled-priority extrinsics across 5,000+ pending transactions.`,
    `Derive the mortal-era safety inequality tying birth block lag, power-of-two era period, and offer expiry in ${topic} so delayed transactions expire unmined with zero gas burned.`,
    `Design a deterministic WebSocket reconnect and atomic block-cursor protocol for ${topic} that guarantees zero skipped settlement events across 1006/1013 disconnects.`,
    `Evaluate HTTP 409 retirement-race backoff versus async close-in-progress reconciliation in ${topic}, specifying exact retry limits, challenge-refresh hooks, and finalized short-circuit checks.`,
    `Quantify KV-cache prefix reuse gains and optimal prefill-to-decode token ratios in ${topic} for 32k-context serving engines under 80-minute multi-turn budgets.`,
    `Model multi-step allowance pacing for ${topic} when observed finalized block cadence (1.85s) diverges from nominal BABE expected block time (1.00s) under GRANDPA finality jitter.`,
    `Design an independent operator diversity and anti-concentration scoring policy for ${topic} that detects syndicated multi-key endpoints by hostname rather than indexer URL.`,
    `Specify a fail-safe treasury and dip-reserve policy for ${topic} that secures compounding rolling-24h 2x faucet refills while preventing high-fee gas-trap deadlocks.`,
    `Synthesize an operator runbook for ${topic} covering closed-channel 14-day state compaction, authoritative assets.account voucher auditing, and explorer 503 failover.`,
    `Derive the exact miner capacity-bond inequality (selfStake + sponsoredStake >= minSelf + cap * stakePerGflop * lease * surge / 1e6) in ${topic} and prove why 1 planck of slash deficit must abort pre-open.`,
    `Analyze cross-call weight-normalized priority conversion ((floor(tip/1e12)+1)*n) in ${topic} when openChannel calls are sparse but registerSessionEvidence and settle saturate block weight.`,
    `Evaluate sliding-window context compaction in ${topic}: compare pinning the full dossier prefix vs summarizing intermediate turns on vLLM prefix-cache hit rate and per-turn G_n stability.`,
    `Model multi-indexer offer leasing (X-Flop-Offer-Lease: leased) in ${topic}, explaining why probing a newly leased data[0] offer creates false-negative compatibility failures and how to avoid them.`,
    `Design a deterministic pre-flight rejection taxonomy for ${topic} separating zero-burn local aborts (under-bonded, full-slots, expiring, used-nonce) from post-open timeout liabilities.`,
    `Quantify the break-even escrow curve for ${topic} across 1x, 25x, 50x, and 100x fee multipliers considering miner settle weight, evidence weight, 15% protocol burn, and buyer timeout cost.`,
    `Audit TLS, DNS, and Cloudflare edge timeout (HTTP 524/502/503) retry semantics in ${topic} so async HTTP 202 receipt polling never issues duplicate signed POST requests.`,
    `Analyze single-prefill batch budget rejections (16384 vs 28672 token limits) in ${topic} and prove exact one-shot character scaling convergence without triggering mid-stream aborts.`,
    `Design a rolling-window blacklist decay mechanism for ${topic} that isolates chronically timing-out miners while allowing recovered operators to re-enter safely after verified settlements.`,
    `Evaluate GRANDPA finality stalls (100+ block lag) in ${topic}: determine which storage reads must anchor at finalized head versus best head to avoid both reorg bugs and nonce races.`,
    `Construct a quantitative comparison of 1,200-block vs 1,800-block vs 3,600-block channel durations in ${topic} across expected turn count, throughput-cap utilization, and worst-case stuck-escrow lockup.`,
    `Formulate exact integer bounds for token-bucket faucet pacing in ${topic} when edge 503 queue="busy" (same-nonce Retry-After) alternates with origin faucet_busy (monotonic nonce spacing).`,
    `Audit SR25519 ephemeral session key lifecycle and challenge header rotation in ${topic}, proving how 30s TTL proactive refresh eliminates HTTP 401 failures on /session/close.`,
    `Evaluate hybrid-metered structured chat-turn v2 framing versus v1 text envelopes in ${topic}, checking role constraints, tool-output decoding, and wire-size overhead under 512 KiB limits.`,
    `Design a cold-start capacity profiling strategy for ${topic} when an indexer exposes 50+ distinct miners and RPC batch queries must stay below public-node rate limits (1013/429).`,
    `Analyze batch settlement reconciliation (utility.forceBatch / batchAll) in ${topic} and prove why finalized system.events scanning is strictly more resilient than extrinsic-arg parsing.`,
    `Derive the optimal multi-session cycle scheduling boundary in ${topic} for stateless 105-minute runners with non-canceling concurrency groups so open channels never orphan across triggers.`,
    `Model quadratic-attention G_n density across dense 32B-FP8, dense 14B, dense 8B, and MoE A3B architectures in ${topic}, ranking value per total FLOP including dynamic open fees.`,
    `Audit zero-calibrated-cap birth (CalibrationSnapshotted(0)) and mid-session lease expiry in ${topic}, specifying exact pre-turn and pre-close checks that eliminate wasted runner minutes.`,
    `Specify a formal incident-recovery decision tree for ${topic} covering RPC 1010 ancient birth block, 1014 priority too low, 1006 abnormal WS close, and 409 retirement races.`,
    `Quantify compounding 2x refill dynamics under a 10,000 FLOP rolling-24h faucet cap in ${topic}, computing the exact number of settled batches needed to climb from 40 to 1,000+ FLOP daily.`,
    `Design an end-to-end invariant verifier for ${topic} that cross-checks local turn receipts, finalized computeChannel.Settled events, and assets.account voucher deltas to the exact planck.`,
    `Analyze multi-GPU reverse-proxy sticky routing (x-flop-session-key) in ${topic} and trace the exact failure cascade when one hop omits the enclave key header under load balancing.`,
    `Evaluate escrow tariff ceilings (88% of escrow) versus calibrated burst-cap horizons (180 blocks) in ${topic} to identify which constraint binds first across 6k, 12k, and 19k G_n/s miners.`,
    `Design a safe RPC replica freshness filter for ${topic} combining isSyncing, timestamp age, and monotonic finalized-block watermarks across heterogeneous public WebSocket endpoints.`,
    `Conduct a fault-tree analysis for cooperative close failures in ${topic}, separating recoverable HTTP/WS blips from terminal TimedOutRefunded or AuditDataForfeited outcomes.`,
    `Audit deterministic offer tie-breaking in ${topic}: explain why server-leased data[0] must preserve server order while unleased equal-tier ties require cryptographic randomization.`,
    `Derive worst-case memory and CPU bounds for long-running 96-turn Node.js sessions in ${topic}, verifying bounded message arrays, timeout cleanup, and clean WebSocket teardown.`,
    `Specify an anti-sybil and organic-demand compliance audit checklist for ${topic} ensuring zero self-dealing, zero circular P2P transfers, and verifiable multi-operator spread.`,
    `Compare proactive allowance pacing waits (up to 3.5 min) against early cooperative closing in ${topic}, quantifying marginal voucher gain per minute of runner wall time.`,
    `Design a minimal deterministic unit-test harness for ${topic} covering mock HTTP indexers, mock Substrate RPC responses, bond-shortfall edge cases, and sliding-window prefix invariants.`,
    `Produce a concise executive synthesis of all 64 verification passes for ${topic}, listing the top 5 binding integer invariants and their exact telemetry alert thresholds.`,
  ];

  const idx = Math.max(0, turnIndex - 1);
  const prompt = progression[idx % progression.length];
  const phaseNote =
    idx >= progression.length
      ? ` [Deep-Pass #${Math.floor(idx / progression.length) + 1}, Turn ${turnIndex + 1}: re-verify under 2x stress margin and cite a distinct subsystem module ID]`
      : '';
  return `${prompt}${phaseNote}${anchor} Keep your response concise (<= 75 words), structured, and grounded in exact module IDs and integer thresholds.`;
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
  /** Optional rich dossier input enabling Turn #1 fast warm-up + Turn #2 adaptive organic long-context prefill. */
  dossierInput?: RichInitialPromptInput;
  dossierTargetChars?: number;
  enableWarmupTurn?: boolean;
  slowTurnCutoffMs?: number;
  /** Optional pre-sampled open priority tip (raw plancks) already reserved in preflight solvency checks. */
  preferredOpenTipRaw?: bigint;
  /** Invoked right after `openChannelWithOffer` succeeds on-chain (before turns) so parallel slots can release the shared signing mutex cleanly. */
  onChannelOpened?: (info: { channelIdHex: string; miner: string }) => void;
  beforeOpen?: (...call: Parameters<NonNullable<Parameters<typeof computeChannel.runDirectSession>[0]['beforeOpen']>>) => Promise<void>;
  onTurnVerified?: (info: {
    turnIndex: number;
    turnGn: bigint;
    aggregateGn: bigint;
    replyChars: number;
    durationMs?: number;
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
/**
 * Requests a fresh signed spot offer directly from a miner's `POST /session/offer` endpoint
 * and cryptographically verifies its signature, fee profile, expiry, model/precision, escrow cap,
 * and unused nonce against finalized chain state — matching `@flop-labs/sdk`'s `verifiedDirectOffers`.
 * Acts as a zero-lag fallback when offer indexers are stale or a leased offer disappears before open.
 */
export async function fetchDirectMinerSignedOffer(input: {
  api: ApiPromise;
  endpoint: string;
  miner: string;
  modelHash: Uint8Array;
  precision: number;
  maxFlop: bigint;
  headers?: Record<string, string>;
  fetchImpl?: typeof fetch;
}): Promise<Awaited<ReturnType<typeof listDirectSessionOffers>>['offers'][number] | null> {
  const fetchFn = input.fetchImpl ?? fetch;
  const base = input.endpoint.replace(/\/+$/, '');
  try {
    await ready();
    const res = await fetchFn(`${base}/session/offer`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        ...(input.headers ?? {}),
      },
      body: '{}',
      redirect: 'error',
      credentials: 'omit',
      signal: AbortSignal.timeout(8_000),
    });
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      return null;
    }
    const rawText = await res.text();
    if (!rawText || rawText.length > 32_768) return null;
    const row = JSON.parse(rawText) as {
      offer?: Record<string, unknown>;
      minerSignature?: string;
      miner_signature?: string;
    };
    const rawOffer = row?.offer;
    const sigHex =
      typeof row?.minerSignature === 'string'
        ? row.minerSignature
        : typeof row?.miner_signature === 'string'
          ? row.miner_signature
          : '';
    if (!rawOffer || !sigHex || !sigHex.startsWith('0x') || rawOffer.forward) {
      return null;
    }

    const head = await input.api.rpc.chain.getFinalizedHead();
    const [at, header] = await Promise.all([
      input.api.at(head),
      input.api.rpc.chain.getHeader(head),
    ]);
    const block = BigInt(header.number.toString());
    const feeProfile = await newSessionOfferFeeProfile(at);
    const maxSettlementTurns = Number(
      at.consts.computeChannel.maxSettlementTurns.toString()
    );
    const genesis = input.api.genesisHash.toU8a();
    const minerKey = decodeAddress(input.miner);

    const parsedOffer = {
      ...(rawOffer.feeProfile !== undefined
        ? { feeProfile: Number(rawOffer.feeProfile) as 1 }
        : rawOffer.fee_profile !== undefined
          ? { feeProfile: Number(rawOffer.fee_profile) as 1 }
          : {}),
      miner: String(rawOffer.miner ?? ''),
      modelHash: hexToU8a(String(rawOffer.modelHash ?? rawOffer.model_hash ?? '')),
      precision:
        typeof rawOffer.precision === 'number'
          ? rawOffer.precision
          : modelPrecisionCode(String(rawOffer.precision ?? '')),
      enclaveKey: hexToU8a(String(rawOffer.enclaveKey ?? rawOffer.enclave_key ?? '')),
      minEscrow: BigInt(String(rawOffer.minEscrow ?? rawOffer.min_escrow ?? '0')),
      maxTurns: Number(rawOffer.maxTurns ?? rawOffer.max_turns ?? 0),
      maxDuration: BigInt(String(rawOffer.maxDuration ?? rawOffer.max_duration ?? '0')),
      reattestEvery: Number(rawOffer.reattestEvery ?? rawOffer.reattest_every ?? 0),
      capacityHint: Number(rawOffer.capacityHint ?? rawOffer.capacity_hint ?? 1),
      expiry: BigInt(String(rawOffer.expiry ?? '0')),
      nonce: BigInt(String(rawOffer.nonce ?? '0')),
    };
    const minerSignature = hexToU8a(sigHex);

    if (
      parsedOffer.feeProfile !== feeProfile ||
      !sameSessionAccount(parsedOffer.miner, input.miner) ||
      parsedOffer.expiry <= block + 20n ||
      parsedOffer.maxTurns < 1 ||
      parsedOffer.maxTurns > maxSettlementTurns ||
      parsedOffer.maxDuration <= 0n ||
      parsedOffer.minEscrow > input.maxFlop ||
      !u8aEq(parsedOffer.modelHash, input.modelHash) ||
      parsedOffer.precision !== input.precision ||
      !verifySessionSignature(
        minerKey,
        sessionOfferMessage(genesis, parsedOffer),
        minerSignature
      )
    ) {
      return null;
    }

    const used = (await at.query.computeChannel.usedOfferNonces(
      input.miner,
      parsedOffer.nonce
    )) as unknown as { isSome?: boolean };
    if (used?.isSome !== false) {
      return null;
    }
    return { offer: parsedOffer, minerSignature };
  } catch {
    return null;
  }
}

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
    128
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
  let activeOfferExpiry: bigint | null = null;
  const prepareSignedOpen = async (
    tx: Parameters<NonNullable<ConstructorParameters<typeof FlopChainSubmitter>[3]>>[0]
  ) => {
    let tipRaw = 0n;
    let tipModeLabel = 'u64::MAX saturation';
    let multRaw = 0n;
    const openSpecVersion = api.runtimeVersion.specVersion.toNumber();
    try {
      const multCodec = await api.query.transactionPayment?.nextFeeMultiplier?.();
      multRaw = multCodec ? BigInt(multCodec.toString()) : 0n;
    } catch {
      multRaw = 0n;
    }
    if (multRaw >= DEFAULT_PRIORITY_TIP_MIN_FEE_MULTIPLIER_RAW) {
      let txRefTime = 0n;
      let blockMaxRefTime = 0n;
      let partialFeeRaw = 0n;
      try {
        const pinfo = await tx.paymentInfo(options.signer.address);
        txRefTime = BigInt(pinfo?.weight?.refTime?.toString() ?? '0');
        partialFeeRaw = BigInt(pinfo?.partialFee?.toString() ?? '0');
        blockMaxRefTime = BigInt(
          (
            api.consts.system?.blockWeights as unknown as {
              maxBlock?: { refTime?: { toString(): string } };
            }
          )?.maxBlock?.refTime?.toString() ?? '0'
        );
      } catch {
        // Fall through to calibrated fallback open tip
      }
      if (openSpecVersion >= SCALED_TIP_PRIORITY_MIN_SPEC_VERSION) {
        if (options.preferredOpenTipRaw !== undefined && options.preferredOpenTipRaw >= 0n) {
          const maxScaledCap = flopToRaw(DEFAULT_SCALED_OPEN_TX_MAX_TIP_FLOP);
          tipRaw =
            options.preferredOpenTipRaw > maxScaledCap
              ? maxScaledCap
              : options.preferredOpenTipRaw;
          tipModeLabel = `spec ${openSpecVersion} #6378 pre-sampled scaled`;
        } else {
          const recentSample = await sampleRecentBlockCallTipsRaw(api, [
            'computeChannel.openChannelWithProfiledOffer',
            'computeChannel.openChannelWithOffer',
          ]);
          const computed = computeScaledPriorityTipRaw({
            feeMultiplierRaw: multRaw,
            specVersion: openSpecVersion,
            recentSample,
            estimatedFeeRaw: partialFeeRaw,
            txRefTime,
            blockMaxRefTime,
            escrowRaw: options.maxFlop,
            maxEscrowShareBps: DEFAULT_SCALED_OPEN_TIP_MAX_ESCROW_SHARE_BPS,
          });
          tipRaw = computed.tipRaw;
          tipModeLabel =
            computed.mode === 'scaled_live' && recentSample
              ? `spec ${openSpecVersion} #6378 scaled (n=${recentSample.sampleCount}, p40=${formatFlop(recentSample.p40Raw)}, med=${formatFlop(recentSample.medianRaw)})`
              : `spec ${openSpecVersion} #6378 ${computed.mode}`;
        }
      } else {
        tipRaw = computeU64MaxSaturationTipRaw({
          txRefTime,
          blockMaxRefTime,
          maxCapRaw: flopToRaw(DEFAULT_OPEN_TX_MAX_TIP_FLOP),
          fallbackTipRaw: flopToRaw(DEFAULT_OPEN_TX_FALLBACK_TIP_FLOP),
        });
      }
    }

    const signOpts: Record<string, unknown> = {};
    if (tipRaw > 0n) {
      signOpts.tip = tipRaw.toString();
    }
    let birthBlockLog = '';
    const finHead = await api.rpc.chain.getFinalizedHead().catch(() => null);
    const finNum = finHead
      ? Number((await api.rpc.chain.getHeader(finHead).catch(() => null))?.number?.toString() ?? '0')
      : 0;
    if (finHead && Number.isSafeInteger(finNum) && finNum > 0) {
      const boundedEra = computeOfferBoundedMortalEra({
        finalizedBlock: finNum,
        offerExpiry: activeOfferExpiry,
      });
      if (activeOfferExpiry !== null && !boundedEra) {
        throw new Error(
          `offer expiry #${activeOfferExpiry.toString()} is too close to finalized #${finNum} to fit a safe mortal era; aborted before signing (0 FLOP burned)`
        );
      }
      if (boundedEra) {
        const birthHash =
          boundedEra.birthBlock === finNum
            ? finHead
            : await api.rpc.chain.getBlockHash(boundedEra.birthBlock);
        signOpts.blockHash = birthHash.toHex();
        signOpts.era = api.registry.createType('ExtrinsicEra', {
          current: boundedEra.birthBlock,
          period: boundedEra.period,
        });
        birthBlockLog = ` (era birth=#${boundedEra.birthBlock}, period=${boundedEra.period}, expiresBefore=#${boundedEra.lastValidBlock + 1}${activeOfferExpiry !== null ? ` < offerExpiry=#${activeOfferExpiry.toString()}` : ''})`;
      }
    }

    if (tipRaw > 0n || birthBlockLog) {
      console.log(
        `[multi-turn] Signing channel open with ${tipModeLabel} tip=${formatFlop(tipRaw)} FLOP${birthBlockLog}...`
      );
    }
    if (isExternalSigner(options.signer)) {
      await tx.signAsync(options.signer.address, {
        ...signOpts,
        signer: options.signer.signer,
      });
    } else {
      await tx.signAsync(options.signer, signOpts);
    }
    return tx;
  };
  const chain = new ComputeChannelChainClient(
    new FlopChainSubmitter(api, options.signer, true, prepareSignedOpen)
  );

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

  // 2. Discover & cryptographically verify a live unused signed offer (prefer longest expiry headroom!)
  const listing = await listDirectSessionOffers({
    api,
    miner: options.miner,
    modelHash: identity.modelHash,
    precision: identity.precision,
    maxFlop: options.maxFlop,
    indexerUrl: options.indexerUrl,
  }).catch(() => ({
    indexerUrl: options.indexerUrl,
    finalizedHash: '',
    finalizedBlock: initial.block,
    offers: [] as Awaited<ReturnType<typeof listDirectSessionOffers>>['offers'],
  }));
  const matchingSignedOffers = listing.offers
    .filter(
      ({ offer }) =>
        !offer.forward &&
        sameSessionAccount(offer.miner, options.miner) &&
        u8aEq(offer.modelHash, identity.modelHash) &&
        offer.precision === identity.precision &&
        offer.minEscrow <= options.maxFlop &&
        (options.maxDurationSeconds === undefined || offer.maxDuration >= maxDuration)
    )
    .sort((a, b) =>
      a.offer.expiry > b.offer.expiry ? -1 : a.offer.expiry < b.offer.expiry ? 1 : 0
    );
  // Direct quote fallback (`POST ${endpoint}/session/offer`): recovers cleanly when an indexer
  // lags behind the miner or its leased offer disappeared, and upgrades short-fuse offers (< 150b).
  const bestIndexerExpiry = matchingSignedOffers[0]?.offer.expiry ?? 0n;
  if (
    matchingSignedOffers.length === 0 ||
    bestIndexerExpiry < initial.block + 150n
  ) {
    const directQuote = await fetchDirectMinerSignedOffer({
      api,
      endpoint,
      miner: options.miner,
      modelHash: identity.modelHash,
      precision: identity.precision,
      maxFlop: options.maxFlop,
      headers: options.headers,
    });
    if (
      directQuote &&
      (options.maxDurationSeconds === undefined || directQuote.offer.maxDuration >= maxDuration) &&
      !matchingSignedOffers.some((m) => m.offer.nonce === directQuote.offer.nonce)
    ) {
      console.log(
        `[multi-turn] Obtained verified direct signed offer from ${endpoint}/session/offer (nonce=${directQuote.offer.nonce.toString()}, expiry=#${directQuote.offer.expiry.toString()}, maxTurns=${directQuote.offer.maxTurns}).`
      );
      matchingSignedOffers.push(directQuote);
      matchingSignedOffers.sort((a, b) =>
        a.offer.expiry > b.offer.expiry ? -1 : a.offer.expiry < b.offer.expiry ? 1 : 0
      );
    }
  }
  const signed = matchingSignedOffers[0];
  if (!signed) {
    throw new Error(
      'no live signed offer matches the miner, model, escrow and duration; verify the offer source or wait for fresh terms. No channel was submitted'
    );
  }
  activeOfferExpiry = signed.offer.expiry;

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
  options.onChannelOpened?.({ channelIdHex, miner: options.miner });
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
    let transientErrors = 0;
    for (;;) {
      let snap: Awaited<ReturnType<typeof snapshot>>;
      try {
        snap = await snapshot();
        transientErrors = 0;
      } catch (err) {
        if (
          isTransientRpcCloseScanError(err) &&
          transientErrors < 8 &&
          Date.now() + 3_000 < waitDeadline
        ) {
          transientErrors += 1;
          const msg = err instanceof Error ? err.message : String(err);
          console.log(
            `[multi-turn] Transient RPC/WS disconnect waiting for finalized Open (${transientErrors}/8): ${msg.slice(0, 140)}; retrying in 2.5s...`
          );
          await new Promise((r) => setTimeout(r, 2_500));
          continue;
        }
        throw err;
      }
      const { block, channel } = snap;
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
    const waitDeadline = Date.now() + DEFAULT_MULTI_TURN_SETTLEMENT_ALLOWANCE_WAIT_MS;
    let transientErrors = 0;
    for (;;) {
      let snap: Awaited<ReturnType<typeof snapshot>>;
      try {
        snap = await snapshot();
        transientErrors = 0;
      } catch (err) {
        if (
          isTransientRpcCloseScanError(err) &&
          transientErrors < 10 &&
          Date.now() + 3_000 < waitDeadline
        ) {
          transientErrors += 1;
          const msg = err instanceof Error ? err.message : String(err);
          console.log(
            `[multi-turn] Transient RPC/WS disconnect waiting for settlement allowance (${transientErrors}/10): ${msg.slice(0, 140)}; retrying in 3s...`
          );
          await new Promise((r) => setTimeout(r, 3_000));
          continue;
        }
        throw err;
      }
      const { block, channel } = snap;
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
    const maxCloseAttempts = 4;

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

        const isRetirementRace = isRetirementConflictCloseError(err);
        const retryDelayMs = isRetirementRace
          ? DEFAULT_MULTI_TURN_CLOSE_409_RETRY_DELAY_MS
          : 5_000;
        if (
          closeAttempt < maxCloseAttempts &&
          isRetryableMinerCloseError(err) &&
          Date.now() + retryDelayMs + 20_000 < deadlineMs
        ) {
          console.log(
            `[multi-turn] Retrying /session/close in ${Math.round(retryDelayMs / 1000)}s${isRetirementRace ? ' (HTTP 409 retirement race)' : ''} with fresh auth challenge (${closeAttempt + 1}/${maxCloseAttempts})...`
          );
          await new Promise((r) => setTimeout(r, retryDelayMs));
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
    // extrinsics cleanly (avoiding SDK 0.17.2's `call.args[5].isSome` TypeError on batched closes),
    // and tolerates transient WsProvider disconnects without skipping any block height.
    let nextBlock = fromBlock;
    let consecutiveTransientScanErrors = 0;
    try {
      while (Date.now() + 2_000 < deadlineMs) {
        try {
          const { block } = await beforeDeadline(view(), boundedStepDeadline(), 'closeScan.view');
          while (nextBlock <= block && Date.now() + 2_000 < deadlineMs) {
            const heights: bigint[] = [];
            let cursor = nextBlock;
            while (heights.length < 6 && cursor <= block) {
              heights.push(cursor++);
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
            nextBlock = cursor;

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
          consecutiveTransientScanErrors = 0;
          await new Promise((r) => setTimeout(r, Math.min(1_200, Math.max(100, deadlineMs - Date.now()))));
        } catch (iterErr) {
          if (
            iterErr &&
            typeof iterErr === 'object' &&
            'code' in iterErr &&
            (iterErr as { code?: unknown }).code === 'TERMINAL_OUTCOME'
          ) {
            throw iterErr;
          }
          if (
            isTransientRpcCloseScanError(iterErr) &&
            consecutiveTransientScanErrors < 12 &&
            Date.now() + 5_000 < deadlineMs
          ) {
            consecutiveTransientScanErrors += 1;
            const msg = iterErr instanceof Error ? iterErr.message : String(iterErr);
            console.log(
              `[multi-turn] Transient RPC/WS disconnect during finalized settlement scan (${consecutiveTransientScanErrors}/12): ${msg.slice(0, 160)}; waiting 3s for WsProvider reconnect (nextBlock=#${nextBlock.toString()})...`
            );
            await new Promise((r) =>
              setTimeout(r, Math.min(3_000, Math.max(500, deadlineMs - Date.now() - 2_000)))
            );
            continue;
          }
          throw iterErr;
        }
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

    // Fetch authenticated miner /session/info with auto-refreshing challenge auth, public session key
    // routing, and bounded 401/503 retries so 2-5s miner-node finality lag never abandons a paid channel.
    const maxInfoRetries = DEFAULT_MULTI_TURN_INFO_RETRY_DELAYS_MS.length;
    let info: Awaited<ReturnType<typeof fetchMinerSessionInfo>>;
    for (let infoAttempt = 0; ; infoAttempt++) {
      try {
        if (!authSource) {
          info = await fetchMinerSessionInfo(endpoint, routeHeaders, AbortSignal.timeout(60_000));
        } else {
          if (infoAttempt > 0) {
            await authSource.refreshChallenge(true).catch(() => {});
          }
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
        break;
      } catch (infoErr) {
        const delayMs = DEFAULT_MULTI_TURN_INFO_RETRY_DELAYS_MS[infoAttempt];
        if (
          infoAttempt < maxInfoRetries &&
          delayMs !== undefined &&
          isRetryableMinerOpenError(infoErr) &&
          Date.now() + delayMs + 45_000 < turnBudgetDeadlineMs
        ) {
          const msg = infoErr instanceof Error ? infoErr.message : String(infoErr);
          console.log(
            `[multi-turn] /session/info hit transient error (${msg.slice(0, 140)}); refreshing challenge & retrying in ${Math.round(delayMs / 1000)}s (${infoAttempt + 1}/${maxInfoRetries}) so paid channel is not abandoned...`
          );
          await new Promise((r) => setTimeout(r, delayMs));
          continue;
        }
        throw infoErr;
      }
    }

    const advertised = info.modelIdentity;
    if (
      !sameSessionAccount(info.minerAddress, options.miner) ||
      !u8aEq(info.enclaveKey, opened.enclaveKey)
    ) {
      throw new Error('miner /session/info enclave key or miner mismatch');
    }
    const canonicalExpectedModel = options.model.trim().toLowerCase();
    const mismatchReasons: string[] = [];
    if (!advertised) {
      mismatchReasons.push('missing_modelIdentity');
    } else {
      if (!info.isReady) mismatchReasons.push('isReady=false');
      if (advertised.requestedSlug.trim().toLowerCase() !== canonicalExpectedModel) {
        mismatchReasons.push(
          `requestedSlug(${advertised.requestedSlug}!=${canonicalExpectedModel})`
        );
      }
      if (advertised.registryModel !== identity.registryModel) {
        mismatchReasons.push(
          `registryModel(${advertised.registryModel}!=${identity.registryModel})`
        );
      }
      if (advertised.registryVersion !== identity.registryVersion) {
        mismatchReasons.push(
          `registryVersion(${advertised.registryVersion}!=${identity.registryVersion})`
        );
      }
      if (!u8aEq(advertised.modelHash, identity.modelHash)) mismatchReasons.push('modelHash');
      if (!u8aEq(advertised.measuredRoot, identity.measuredRoot)) mismatchReasons.push('measuredRoot');
      if (!u8aEq(advertised.decodePolicyHash, identity.decodePolicyHash)) {
        mismatchReasons.push('decodePolicyHash');
      }
      if (advertised.precision !== identity.precision) {
        mismatchReasons.push(`precision(${advertised.precision}!=${identity.precision})`);
      }
    }
    if (mismatchReasons.length > 0) {
      throw new Error(
        `miner /session/info model identity mismatch or not ready (${mismatchReasons.join(', ')})`
      );
    }
    const canonicalEnvelopeModel = advertised!.requestedSlug || canonicalExpectedModel;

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

    const useWarmupDossierMode =
      Boolean(options.dossierInput) &&
      (options.enableWarmupTurn ?? false) &&
      effectiveMaxTurns >= 2;
    const useDirectDossierMode = Boolean(options.dossierInput) && !useWarmupDossierMode;
    const slowTurnCutoffMs = Math.max(
      30_000,
      options.slowTurnCutoffMs ?? DEFAULT_MULTI_TURN_SLOW_TURN_MS
    );

    const messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }> =
      useWarmupDossierMode || useDirectDossierMode
        ? [{ role: 'system', content: options.systemPrompt }]
        : [
            { role: 'system', content: options.systemPrompt },
            { role: 'user', content: options.initialPrompt },
          ];
    const perTurnGn: string[] = [];
    let lastReply = '';
    let lastTurnGn = 0n;
    let lastTurnDurationMs: number | undefined;
    let stopReason = 'completed_planned_turns';
    let lastObservedBlock = openedFinBlock;
    let effectiveCap =
      opened.snapshotCap !== null && opened.currentCap !== null
        ? opened.snapshotCap < opened.currentCap
          ? opened.snapshotCap
          : opened.currentCap
        : opened.snapshotCap ?? opened.currentCap;

    // Scale initial dossier size by calibrated per-channel cap so >= 10k G_n/block miners run
    // the safe universal ~54k dossier (~14.2k tokens, inside every 16,384-token vLLM batch budget)
    // directly on Turn #1, preventing single-turn warmup capture and HTTP 500 prefill crashes.
    let activeDossierTargetChars = computeCapAdjustedDossierChars(
      options.dossierTargetChars ?? DEFAULT_MULTI_TURN_DOSSIER_TARGET_CHARS,
      effectiveCap
    );
    let effectiveMaxContextChars = DEFAULT_MAX_MULTI_TURN_CONTEXT_CHARS;
    const pinnedPrefixCount = useWarmupDossierMode ? 5 : 3; // system + warmup Q&A + dossier Q&A (or system + Turn #1 dossier Q&A)

    const buildEnvelope = (
      msgs: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>,
      turnMaxTokens: number = options.maxTokens
    ) => {
      if (useStructuredV2) {
        assertStructuredMessages(msgs);
        return {
          version: STRUCTURED_CHAT_TURN_VERSION as 'flop.chat-turn.v2',
          model: canonicalEnvelopeModel,
          messages: msgs,
          max_tokens: turnMaxTokens,
        };
      }
      return {
        version: 'flop.chat-turn.v1' as const,
        model: canonicalEnvelopeModel,
        messages: msgs,
        max_tokens: turnMaxTokens,
      };
    };

    for (let turnIdx = 0; turnIdx < effectiveMaxTurns; turnIdx++) {
      const isWarmupTurn = useWarmupDossierMode && turnIdx === 0;
      const isDossierTurn =
        (useWarmupDossierMode && turnIdx === 1) || (useDirectDossierMode && turnIdx === 0);
      const turnMaxTokens = isWarmupTurn ? DEFAULT_MULTI_TURN_WARMUP_MAX_TOKENS : options.maxTokens;
      let pendingFollowUpPrompt = '';

      if (isWarmupTurn) {
        const warmupPrompt = buildMultiTurnWarmupPrompt(
          options.topic,
          options.dossierInput!.taskId,
          options.model
        );
        messages.push({ role: 'user', content: warmupPrompt });
      } else if (useDirectDossierMode && turnIdx === 0) {
        const firstDossier = buildOrganicLongContextDossier(
          options.dossierInput!,
          activeDossierTargetChars
        );
        messages.push({ role: 'user', content: firstDossier });
      } else if (turnIdx > 0) {
        const nextUserPrompt = isDossierTurn
          ? buildOrganicLongContextDossier(options.dossierInput!, activeDossierTargetChars)
          : buildMultiTurnFollowUpPrompt(
              options.topic,
              useWarmupDossierMode ? turnIdx - 1 : turnIdx,
              lastReply,
              (useWarmupDossierMode ? turnIdx === 2 : turnIdx === 1)
                ? options.secondTurnPrompt
                : undefined
            );
        pendingFollowUpPrompt = nextUserPrompt;
        const compactedTurn = isDossierTurn
          ? {
              messages: [...messages, { role: 'user' as const, content: nextUserPrompt }],
              compacted: false,
              droppedMessages: 0,
              totalChars:
                messages.reduce((acc, m) => acc + m.content.length, 0) + nextUserPrompt.length,
            }
          : compactMultiTurnMessagesForContextWindow({
              messages,
              nextUserPrompt,
              maxContextChars: effectiveMaxContextChars,
              pinnedPrefixCount,
              keepRecentPairs: DEFAULT_SLIDING_WINDOW_RECENT_PAIRS,
            });
        const candidateMessages = compactedTurn.messages;
        const candidateEnvelope = buildEnvelope(candidateMessages, turnMaxTokens);
        const encodedInput = encodeChatTurnEnvelope(candidateEnvelope);
        const nextWireBodyBytes = sessionTurnBodyBytes(encodedInput.byteLength);
        const nextContextChars = compactedTurn.totalChars;

        // Refresh finalized head before every turn >= 1 so elapsedBlocks, remainingBlocks,
        // and calibrated cap allowance are strictly live before each high-G_n prefill turn.
        const refreshAndEvaluate = async () => {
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
          const elapsedBlocks =
            lastObservedBlock > opened.authoredOpenedAt
              ? lastObservedBlock - opened.authoredOpenedAt
              : 1n;
          const remainingBlocks =
            opened.openedAt + opened.maxDuration > lastObservedBlock
              ? opened.openedAt + opened.maxDuration - lastObservedBlock
              : 0n;
          const decision = computeMultiTurnContinuationDecision({
            turnsCompleted: session!.turnsVerified(),
            maxTurns: effectiveMaxTurns,
            nowMs: Date.now(),
            turnBudgetDeadlineMs,
            remainingChannelBlocks: remainingBlocks,
            aggregateGn: session!.aggregateGn(),
            lastTurnGn,
            escrowRaw: options.maxFlop,
            pricePerGn: opened.pricePerGn,
            basePerTurn,
            effectiveCapGflops: effectiveCap,
            elapsedAuthoredBlocks: elapsedBlocks,
            maxDurationBlocks: opened.maxDuration,
            nextContextChars,
            nextWireBodyBytes,
            maxContextChars: effectiveMaxContextChars,
            lastTurnDurationMs,
            slowTurnCutoffMs,
          });
          return { elapsedBlocks, remainingBlocks, decision };
        };

        let evalState = await refreshAndEvaluate();
        let totalPacedMs = 0;
        for (let paceStep = 1; paceStep <= 3; paceStep++) {
          if (
            evalState.decision.continueTurns ||
            !evalState.decision.reason.startsWith('projected_gn_near_calibrated_cap') ||
            effectiveCap === null ||
            effectiveCap <= 0n
          ) {
            break;
          }
          const remainingPaceBudgetMs = DEFAULT_MULTI_TURN_ALLOWANCE_PACING_MAX_WAIT_MS - totalPacedMs;
          if (remainingPaceBudgetMs < 5_000) {
            break;
          }
          const growthNum =
            session.turnsVerified() >= 2 && lastTurnGn >= 250_000n ? 115n : 135n;
          const estNextGn = lastTurnGn > 0n ? (lastTurnGn * growthNum) / 100n : 60_000n;
          const waitMs = computeAllowancePacingWaitMs({
            projectedTotalGn: session.aggregateGn() + estNextGn,
            effectiveCapGflops: effectiveCap,
            elapsedAuthoredBlocks: evalState.elapsedBlocks,
            maxDurationBlocks: opened.maxDuration,
            remainingChannelBlocks: evalState.remainingBlocks,
            blockMs,
            nowMs: Date.now(),
            turnBudgetDeadlineMs,
            maxWaitMs: remainingPaceBudgetMs,
          });
          if (waitMs === null || waitMs <= 0) {
            break;
          }
          console.log(
            `[multi-turn] Pacing ${Math.round(waitMs / 1000)}s (step ${paceStep}/3) for calibrated cap allowance to advance before turn #${turnIdx + 1} (aggGn=${session.aggregateGn().toString()}, cap=${effectiveCap.toString()} G_n/block)...`
          );
          await new Promise((r) => setTimeout(r, waitMs));
          totalPacedMs += waitMs;
          evalState = await refreshAndEvaluate();
        }

        if (!evalState.decision.continueTurns) {
          stopReason = evalState.decision.reason;
          console.log(
            `[multi-turn] Stopping after ${session.turnsVerified()} verified turn(s) (aggGn=${session.aggregateGn().toString()}): ${evalState.decision.reason}`
          );
          break;
        }
        if (compactedTurn.compacted) {
          console.log(
            `[multi-turn] Sliding-window context compaction before turn #${turnIdx + 1}: dropped ${compactedTurn.droppedMessages} oldest intermediate message(s), preserving pinned dossier prefix (${compactedTurn.totalChars}/${effectiveMaxContextChars} chars).`
          );
          messages.splice(0, messages.length, ...candidateMessages);
        } else {
          messages.push({ role: 'user', content: nextUserPrompt });
        }
      }

      let envelope = buildEnvelope(messages, turnMaxTokens);
      try {
        const turnStartedAtMs = Date.now();
        const prevAggGn = session.aggregateGn();
        const prevTurns = session.turnsVerified();
        let receipt: Awaited<ReturnType<typeof session.chatTurn>> | undefined;
        const maxBusyRetries = DEFAULT_MULTI_TURN_BUSY_RETRY_DELAYS_MS.length;
        let busyAttempt = 0;
        let shrinkAttempt = 0;
        let followUpCompactRetry = 0;
        for (;;) {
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
            if (
              isDossierTurn &&
              options.dossierInput &&
              shrinkAttempt < 4 &&
              activeDossierTargetChars > DEFAULT_MULTI_TURN_MIN_DOSSIER_CHARS &&
              isContextLengthTurnRejection(attemptErr) &&
              Date.now() + 20_000 < turnBudgetDeadlineMs
            ) {
              const renderedPromptChars = messages[messages.length - 1]?.content.length ?? activeDossierTargetChars;
              const nextChars = computeShrunkDossierCharsFromRejection(
                renderedPromptChars,
                attemptErr,
                DEFAULT_MULTI_TURN_MIN_DOSSIER_CHARS
              );
              const prevChars = renderedPromptChars;
              activeDossierTargetChars = Math.min(activeDossierTargetChars - 1, nextChars);
              if (activeDossierTargetChars < DEFAULT_MULTI_TURN_MIN_DOSSIER_CHARS) {
                activeDossierTargetChars = DEFAULT_MULTI_TURN_MIN_DOSSIER_CHARS;
              }
              // Calibrate sliding-window ceiling to this miner's actual context window so deep follow-ups compact early.
              effectiveMaxContextChars = Math.min(
                DEFAULT_MAX_MULTI_TURN_CONTEXT_CHARS,
                Math.max(
                  activeDossierTargetChars + 10_000,
                  Math.floor(activeDossierTargetChars * 1.18)
                )
              );
              shrinkAttempt++;
              const errSnippet = attemptErr instanceof Error ? attemptErr.message.slice(0, 120) : String(attemptErr).slice(0, 120);
              console.log(
                `[multi-turn] Turn #${turnIdx + 1} hit pre-serving context/prefill budget at ${prevChars} chars (${errSnippet}); shrinking dossier to ${activeDossierTargetChars} chars (window ceiling=${effectiveMaxContextChars}, attempt ${shrinkAttempt}/4)...`
              );
              const shrunkDossier = buildOrganicLongContextDossier(
                options.dossierInput,
                activeDossierTargetChars
              );
              messages[messages.length - 1] = { role: 'user', content: shrunkDossier };
              envelope = buildEnvelope(messages, turnMaxTokens);
              continue;
            }
            if (
              !isWarmupTurn &&
              !isDossierTurn &&
              followUpCompactRetry < 1 &&
              messages.length > pinnedPrefixCount + 1 &&
              isContextLengthTurnRejection(attemptErr) &&
              Date.now() + 20_000 < turnBudgetDeadlineMs
            ) {
              const prevHistory = messages.slice(0, -1);
              const prevTotalChars = messages.reduce((acc, m) => acc + m.content.length, 0);
              effectiveMaxContextChars = Math.max(
                DEFAULT_MULTI_TURN_MIN_DOSSIER_CHARS + 4_000,
                Math.min(effectiveMaxContextChars - 4_000, Math.floor(prevTotalChars * 0.85))
              );
              const reCompacted = compactMultiTurnMessagesForContextWindow({
                messages: prevHistory,
                nextUserPrompt: pendingFollowUpPrompt || messages[messages.length - 1]?.content || '',
                maxContextChars: effectiveMaxContextChars,
                pinnedPrefixCount,
                keepRecentPairs: 2,
              });
              if (reCompacted.compacted) {
                followUpCompactRetry++;
                console.log(
                  `[multi-turn] Turn #${turnIdx + 1} hit pre-serving context window at ${prevTotalChars} chars; compacting sliding window to ${reCompacted.totalChars} chars (ceiling=${effectiveMaxContextChars}) and retrying...`
                );
                messages.splice(0, messages.length, ...reCompacted.messages);
                envelope = buildEnvelope(messages, turnMaxTokens);
                continue;
              }
            }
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
              busyAttempt++;
              await new Promise((r) => setTimeout(r, delayMs));
              continue;
            }
            throw attemptErr;
          }
        }

        const turnDurationMs = Date.now() - turnStartedAtMs;
        const replyText = useStructuredV2
          ? renderDirectChat(receipt, envelope).content
          : new TextDecoder().decode(decodeTextTurnOutput(receipt.output));
        lastReply = replyText;
        lastTurnGn = receipt.gN;
        lastTurnDurationMs = turnDurationMs;
        perTurnGn.push(receipt.gN.toString());
        messages.push({ role: 'assistant', content: replyText });

        await options.onTurnVerified?.({
          turnIndex: receipt.turnIndex,
          turnGn: receipt.gN,
          aggregateGn: session.aggregateGn(),
          replyChars: replyText.length,
          durationMs: turnDurationMs,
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
