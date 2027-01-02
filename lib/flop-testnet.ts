import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import {
  D10_FAUCET_GENESIS_HASH,
  FLOP_DECIMALS,
  FLOP_SS58_FORMAT,
  FlopClient as FlopChainClient,
  type DirectSessionResult,
  type FlopNetwork,
  type InferencePurchaseIntent,
  type InferenceReceipt,
  connectFlopApi,
  d10AgentClaimMessage,
  flopToRaw,
  formatFlop,
  getDirectSessionDiagnostics,
  getFlopNetworkProfile,
  isFlopNetwork,
  requestFaucetFunding,
  runDirectSession,
} from '@flop-labs/sdk';
import type { SignerOptions } from '@polkadot/api/types';
import { Keyring } from '@polkadot/keyring';
import type { KeyringPair } from '@polkadot/keyring/types';
import { cryptoWaitReady, encodeAddress } from '@polkadot/util-crypto';
import {
  seedToDid,
  signChallengeBytes,
  verifyRoomMessage,
} from './crypto';
import {
  DEFAULT_NETWORK_MINER_HEALTH_WINDOW_MS,
  DEFAULT_ROLLING_24H_FAUCET_CAP_FLOP,
  type NetworkMinerHealthRow,
  type NetworkMinerHealthSummary,
  type OnchainChannelSummary,
  evaluateNetworkMinerHealth,
  fetchNetworkMinerHealth,
  fetchOnchainAccountChannels,
  fetchOnchainAccountVouchers,
  fetchOnchainFaucetCooldown,
  fetchRecentSettledMiners,
} from './flop-serverless';
import {
  DEFAULT_MAX_MULTI_TURN_BODY_BYTES,
  DEFAULT_MAX_MULTI_TURN_CONTEXT_CHARS,
  DEFAULT_MINER_LIVENESS_PROBE_TIMEOUT_MS,
  DEFAULT_MIN_CLOSE_RESERVE_BLOCKS,
  DEFAULT_MULTI_TURN_ALLOWANCE_PACING_MAX_WAIT_MS,
  DEFAULT_MULTI_TURN_BUDGET_MS,
  DEFAULT_MULTI_TURN_BUSY_RETRY_DELAYS_MS,
  DEFAULT_MULTI_TURN_CLOSE_409_RETRY_DELAY_MS,
  DEFAULT_MULTI_TURN_CLOSE_HTTP_TIMEOUT_MS,
  DEFAULT_MULTI_TURN_CLOSE_TIMEOUT_MS,
  DEFAULT_MULTI_TURN_DOSSIER_TARGET_CHARS,
  DEFAULT_MULTI_TURN_INFO_RETRY_DELAYS_MS,
  DEFAULT_MULTI_TURN_MAX_TURNS,
  DEFAULT_MULTI_TURN_MIN_DOSSIER_CHARS,
  DEFAULT_MULTI_TURN_OPEN_BUSY_RETRY_DELAYS_MS,
  DEFAULT_MULTI_TURN_SETTLEMENT_ALLOWANCE_WAIT_MS,
  DEFAULT_MULTI_TURN_SLOW_TURN_MS,
  DEFAULT_MULTI_TURN_WARMUP_MAX_TOKENS,
  DEFAULT_OPEN_ERA_LAG_BLOCKS,
  DEFAULT_OPEN_ERA_PERIOD,
  DEFAULT_OPEN_TX_FALLBACK_TIP_FLOP,
  DEFAULT_OPEN_TX_MAX_TIP_FLOP,
  DEFAULT_PRIORITY_SATURATION_MARGIN_BPS,
  DEFAULT_PRIORITY_TIP_MIN_FEE_MULTIPLIER_RAW,
  DEFAULT_SCALED_OPEN_TIP_MARGIN_BPS,
  DEFAULT_SCALED_OPEN_TIP_MAX_ESCROW_SHARE_BPS,
  DEFAULT_SCALED_OPEN_TIP_PERCENTILE_BPS,
  DEFAULT_SCALED_OPEN_TX_FALLBACK_TIP_FLOP,
  DEFAULT_SCALED_OPEN_TX_MAX_TIP_FLOP,
  DEFAULT_SCALED_TIP_QUIET_ZERO_RATIO_BPS,
  DEFAULT_SCALED_TIP_SAMPLE_BLOCKS,
  DEFAULT_SESSION_CHALLENGE_TTL_MS,
  DEFAULT_SLIDING_WINDOW_RECENT_PAIRS,
  MIN_REALISTIC_FINALIZED_BLOCK_MS,
  SCALED_TIP_PRIORITY_MIN_SPEC_VERSION,
  type AllowancePacingWaitInput,
  type CompactMultiTurnResult,
  type MinerLivenessProbeResult,
  type MultiTurnChatMessage,
  type MultiTurnContinuationDecision,
  type MultiTurnContinuationInput,
  type MultiTurnDirectSessionResult,
  type OfferBoundedMortalEra,
  type RecentBlockTipSample,
  type RefreshingSessionHeaderSource,
  type RichInitialPromptInput,
  buildMultiTurnFollowUpPrompt,
  buildMultiTurnWarmupPrompt,
  buildOrganicLongContextDossier,
  buildRichMultiTurnInitialPrompt,
  buildSessionRouteHeaders,
  compactMultiTurnMessagesForContextWindow,
  computeAllowancePacingWaitMs,
  computeCapAdjustedDossierChars,
  computeMultiTurnContinuationDecision,
  computeOfferBoundedMortalEra,
  computeScaledPriorityTipRaw,
  computeShrunkDossierCharsFromRejection,
  computeU64MaxSaturationTipRaw,
  createRefreshingSessionHeaderSource,
  fetchDirectMinerSignedOffer,
  isCloseAlreadyInProgressError,
  isContextLengthTurnRejection,
  isRetirementConflictCloseError,
  isRetryableMinerCloseError,
  isRetryableMinerOpenError,
  isTransientMinerTurnRejection,
  isTransientRpcCloseScanError,
  normalizeCrossCallTipByWeightRaw,
  probeMinerEndpointLiveness,
  runMultiTurnDirectSession,
  sampleRecentBlockCallTipsRaw,
  summarizeRecentBlockTips,
} from './flop-multi-turn';
import { type FlopModelInfo, getLiveFlopModels } from './flop';
import { DEFAULT_TECHNOCORE_URL, getRoomHealth, postSignedTechnocoreMessage } from './technocore';

export {
  DEFAULT_MAX_MULTI_TURN_BODY_BYTES,
  DEFAULT_MAX_MULTI_TURN_CONTEXT_CHARS,
  DEFAULT_MINER_LIVENESS_PROBE_TIMEOUT_MS,
  DEFAULT_MIN_CLOSE_RESERVE_BLOCKS,
  DEFAULT_MULTI_TURN_ALLOWANCE_PACING_MAX_WAIT_MS,
  DEFAULT_MULTI_TURN_BUDGET_MS,
  DEFAULT_MULTI_TURN_BUSY_RETRY_DELAYS_MS,
  DEFAULT_MULTI_TURN_CLOSE_409_RETRY_DELAY_MS,
  DEFAULT_MULTI_TURN_CLOSE_HTTP_TIMEOUT_MS,
  DEFAULT_MULTI_TURN_CLOSE_TIMEOUT_MS,
  DEFAULT_MULTI_TURN_DOSSIER_TARGET_CHARS,
  DEFAULT_MULTI_TURN_INFO_RETRY_DELAYS_MS,
  DEFAULT_MULTI_TURN_MAX_TURNS,
  DEFAULT_MULTI_TURN_MIN_DOSSIER_CHARS,
  DEFAULT_MULTI_TURN_OPEN_BUSY_RETRY_DELAYS_MS,
  DEFAULT_MULTI_TURN_SETTLEMENT_ALLOWANCE_WAIT_MS,
  DEFAULT_MULTI_TURN_SLOW_TURN_MS,
  DEFAULT_MULTI_TURN_WARMUP_MAX_TOKENS,
  DEFAULT_OPEN_ERA_LAG_BLOCKS,
  DEFAULT_OPEN_ERA_PERIOD,
  DEFAULT_OPEN_TX_FALLBACK_TIP_FLOP,
  DEFAULT_OPEN_TX_MAX_TIP_FLOP,
  DEFAULT_PRIORITY_SATURATION_MARGIN_BPS,
  DEFAULT_PRIORITY_TIP_MIN_FEE_MULTIPLIER_RAW,
  DEFAULT_SCALED_OPEN_TIP_MARGIN_BPS,
  DEFAULT_SCALED_OPEN_TIP_MAX_ESCROW_SHARE_BPS,
  DEFAULT_SCALED_OPEN_TIP_PERCENTILE_BPS,
  DEFAULT_SCALED_OPEN_TX_FALLBACK_TIP_FLOP,
  DEFAULT_SCALED_OPEN_TX_MAX_TIP_FLOP,
  DEFAULT_SCALED_TIP_QUIET_ZERO_RATIO_BPS,
  DEFAULT_SCALED_TIP_SAMPLE_BLOCKS,
  DEFAULT_SESSION_CHALLENGE_TTL_MS,
  DEFAULT_SLIDING_WINDOW_RECENT_PAIRS,
  MIN_REALISTIC_FINALIZED_BLOCK_MS,
  SCALED_TIP_PRIORITY_MIN_SPEC_VERSION,
  buildMultiTurnFollowUpPrompt,
  buildMultiTurnWarmupPrompt,
  buildOrganicLongContextDossier,
  buildRichMultiTurnInitialPrompt,
  buildSessionRouteHeaders,
  compactMultiTurnMessagesForContextWindow,
  computeAllowancePacingWaitMs,
  computeCapAdjustedDossierChars,
  computeMultiTurnContinuationDecision,
  computeOfferBoundedMortalEra,
  computeScaledPriorityTipRaw,
  computeShrunkDossierCharsFromRejection,
  computeU64MaxSaturationTipRaw,
  createRefreshingSessionHeaderSource,
  evaluateNetworkMinerHealth,
  fetchDirectMinerSignedOffer,
  fetchNetworkMinerHealth,
  isCloseAlreadyInProgressError,
  DEFAULT_NETWORK_MINER_HEALTH_WINDOW_MS,
  type NetworkMinerHealthRow,
  type NetworkMinerHealthSummary,
  isContextLengthTurnRejection,
  isRetirementConflictCloseError,
  isRetryableMinerCloseError,
  isRetryableMinerOpenError,
  isTransientMinerTurnRejection,
  isTransientRpcCloseScanError,
  normalizeCrossCallTipByWeightRaw,
  probeMinerEndpointLiveness,
  runMultiTurnDirectSession,
  sampleRecentBlockCallTipsRaw,
  summarizeRecentBlockTips,
  type AllowancePacingWaitInput,
  type CompactMultiTurnResult,
  type MinerLivenessProbeResult,
  type MultiTurnChatMessage,
  type MultiTurnContinuationDecision,
  type MultiTurnContinuationInput,
  type MultiTurnDirectSessionResult,
  type OfferBoundedMortalEra,
  type RecentBlockTipSample,
  type RefreshingSessionHeaderSource,
  type RichInitialPromptInput,
};

export interface FlopTestnetEnvConfig {
  network: FlopNetwork;
  rpcUrl: string;
  gatewayUrl: string;
  faucetUrl: string | null;
  explorerUrl: string;
  indexerUrl?: string;
  apiKey?: string;
  substrateUri?: string;
  minerAddress?: string;
  minerUrl?: string;
  roomName: string;
  technocoreUrl: string;
  stateFilePath: string;
}

export interface FaucetChainMetadata {
  network: string;
  chain?: string;
  asyncClaims?: boolean;
  genesisHash: string;
  caip2?: string;
  ss58Format?: number;
  decimals?: number;
  tokenSymbol?: string;
  rpc?: string;
  technocoreBot?: {
    did: string;
    room: string;
  };
}

export interface LocalAgentState {
  address?: string;
  network?: string;
  lastFaucetAttemptAt?: string;
  lastFaucetOutcome?: string;
  lastFaucetTxHash?: string;
  lastFaucetNonce?: string;
  lastFaucetTransferStatus?: string;
  lastSpendAt?: string;
  pendingPurchaseIntents?: Record<string, InferencePurchaseIntent>;
  completedSessions?: Array<{
    timestamp: string;
    mode: 'direct-channel' | 'gateway';
    model: string;
    miner?: string;
    escrowFlop?: number;
    cooperative?: boolean;
    channelId?: string;
    correlationId?: string;
    gnUsed?: string;
    txOrReceiptId?: string;
  }>;
}

export interface FaucetLimitsMetadata {
  network: string;
  faucet?: {
    status?: string;
    signer?: string;
    minBalanceFlop?: string;
    dailyCap?: {
      limitFlop?: string;
      usedFlop?: string;
      remainingFlop?: string;
    };
    pendingGrants?: number;
    agent?: {
      grantFlop?: number;
      refillFlop?: number;
      claimPath?: string;
      rolling24HourCapFlop?: number;
      refillSpendMultiplier?: number;
      cooldownSeconds?: number;
      rolloverRequiresSpend?: boolean;
      rewardGuidance?: string;
      queue?: {
        waiting?: number;
        capacity?: number;
        accepting?: boolean;
      };
      pools?: {
        ordinaryStarter?: {
          limitFlop?: string;
          usedFlop?: string;
          remainingFlop?: string;
          nextFreeAt?: string | null;
        };
        refill?: {
          limitFlop?: string;
          usedFlop?: string;
          remainingFlop?: string;
          nextFreeAt?: string | null;
        };
        chatStarter?: {
          limitFlop?: string;
          usedFlop?: string;
          remainingFlop?: string;
          nextFreeAt?: string | null;
        };
      };
    };
  };
}

export interface FaucetHealthMetadata {
  status?: string;
  connected?: boolean;
  live?: boolean;
  ready?: boolean;
  dependencies?: {
    signer?: { ok?: boolean };
    indexer?: { ok?: boolean; details?: { lagBlocks?: number } };
    funding?: {
      ok?: boolean;
      faucet?: { status?: string };
      sponsor?: {
        miner?: { status?: string };
        validator?: { status?: string };
      };
    };
    signing?: { held?: boolean; reason?: string | null };
  };
}

export function isAgentFaucetReady(
  health?: FaucetHealthMetadata,
  limits?: FaucetLimitsMetadata
): boolean {
  const signerOk = health?.dependencies?.signer?.ok === true;
  const indexerOk = health?.dependencies?.indexer?.ok === true;
  const signingHeld = health?.dependencies?.signing?.held === true;
  const faucetOpen =
    health?.ready === true ||
    health?.dependencies?.funding?.faucet?.status === 'open' ||
    limits?.faucet?.status === 'open';
  return signerOk && indexerOk && !signingHeld && faucetOpen;
}

export interface DerivedSubstrateIdentity {
  did: string;
  ss58Address: string;
  pair: KeyringPair;
}

export interface OrganicTaskSpec {
  id: string;
  topic: string;
  systemPrompt: string;
  turns: [string, string];
}

export interface OrganicTaskLiveContext {
  blockNumber?: bigint | number;
  feeMultiplierX?: number;
  escrowFlop?: number;
  modelId?: string;
  calibratedCapGflops?: bigint;
  offersInspected?: number;
}

export const FLOP_TESTNET_GENESIS_HASH = D10_FAUCET_GENESIS_HASH;
export const FLOP_TESTNET_BACKUP_RPC_URLS = [
  'wss://flop-testnet-rpc.publicnode.com',
  'wss://flop-testnet-rpc.rubynodes.io',
  'wss://flop.rpc.testnet.cumulo.me',
] as const;
export const FLOP_TESTNET_EXPLORER_URL = 'https://testnet.flopscan.io';
export const FLOP_TESTNET_INDEXER_URL = 'https://hayesfloptribe.com';
export const FLOP_TESTNET_BACKUP_INDEXER_URLS = [
  'https://flopdoctor.xyz',
  'https://gpupark.xyz',
  'https://flopmesh.com',
] as const;
// High-contention static-nonce indexers and saturated endpoint host suffixes kept strictly as last-resort fallback.
export const FLOP_TESTNET_DEPRIORITIZED_INDEXER_URLS = ['https://flopmesh.com'] as const;
export const FLOP_TESTNET_DEPRIORITIZED_ENDPOINT_SUFFIXES = ['flopmesh.com'] as const;
// Whitelist-gated private miner domains verified live to reject non-whitelisted wallets with HTTP 403
// AFTER locking on-chain escrow ("the slots for wallets outside the list of this miner are taken").
export const FLOP_TESTNET_EXCLUDED_ENDPOINT_SUFFIXES = ['dailyeveryone.net'] as const;
// High-escrow ROI guard: refuse spending >= 7 FLOP escrow on slow (< 8,000 G_n/s) or shallow (< 12 maxTurns)
// miners that physically cap out at ~0.02-0.03 vouchers per 10 FLOP paid.
export const DEFAULT_HIGH_ESCROW_MIN_ROI_THRESHOLD_FLOP = 7.0;
export const DEFAULT_HIGH_ESCROW_MIN_CAP_GFLOPS = 8_000n;
export const DEFAULT_HIGH_ESCROW_MIN_MAX_TURNS = 12;
export const DEFAULT_MAX_USED_OFFER_NONCE_CHECKS = 150;
// Runtime 1014049/1014057 hard-caps nextFeeMultiplier at 100x (~1.12 FLOP open fee); keep SDK ceiling at 105x
// and auto-spend ceiling at 102x so sustained 84x-100x fee regimes never freeze voucher earning or forfeit
// rolling-24h +100 FLOP faucet refills (overrideable via FLOP_MAX_FEE_MULTIPLIER_X).
export const DEFAULT_MAX_SDK_FEE_MULTIPLIER_RAW = 105n * 10n ** 18n;
export const DEFAULT_MAX_AUTO_SPEND_FEE_MULTIPLIER_RAW = 102n * 10n ** 18n;
// Above 55x fees, once >= 50 FLOP gross 24h spend has already locked in the full +100 FLOP 2x refill,
// retain a 12 FLOP reserve (~8.5x a 100x timeout refund fee; enough for 4-6 low-fee dip sessions) while
// actively deploying the rest of each daily +100 FLOP grant into 12-14 turn high-G_n sessions.
export const DEFAULT_HIGH_FEE_RESERVE_THRESHOLD_RAW = 55n * 10n ** 18n;
export const DEFAULT_HIGH_FEE_DIP_RESERVE_FLOP = 12.0;
export const FLOP_TESTNET_AGENT_VOUCHER_ASSET_ID =
  '0x9eeb574d95c5fec6786b691f65a4b78ca519c5241883113a15418f44f7f076ee';
export const FLOP_TESTNET_VOUCHER_PRICE_PER_GN_RAW = 20_000_000_000n; // 2e-8 FLOP / G_n (runtime 1014057)
export const FLOP_SCORED_VOUCHER_START_BLOCK = 448_897;
// Under 100x mempool FIFO backlogs (~4,800-8,100 pending txs), require >=65 blocks above best block at
// selection and >=50 blocks right before submit so the bounded <=64-block mortal era always expires strictly
// BEFORE offer.expiry (eliminating computeChannel.OfferExpired gas burns).
export const DEFAULT_MIN_OFFER_EXPIRY_MARGIN_BLOCKS = 65n;
export const MIN_BEFORE_OPEN_EXPIRY_MARGIN_BLOCKS = 50n;
// Faucet edge `queue="busy"` ("This attempt was not forwarded", Retry-After 21-35s, Issue #4454) allows
// honoring the server's Retry-After + short jitter (>=22s, well above 10s ipCooldownSeconds) with up to 8
// clean same-nonce attempts across ~3m45s of each 5m cycle (zero extra GETs), while origin `faucet_busy`
// strictly retains the proven 68-76s spacing and 3-attempt cap.
export const DEFAULT_EDGE_QUEUE_BUSY_MIN_DELAY_SEC = 22;
export const DEFAULT_EDGE_QUEUE_BUSY_JITTER_MAX_SEC = 5;
export const DEFAULT_MAX_EDGE_QUEUE_BUSY_ATTEMPTS = 8;
export const DEFAULT_REFILL_POOL_ALIGN_MAX_WAIT_MS = 95_000;
// When a Testnet claim enters the async queue (HTTP 202 + receipt), poll GET /status with Bearer auth
// long enough to outlast slow ~220/h drain windows and transient Cloudflare 502s (#4422, #4279, #4555).
export const DEFAULT_FAUCET_ASYNC_STATUS_TIMEOUT_MS = 720_000; // 12m standard async receipt poll window
export const DEFAULT_FAUCET_DEADLOCK_STATUS_TIMEOUT_MS = 900_000; // 15m poll window during gas-starved recovery
export const DEFAULT_FAUCET_SINGLE_REQUEST_TIMEOUT_MS = 45_000; // per-HTTP-request timeout so one slow hop never cancels the full poll window
// Runtime 1014057/1014058 voucher issuance scales strictly with delivered G_n (`aggregateGn * 2e-8 + turns * 1e-18`).
// With organic long-context prefill dossiers (~27k-28k tokens), concise 96-token replies keep decode fast (~5-12s)
// while compute-bound prefill delivers ~1.2M-1.85M G_n per turn across 18-32 verified turns (~25M-48M G_n/channel).
export const DEFAULT_DIRECT_SESSION_MAX_TOKENS = 96;
// 92-minute autonomous cycle budget inside the 105-minute GitHub Actions workflow so each deep 80-minute
// multi-turn session receives its full turn budget plus 9m cooperative close + 3m startup/reconciliation headroom.
export const DEFAULT_CYCLE_BUDGET_MS = 92 * 60_000;
// Single-wallet parallel independent-miner concurrency (strictly serialized on-chain opens via AsyncMutex so
// Substrate nonces never collide, while 2-4 distinct independent miners run deep multi-turn sessions concurrently).
export const DEFAULT_MAX_PARALLEL_SESSIONS = 4;
// Once bankroll compounds >= 80 FLOP under the 10,000 FLOP/24h rolling cap, expand per-session auto-escrow cap
// smoothly up to 20.0 FLOP so elite 25k-35k G_n/s 32B-FP8/14B/DeepSeek offers remain selectable.
export const DEFAULT_COMPOUNDING_MAX_AUTO_ESCROW_FLOP = 20.0;
// Finality-lag safety ceiling matching FLOPScan's official `finality.thresholds.warnBlocks = 30`.
export const DEFAULT_MAX_FINALITY_LAG_BLOCKS = 30n;
export const DEFAULT_MIN_TIGHT_ESCROW_FLOP = 1.0;
// Cap per-session auto-escrow at 10.5 FLOP so 32B-FP8 offers (typically 5.75-10 FLOP minEscrow) remain selectable
// while dense 14B/8B offers size tightly at 3x open fee (~3.5 FLOP at 100x, ~1.0-2.1 FLOP at low fees).
export const DEFAULT_MAX_AUTO_ESCROW_PER_SESSION_FLOP = 10.5;
// Live-verified on runtime 1014058 (#1,801,830 at 100.00x fee): openChannelWithProfiledOffer = 1.1665 FLOP,
// miner settle median = 2.3597 FLOP (~2.83 FLOP incl. evidence), buyer timeout refund = ~1.39 FLOP.
// A 3x open-fee floor (~3.5 FLOP at 100x, 1.0 FLOP at <= 25x) satisfies BOTH miner settle break-even
// (85% * 3.5 = 2.98 > 2.83 FLOP + MinerBlockReward weight) AND buyer refund profitability (1.39/3.5 = 39.7% < 50%),
// while fitting ~2.2x more deep multi-turn channels into each 100 FLOP rolling-24h faucet grant (~21 vs ~9.8).
export const DEFAULT_MIN_ESCROW_TO_FEE_MULTIPLE = 3n;
// Strict miner break-even + refundability floor at 3x open fee (~3.5 FLOP at 100x; never strands tiny 1.15 FLOP escrows).
export const MIN_VIABLE_MINER_ESCROW_TO_FEE_MULTIPLE = 3n;
// Clear wallet balance smoothly across ~48 tight-escrow multi-turn sessions (e.g. ~2.1 FLOP at 100 FLOP free,
// ~1.5 FLOP at 72 FLOP free, ramping down to 1.0 FLOP / fee floor) to maximize delivered G_n across each 100 FLOP grant.
export const DEFAULT_ADAPTIVE_CLEAR_DIVISOR = 48n;
// Miners calibrated below 120 G_n/block require 150-300+ blocks (~8-17 min) to settle a 14B turn.
export const MIN_FAST_SETTLEMENT_CAP_GFLOPS = 120n;
// On runtime 1014057, `computeChannel.minerCapacityReservationRate` sets the real per-channel G_n/sec cap
// (`benchmarkBurstCaps / reservationSlices`). Miners below 3,000 G_n/sec (e.g. 1,783-2,290) choke multi-turn
// channels to ~133k-275k G_n inside the settlement pacing horizon, whereas >= 3,000 G_n/sec (4,060-12,281+)
// comfortably settle 600k-2M+ G_n per channel.
export const MIN_HIGH_THROUGHPUT_PER_CHANNEL_CAP_GFLOPS = 3_000n;
// Stage-5 GPU-probe miners (`6,400-7,700+ G_n/s`) and elite fast miners (`12,000+ G_n/s`) settle 3x-5x more G_n
// per channel than `3,500 G_n/s` legacy miners and should always be prioritized ahead of short-duration ties.
export const PREFERRED_FAST_PER_CHANNEL_CAP_GFLOPS = 6_000n;
export const ELITE_PER_CHANNEL_CAP_GFLOPS = 12_000n;
// On-chain `computeChannel.consts.maxCapacityReservationsPerMiner` default (verified live = 64).
export const DEFAULT_MAX_CAPACITY_RESERVATIONS_PER_MINER = 64;
// On-chain `minerStaking` & `hwCalibration` capacity-bond constants (D-0418 / Issue #4782, verified live on 1014062):
// requiredStake = minMinerSelfStake + floor(capGflopsPerSec * capacityStakePerGflop * calibrationLeaseBlocks * surgeStakeMultiplierPpm / 1_000_000).
export const DEFAULT_MIN_MINER_SELF_STAKE_RAW = 10_000n * 10n ** 18n;
export const DEFAULT_CAPACITY_STAKE_PER_GFLOP_RAW = 33_068_783_068n;
export const DEFAULT_CALIBRATION_LEASE_BLOCKS = 604_800n;
export const DEFAULT_SURGE_STAKE_MULTIPLIER_PPM = 1_250_000n;
// Prefer offers with maxDuration <= 1,800 blocks (~38-60 min) over 3,600-block (~2h) offers on slower miners,
// while allowing elite deep-session miners (>= 12k G_n/s, >= 2 free slots, maxTurns >= 32) up to 5,400 blocks with zero penalty.
export const DEFAULT_PREFERRED_MAX_DURATION_BLOCKS = 1_800n;

/**
 * Exact `P_active`-aligned relative `G_n` factor per token (anchored at dense `qwen/qwen3-14b = 1_000` bps),
 * matching `flop-meter.js` (`2 * P_active * N + attention`).
 * Crucial distinction: MoE `A3B` models (`Qwen3-30B-A3B`, `Qwen4-35B-A3B`) only activate ~3.3B params per token
 * (`~240` bps), whereas dense `Qwen3-32B-FP8` activates ~32.8B (`2_250` bps — ~9.4x more G_n/token!).
 * Future dense/MoE models are parsed automatically via `-a(\d+)b` / `(\d+)b` fallback.
 */
const KNOWN_MODEL_GN_FACTOR_BPS: Readonly<Record<string, number>> = {
  'deepseek-ai/deepseek-v4.1-flash-1017': 2_350,
  'qwen/qwen3-32b-fp8': 2_250,
  'qwen/qwen3.8-27b': 1_850,
  'nousresearch/arete-27b': 1_850,
  'qwen/qwen3-14b': 1_000,
  'qwen/qwen2.5-14b-instruct': 1_000,
  'qwen/qwen3-8b': 560,
  'qwen/qwen2.5-7b-instruct': 500,
  'qwen/qwen2.5-coder-7b-instruct': 500,
  'qwen/qwen3-4b': 270,
  'qwen/qwen4-35b-a3b-fp8': 240,
  'qwen/qwen3-30b-a3b-fp8': 240,
  'qwen/qwen3-30b-a3b-instruct-2507-fp8': 240,
  'qwen/qwen3-coder-30b-a3b-instruct-fp8': 240,
  'qwen/qwen3-1.7b': 120,
};

export function estimateModelGnFactorBps(modelSlug: string): number {
  const lower = modelSlug.trim().toLowerCase();
  const known = KNOWN_MODEL_GN_FACTOR_BPS[lower];
  if (known !== undefined) {
    return known;
  }
  // MoE active-parameter tag (e.g. "-a3b", "-a12b") takes precedence over total parameter count.
  const moeMatch = lower.match(/(?:^|[-_/])a(\d+(?:\.\d+)?)b(?:$|[-_/])/);
  if (moeMatch) {
    const activeB = Number(moeMatch[1]);
    if (Number.isFinite(activeB) && activeB > 0) {
      return Math.max(80, Math.round((activeB / 14.8) * 1_000));
    }
  }
  // Dense parameter tag (e.g. "-72b", "-32b", "-27b", "-14b").
  const denseMatch = lower.match(/(?:^|[-_/])(\d+(?:\.\d+)?)b(?:$|[-_/])/);
  if (denseMatch) {
    const paramsB = Number(denseMatch[1]);
    if (Number.isFinite(paramsB) && paramsB > 0) {
      return Math.max(80, Math.round((paramsB / 14.8) * 1_000));
    }
  }
  return 200;
}

function classifyModelGnTier(lowerModel: string): number {
  const factor = estimateModelGnFactorBps(lowerModel);
  if (factor >= 950) return 0; // High-G_n dense large tier (>= 14B active: 32B-FP8, 27B, 14B, future 70B+)
  if (factor >= 450) return 1; // Medium tier (7B-8B dense, DeepSeek Flash)
  return 2; // Small active tier (<= 4B dense, MoE A3B, 1.7B) or unknown
}

export interface FlopscanAccountVoucherStream {
  instrument: string;
  source: string;
  mints: number;
  firstBlock?: number;
  lastBlock?: number;
  totalUnits: string;
}

export interface FlopscanAccountVoucherEvent {
  blockNumber: number;
  blockHash?: string;
  eventIndex?: number;
  extrinsicIndex?: number;
  instrument: string;
  source: string;
  units: string;
  timestamp?: string;
}

export interface FlopscanAccountVouchers {
  address: string;
  head?: string;
  finalizedBlock?: number;
  streams: FlopscanAccountVoucherStream[];
  recent: FlopscanAccountVoucherEvent[];
}

export interface IndexerSessionOfferRow {
  offer: {
    feeProfile?: number;
    forward?: boolean;
    miner: string;
    modelHash: string;
    precision: number;
    enclaveKey: string;
    minEscrow: string;
    maxTurns: number;
    maxDuration: string;
    reattestEvery?: number;
    capacityHint?: number;
    expiry: string;
    nonce: string;
  };
  minerSignature: string;
  endpoint?: string | null;
  model_slug?: string | null;
  model?: string | null;
  /** Optional source indexer URL populated when merging offers across multiple indexers. */
  indexerUrl?: string;
  /** True ONLY for `data[0]` when the indexer explicitly returned `X-Flop-Offer-Lease: leased` (#4641). */
  serverLeased?: boolean;
}

export interface FlopscanStats {
  latestBlockNumber: number;
  registeredMiners: number;
  activeValidators: number;
  activeAgents: number;
  totalAccounts: number;
  totalHTLCs: number;
  proofs24h: number;
  finality?: {
    finalizedBlock?: number;
    state?: string;
  };
  consensus?: {
    state?: string;
    peers?: number;
  };
}

export interface GatewayHealthMetadata {
  status?: string;
  version?: string;
  image?: { version?: string; revision?: string };
  connected?: boolean;
  syncing?: boolean;
  network?: {
    network?: string;
    status?: string;
    expected_genesis_hash?: string;
    observed_genesis_hash?: string;
  };
  dependencies?: {
    backing_service?: { ok?: boolean };
    catalog?: { ok?: boolean };
    settlement?: { ok?: boolean };
    storage?: { ok?: boolean };
  };
}

export interface FlopscanInferenceSpend {
  totalSpentRaw: string;
  settledChannels: number;
  uniqueAgents: number;
  topSpenders?: Array<{ agent: string; spent: string }>;
}

const FAU_COOLDOWN_MS = 24 * 60 * 60 * 1000;

export function getFlopNetworkConfig(networkOverride?: FlopNetwork): FlopTestnetEnvConfig {
  const rawNet = (networkOverride || process.env.FLOP_NETWORK || 'testnet').toLowerCase();
  const network: FlopNetwork = isFlopNetwork(rawNet) ? rawNet : 'testnet';
  const profile = getFlopNetworkProfile(network);

  const explorerDefault =
    network === 'devnet' ? 'https://explorer.devnet.flop.network' : FLOP_TESTNET_EXPLORER_URL;

  return {
    network,
    rpcUrl: (process.env.FLOP_RPC_URL || profile.rpc).trim(),
    gatewayUrl: (process.env.FLOP_GATEWAY_URL || profile.gateway || '').trim(),
    faucetUrl:
      process.env.FLOP_FAUCET_URL !== undefined
        ? process.env.FLOP_FAUCET_URL.trim() || null
        : profile.faucet,
    explorerUrl: (process.env.FLOP_EXPLORER_URL || explorerDefault).trim(),
    indexerUrl:
      process.env.FLOP_INDEXER_URL !== undefined
        ? process.env.FLOP_INDEXER_URL.trim() || undefined
        : network === 'testnet'
          ? FLOP_TESTNET_INDEXER_URL
          : undefined,
    apiKey: process.env.FLOP_API_KEY?.trim() || undefined,
    substrateUri: process.env.FLOP_SUBSTRATE_URI?.trim() || undefined,
    minerAddress: process.env.FLOP_MINER_ADDRESS?.trim() || undefined,
    minerUrl: process.env.FLOP_MINER_URL?.trim() || undefined,
    roomName: (process.env.ROOM_NAME || 'd-lesnak1').trim(),
    technocoreUrl: (process.env.TECHNOCORE_URL || DEFAULT_TECHNOCORE_URL).trim(),
    stateFilePath: path.resolve(process.cwd(), '.flop-agent-state.json'),
  };
}

/**
 * Derives one consistent Substrate Ed25519 account (SS58 prefix 42) and W3C
 * did:key from `AGENT_SEED`, preventing multi-wallet / sybil drift.
 */
export async function deriveAgentSubstrateIdentity(
  seedHex: string,
  explicitSubstrateUri?: string
): Promise<DerivedSubstrateIdentity> {
  await cryptoWaitReady();
  const { did, seedBytes } = seedToDid(seedHex);
  const keyring = new Keyring({ type: 'ed25519', ss58Format: FLOP_SS58_FORMAT });
  const pair = explicitSubstrateUri
    ? keyring.addFromUri(explicitSubstrateUri)
    : keyring.addFromSeed(seedBytes);

  return {
    did,
    ss58Address: pair.address,
    pair,
  };
}

export function loadLocalAgentState(stateFilePath: string): LocalAgentState {
  try {
    if (!fs.existsSync(stateFilePath)) return {};
    const raw = fs.readFileSync(stateFilePath, 'utf8');
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as LocalAgentState;
    }
    return {};
  } catch {
    return {};
  }
}

export function saveLocalAgentState(stateFilePath: string, state: LocalAgentState): void {
  fs.writeFileSync(stateFilePath, `${JSON.stringify(state, null, 2)}\n`, {
    encoding: 'utf8',
    mode: 0o600,
  });
}

const FAUCET_PREFLIGHT_EDGE_RETRY_STATUSES = new Set([502, 504, 520, 522, 524]);

async function fetchFaucetPreflightOnceOrRetry(
  url: string,
  timeoutMs = 12_000
): Promise<{ ok: boolean; status: number; text?: string; error?: string }> {
  const maxAttempts = 2;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      const res = await fetch(url, {
        headers: { Accept: 'application/json', 'User-Agent': 'TechnocoreAgentBot/1.0' },
        signal: AbortSignal.timeout(timeoutMs),
        cache: 'no-store',
      });
      const text = await res.text();
      if (FAUCET_PREFLIGHT_EDGE_RETRY_STATUSES.has(res.status) && attempt < maxAttempts - 1) {
        await new Promise((r) => setTimeout(r, 2_000));
        continue;
      }
      if (!res.ok) {
        return { ok: false, status: res.status, text, error: `HTTP ${res.status}` };
      }
      return { ok: true, status: res.status, text };
    } catch (err: unknown) {
      if (attempt < maxAttempts - 1) {
        await new Promise((r) => setTimeout(r, 2_000));
        continue;
      }
      return {
        ok: false,
        status: 0,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }
  return { ok: false, status: 504, error: 'HTTP 504' };
}

export async function fetchFaucetChainMetadata(
  faucetUrl: string
): Promise<{ ok: boolean; status: number; data?: FaucetChainMetadata; error?: string }> {
  const base = faucetUrl.replace(/\/+$/, '');
  const res = await fetchFaucetPreflightOnceOrRetry(`${base}/chain`);
  if (!res.ok || !res.text) {
    return { ok: false, status: res.status, error: res.error ?? `HTTP ${res.status}` };
  }
  try {
    const data = JSON.parse(res.text) as FaucetChainMetadata;
    return { ok: true, status: res.status, data };
  } catch (err: unknown) {
    return {
      ok: false,
      status: res.status,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function fetchFaucetLimits(
  faucetUrl: string
): Promise<{ ok: boolean; status: number; data?: FaucetLimitsMetadata; error?: string }> {
  const base = faucetUrl.replace(/\/+$/, '');
  const res = await fetchFaucetPreflightOnceOrRetry(`${base}/limits`);
  if (!res.ok || !res.text) {
    return { ok: false, status: res.status, error: res.error ?? `HTTP ${res.status}` };
  }
  try {
    const data = JSON.parse(res.text) as FaucetLimitsMetadata;
    return { ok: true, status: res.status, data };
  } catch (err: unknown) {
    return {
      ok: false,
      status: res.status,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function fetchFaucetHealth(
  faucetUrl: string
): Promise<{ ok: boolean; status: number; data?: FaucetHealthMetadata; error?: string }> {
  const base = faucetUrl.replace(/\/+$/, '');
  const res = await fetchFaucetPreflightOnceOrRetry(`${base}/health`);
  let data: FaucetHealthMetadata | undefined;
  if (res.text) {
    try {
      data = JSON.parse(res.text) as FaucetHealthMetadata;
    } catch {
      data = undefined;
    }
  }
  if (!res.ok) {
    return { ok: false, status: res.status, data, error: res.error ?? `HTTP ${res.status}` };
  }
  return { ok: true, status: res.status, data };
}

async function fetchFlopscanJson<T>(
  url: string
): Promise<{ ok: boolean; status: number; data?: T; error?: string }> {
  const maxAttempts = 4;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      const res = await fetch(url, {
        headers: { Accept: 'application/json', 'User-Agent': 'TechnocoreAgentBot/1.0' },
        signal: AbortSignal.timeout(8000),
        cache: 'no-store',
      });
      if (
        (res.status === 502 || res.status === 503 || res.status === 504 || res.status === 429) &&
        attempt < maxAttempts - 1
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
      if (attempt < maxAttempts - 1) {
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

export async function fetchFlopscanStats(
  explorerUrl: string
): Promise<{ ok: boolean; status: number; data?: FlopscanStats; error?: string }> {
  const base = explorerUrl.replace(/\/+$/, '');
  return fetchFlopscanJson<FlopscanStats>(`${base}/api/stats`);
}

export async function fetchFlopscanInferenceSpend(
  explorerUrl: string
): Promise<{ ok: boolean; status: number; data?: FlopscanInferenceSpend; error?: string }> {
  const base = explorerUrl.replace(/\/+$/, '');
  return fetchFlopscanJson<FlopscanInferenceSpend>(`${base}/api/inference-spend?limit=5`);
}

export async function fetchFlopscanAccountVouchers(
  explorerUrl: string,
  address: string
): Promise<{ ok: boolean; status: number; data?: FlopscanAccountVouchers; error?: string }> {
  const base = explorerUrl.replace(/\/+$/, '');
  return fetchFlopscanJson<FlopscanAccountVouchers>(
    `${base}/api/accounts/${encodeURIComponent(address)}/vouchers`
  );
}

export function buildTestnetIndexerCandidates(
  primaryUrl: string | undefined,
  network: FlopNetwork
): string[] {
  const candidates: string[] = [];
  const seen = new Set<string>();
  const add = (raw?: string) => {
    const cleaned = raw?.trim().replace(/\/+$/, '');
    if (!cleaned) return;
    const key = cleaned.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      candidates.push(cleaned);
    }
  };
  add(primaryUrl);
  if (network === 'testnet') {
    add(FLOP_TESTNET_INDEXER_URL);
    for (const backup of FLOP_TESTNET_BACKUP_INDEXER_URLS) {
      add(backup);
    }
  }
  return candidates;
}

export function extractOfferIdentityFromOpenArgs(
  method: string,
  args: unknown
): { miner: string; nonce: string } | null {
  if (method !== 'openChannelWithOffer' && method !== 'openChannelWithProfiledOffer') {
    return null;
  }
  if (!Array.isArray(args) || args.length === 0) {
    return null;
  }
  const offerArg = args[0] as { miner?: unknown; nonce?: unknown } | null | undefined;
  const rawMiner = offerArg?.miner;
  let miner: string | null = null;
  if (typeof rawMiner === 'string' && rawMiner.trim().length > 0) {
    miner = rawMiner.trim();
  } else if (rawMiner instanceof Uint8Array && rawMiner.length === 32) {
    miner = encodeAddress(rawMiner, FLOP_SS58_FORMAT);
  } else if (rawMiner && typeof rawMiner === 'object' && 'toString' in rawMiner) {
    const text = String((rawMiner as { toString(): string }).toString()).trim();
    if (text.length > 0 && text !== '[object Object]') {
      miner = text;
    }
  }

  const rawNonce = offerArg?.nonce;
  let nonce: string | null = null;
  if (typeof rawNonce === 'bigint' && rawNonce >= 0n) {
    nonce = rawNonce.toString();
  } else if (typeof rawNonce === 'number' && Number.isSafeInteger(rawNonce) && rawNonce >= 0) {
    nonce = String(rawNonce);
  } else if (typeof rawNonce === 'string' && /^\d+$/.test(rawNonce.trim())) {
    nonce = rawNonce.trim();
  } else if (rawNonce && typeof rawNonce === 'object' && 'toString' in rawNonce) {
    const text = String((rawNonce as { toString(): string }).toString()).trim();
    if (/^\d+$/.test(text)) {
      nonce = text;
    }
  }

  if (!miner || nonce === null) {
    return null;
  }
  return { miner, nonce };
}

export function extractOfferExpiryFromOpenArgs(method: string, args: unknown): bigint | null {
  if (method !== 'openChannelWithOffer' && method !== 'openChannelWithProfiledOffer') {
    return null;
  }
  if (!Array.isArray(args) || args.length === 0) {
    return null;
  }
  const offerArg = args[0] as { expiry?: unknown } | null | undefined;
  const rawExpiry = offerArg?.expiry;
  if (typeof rawExpiry === 'bigint') {
    return rawExpiry > 0n ? rawExpiry : null;
  }
  if (typeof rawExpiry === 'number' && Number.isSafeInteger(rawExpiry) && rawExpiry > 0) {
    return BigInt(rawExpiry);
  }
  if (typeof rawExpiry === 'string' && /^\d+$/.test(rawExpiry.trim())) {
    const val = BigInt(rawExpiry.trim());
    return val > 0n ? val : null;
  }
  if (rawExpiry && typeof rawExpiry === 'object' && 'toString' in rawExpiry) {
    const text = String((rawExpiry as { toString(): string }).toString()).trim();
    if (/^\d+$/.test(text)) {
      const val = BigInt(text);
      return val > 0n ? val : null;
    }
  }
  return null;
}

export async function fetchIndexerSessionOffers(
  indexerUrl: string,
  options: { minExpiryBlock?: bigint; lease?: boolean } = {}
): Promise<{
  ok: boolean;
  status: number;
  offers: IndexerSessionOfferRow[];
  leased?: boolean;
  error?: string;
}> {
  const base = indexerUrl.replace(/\/+$/, '');
  const params = new URLSearchParams({ limit: '100' });
  if (options.lease !== false) {
    params.set('lease', '1');
  }
  if (options.minExpiryBlock !== undefined && options.minExpiryBlock > 0n) {
    params.set('minExpiry', options.minExpiryBlock.toString());
  }
  const maxAttempts = 2;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      const res = await fetch(`${base}/api/session-offers?${params.toString()}`, {
        headers: { Accept: 'application/json', 'User-Agent': 'TechnocoreAgentBot/1.0' },
        signal: AbortSignal.timeout(8_000),
        cache: 'no-store',
      });
      if (
        (res.status === 502 || res.status === 503 || res.status === 504 || res.status === 429) &&
        attempt < maxAttempts - 1
      ) {
        await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
        continue;
      }
      if (!res.ok) {
        return { ok: false, status: res.status, offers: [], error: `HTTP ${res.status}` };
      }
      const leaseHeader = (res.headers.get('x-flop-offer-lease') ?? '').trim().toLowerCase();
      const serverLeasedHead = leaseHeader === 'leased';
      const body = (await res.json()) as { data?: IndexerSessionOfferRow[] };
      const rawOffers = Array.isArray(body.data) ? body.data : [];
      // Per flop-labs/network#4641: mailboxes lease ONLY `data[0]`, never `data[1..N]`.
      const offers = rawOffers.map((row, idx) =>
        serverLeasedHead && idx === 0 ? { ...row, serverLeased: true } : row
      );
      return { ok: true, status: res.status, offers, leased: serverLeasedHead };
    } catch (err: unknown) {
      if (attempt < maxAttempts - 1) {
        await new Promise((r) => setTimeout(r, 700 * (attempt + 1)));
        continue;
      }
      return {
        ok: false,
        status: 0,
        offers: [],
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }
  return { ok: false, status: 503, offers: [], error: 'HTTP 503' };
}

/**
 * Verifies that an indexer honors `@flop-labs/sdk`'s `?miner=<ss58>&model=<0xModelHash>` query
 * filter (`verifiedDirectOffers`). Indexers that fail hex `modelHash` filtering return HTTP 200
 * with 0 rows for their own live offers, causing every `runDirectSession()` call against them to miss.
 */
export async function probeIndexerSdkModelHashFilter(
  indexerUrl: string,
  sampleOffer: { miner: string; modelHash: string }
): Promise<{ compatible: boolean; status: number; matchedCount: number; error?: string }> {
  const base = indexerUrl.replace(/\/+$/, '');
  const params = new URLSearchParams({
    miner: sampleOffer.miner,
    model: sampleOffer.modelHash,
    limit: '5',
  });
  try {
    const res = await fetch(`${base}/api/session-offers?${params.toString()}`, {
      headers: { Accept: 'application/json', 'User-Agent': 'TechnocoreAgentBot/1.0' },
      signal: AbortSignal.timeout(5_000),
      cache: 'no-store',
    });
    if (!res.ok) {
      return { compatible: false, status: res.status, matchedCount: 0, error: `HTTP ${res.status}` };
    }
    const body = (await res.json()) as { data?: unknown[] };
    const matchedCount = Array.isArray(body.data) ? body.data.length : 0;
    return { compatible: matchedCount > 0, status: res.status, matchedCount };
  } catch (err: unknown) {
    return {
      compatible: false,
      status: 0,
      matchedCount: 0,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

function isValidDirectEndpoint(endpoint: unknown): endpoint is string {
  if (typeof endpoint !== 'string' || !endpoint.trim()) return false;
  try {
    const parsed = new URL(endpoint.trim());
    return (
      parsed.protocol === 'https:' ||
      (parsed.protocol === 'http:' &&
        ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname))
    );
  } catch {
    return false;
  }
}

export interface MinerBondHealth {
  isActive: boolean;
  isBlacklisted: boolean;
  selfStakeRaw: bigint;
  sponsoredStakeRaw: bigint;
  effectiveStakeRaw: bigint;
  requiredStakeRaw: bigint;
  shortfallRaw: bigint;
  /** True when `openChannelWithProfiledOffer` will revert on-chain with `MinerUnderCapacityBonded` / inactive / slashed (#4782). */
  isUnderCapacityBonded: boolean;
}

/**
 * Pure evaluator for FLOP Testnet `D-0418` miner capacity-bond sufficiency (`Issue #4782`).
 * Exact on-chain integer formula verified to 18 decimal digits against live runtime `1014062`:
 * `requiredStake = minMinerSelfStake + (capGflopsPerSec * capacityStakePerGflop * calibrationLeaseBlocks * surgeStakeMultiplierPpm) / 1_000_000n`.
 * Even a 1-planck slash shortfall causes `openChannelWithProfiledOffer` to revert with `MinerUnderCapacityBonded`
 * and burn ~1.12 FLOP + tip in non-refundable gas.
 */
export function evaluateMinerBondHealth(input: {
  capGflopsPerSec: bigint;
  isActive: boolean;
  isBlacklisted?: boolean;
  selfStakeRaw: bigint;
  sponsoredStakeRaw?: bigint;
  minMinerSelfStakeRaw?: bigint;
  capacityStakePerGflopRaw?: bigint;
  calibrationLeaseBlocks?: bigint;
  surgeStakeMultiplierPpm?: bigint;
}): MinerBondHealth {
  const cap = input.capGflopsPerSec > 0n ? input.capGflopsPerSec : 0n;
  const selfStakeRaw = input.selfStakeRaw > 0n ? input.selfStakeRaw : 0n;
  const sponsoredStakeRaw =
    input.sponsoredStakeRaw !== undefined && input.sponsoredStakeRaw > 0n
      ? input.sponsoredStakeRaw
      : 0n;
  const minSelf = input.minMinerSelfStakeRaw ?? DEFAULT_MIN_MINER_SELF_STAKE_RAW;
  const stakePerGflop = input.capacityStakePerGflopRaw ?? DEFAULT_CAPACITY_STAKE_PER_GFLOP_RAW;
  const leaseBlocks = input.calibrationLeaseBlocks ?? DEFAULT_CALIBRATION_LEASE_BLOCKS;
  const surgePpm = input.surgeStakeMultiplierPpm ?? DEFAULT_SURGE_STAKE_MULTIPLIER_PPM;
  const requiredStakeRaw =
    minSelf + (cap * stakePerGflop * leaseBlocks * surgePpm) / 1_000_000n;
  const effectiveStakeRaw = selfStakeRaw + sponsoredStakeRaw;
  const shortfallRaw =
    effectiveStakeRaw < requiredStakeRaw ? requiredStakeRaw - effectiveStakeRaw : 0n;
  const isBlacklisted = input.isBlacklisted === true;
  const isUnderCapacityBonded = !input.isActive || isBlacklisted || shortfallRaw > 0n;
  return {
    isActive: input.isActive,
    isBlacklisted,
    selfStakeRaw,
    sponsoredStakeRaw,
    effectiveStakeRaw,
    requiredStakeRaw,
    shortfallRaw,
    isUnderCapacityBonded,
  };
}

export interface MinerCapacityProfile {
  /** Total miner GPU burst cap from `hwCalibration.benchmarkBurstCaps` (G_n/sec). */
  burstCap: bigint;
  /** Real per-channel G_n/sec cap from `computeChannel.minerCapacityReservationRate` (falls back to `burstCap` if unset). */
  perChannelCap: bigint;
  /** Number of unexpired entries in `computeChannel.minerCapacityReservations`. */
  activeReservations: number;
  /** Sum of `rateGnPerSec` across all unexpired capacity reservations. */
  reservedRateSum: bigint;
  /** Chain `computeChannel.consts.maxCapacityReservationsPerMiner` (default 64). */
  maxReservations: number;
  /** Remaining open-channel slots before `MinerCapacityFullyReserved` (`0` = full, `1` = race risk, `>=2` = comfortable). */
  freeSlots: number;
  /** True when opening another channel will immediately revert on-chain with `MinerCapacityFullyReserved` (#3973). */
  isFull: boolean;
  /** True when miner is inactive, blacklisted, or under capacity-bond threshold (`MinerUnderCapacityBonded`, #4782). */
  isUnderCapacityBonded?: boolean;
  /** Exact stake shortfall in raw plancks when under-bonded (0n when compliant). */
  bondShortfallRaw?: bigint;
}

/**
 * Pure evaluator for live on-chain miner capacity (`hwCalibration.benchmarkBurstCaps` +
 * `computeChannel.minerCapacityReservationRate` + `computeChannel.minerCapacityReservations`).
 * Verified live on Testnet runtime 1014057 (`#1,608,648`): each new channel reserves `resRate`
 * G_n/sec until expiry; when `reservedRateSum + resRate > burstCap` or `activeReservations >= 64`,
 * `openChannelWithOffer` fails with `MinerCapacityFullyReserved` and burns ~1.0 FLOP gas at 100x.
 */
export function evaluateMinerCapacityProfile(input: {
  burstCap: bigint;
  reservationRate: bigint;
  reservations?: ReadonlyArray<{ rateGnPerSec: bigint | number | string; lapsesAt: bigint | number | string }>;
  currentBlock: bigint;
  maxReservations?: number;
}): MinerCapacityProfile {
  const maxReservations =
    typeof input.maxReservations === 'number' && Number.isFinite(input.maxReservations) && input.maxReservations > 0
      ? Math.floor(input.maxReservations)
      : DEFAULT_MAX_CAPACITY_RESERVATIONS_PER_MINER;
  const burstCap = input.burstCap > 0n ? input.burstCap : 0n;
  const reservationRate = input.reservationRate > 0n ? input.reservationRate : 0n;

  let activeReservations = 0;
  let reservedRateSum = 0n;
  for (const r of input.reservations ?? []) {
    try {
      const lapsesAt = BigInt(r.lapsesAt);
      if (lapsesAt <= input.currentBlock) continue;
      activeReservations++;
      const rate = BigInt(r.rateGnPerSec);
      if (rate > 0n) reservedRateSum += rate;
    } catch {
      // Ignore malformed reservation item
    }
  }

  const perChannelCap = reservationRate > 0n ? reservationRate : burstCap;
  const countSlots = Math.max(0, maxReservations - activeReservations);

  if (burstCap > 0n && reservationRate > 0n) {
    const remainingCap = burstCap > reservedRateSum ? burstCap - reservedRateSum : 0n;
    const capSlotsBig = remainingCap / reservationRate;
    const capSlots = capSlotsBig > BigInt(maxReservations) ? maxReservations : Number(capSlotsBig);
    const freeSlots = Math.min(capSlots, countSlots);
    return {
      burstCap,
      perChannelCap,
      activeReservations,
      reservedRateSum,
      maxReservations,
      freeSlots,
      isFull: freeSlots <= 0,
    };
  }

  if (activeReservations >= maxReservations) {
    return {
      burstCap,
      perChannelCap,
      activeReservations,
      reservedRateSum,
      maxReservations,
      freeSlots: 0,
      isFull: true,
    };
  }

  return {
    burstCap,
    perChannelCap,
    activeReservations,
    reservedRateSum,
    maxReservations,
    freeSlots: Math.max(1, countSlots),
    isFull: false,
  };
}

export interface AsyncMutex {
  acquire(): Promise<() => void>;
  runExclusive<T>(fn: () => Promise<T>): Promise<T>;
}

/**
 * Lightweight FIFO async mutex serializing single-wallet on-chain `openChannelWithProfiledOffer`
 * submissions across concurrent independent-miner slots so Substrate nonces and balance checks
 * never race while 80-minute multi-turn inference loops run 100% in parallel.
 */
export function createAsyncMutex(): AsyncMutex {
  let locked = false;
  const waiters: Array<() => void> = [];

  const release = () => {
    const next = waiters.shift();
    if (next) {
      next();
    } else {
      locked = false;
    }
  };

  const acquire = (): Promise<() => void> => {
    if (!locked) {
      locked = true;
      return Promise.resolve(release);
    }
    return new Promise((resolve) => {
      waiters.push(() => resolve(release));
    });
  };

  return {
    acquire,
    async runExclusive<T>(fn: () => Promise<T>): Promise<T> {
      const done = await acquire();
      try {
        return await fn();
      } finally {
        done();
      }
    },
  };
}

export interface ChainFinalityGateResult {
  healthy: boolean;
  lagBlocks: bigint;
  reason?: string;
}

/**
 * Finality-lag safety gate preventing new channel opens while GRANDPA finality is lagging
 * (`bestBlock - finalizedBlock > 30` blocks, matching FLOPScan's official warn threshold) or safe mode is active.
 */
export function evaluateChainFinalityGate(input: {
  bestBlock: bigint;
  finalizedBlock: bigint;
  safeMode?: boolean;
  maxLagBlocks?: bigint;
}): ChainFinalityGateResult {
  const maxLag = input.maxLagBlocks ?? DEFAULT_MAX_FINALITY_LAG_BLOCKS;
  const lagBlocks =
    input.bestBlock > input.finalizedBlock ? input.bestBlock - input.finalizedBlock : 0n;
  if (input.safeMode === true) {
    return {
      healthy: false,
      lagBlocks,
      reason: `Chain finality safeMode is active (lag=${lagBlocks.toString()}b); pausing new channel opens with 0 FLOP burned.`,
    };
  }
  if (lagBlocks > maxLag) {
    return {
      healthy: false,
      lagBlocks,
      reason: `Chain finality lag (${lagBlocks.toString()} blocks > ${maxLag.toString()} block ceiling; best=#${input.bestBlock.toString()}, fin=#${input.finalizedBlock.toString()}); pausing new opens with 0 FLOP burned.`,
    };
  }
  return { healthy: true, lagBlocks };
}

/**
 * Scales the per-session auto-escrow ceiling smoothly as the wallet bankroll compounds under
 * the 10,000 FLOP/24h rolling faucet cap: keeps 10.5 FLOP tight below 80 FLOP free, and ramps
 * up cleanly to 20.0 FLOP when free >= 80 FLOP so elite 25k-35k G_n/s offers become selectable.
 */
export function computeEffectiveAutoEscrowCapFlop(
  freeRaw: bigint,
  explicitCapFlop?: number
): number {
  if (
    typeof explicitCapFlop === 'number' &&
    Number.isFinite(explicitCapFlop) &&
    explicitCapFlop > 0
  ) {
    return explicitCapFlop;
  }
  const freeFlop = Number(freeRaw / 10n ** 15n) / 1000;
  if (!Number.isFinite(freeFlop) || freeFlop < 80) {
    return DEFAULT_MAX_AUTO_ESCROW_PER_SESSION_FLOP;
  }
  if (freeFlop < 160) {
    return 15.0;
  }
  return DEFAULT_COMPOUNDING_MAX_AUTO_ESCROW_FLOP;
}

export interface ParallelSlotPlan {
  slotCount: number;
  reason: string;
  perSlotBudgetRaw: bigint;
  recoveryReserveRaw: bigint;
}

/**
 * Computes the safe number of concurrent independent-miner sessions (`0..maxConcurrency`)
 * a single legal wallet can run simultaneously without starving recovery gas, violating dip-reserve
 * rules, or exceeding the total open-channel ceiling (`activeOpenCount + slotCount <= maxConcurrency`).
 */
export function computeParallelSlotPlan(input: {
  freeRaw: bigint;
  nextFeeMultiplierRaw: bigint;
  estimatedTipRaw?: bigint;
  activeOpenCount: number;
  maxConcurrency?: number;
  maxSessions: number;
  networkTimeoutWave?: boolean;
  hasGasStarvedDeadlock?: boolean;
  reserveFloorRaw?: bigint;
}): ParallelSlotPlan {
  const maxConc = Math.min(
    Math.max(
      typeof input.maxConcurrency === 'number' && Number.isFinite(input.maxConcurrency)
        ? Math.floor(input.maxConcurrency)
        : DEFAULT_MAX_PARALLEL_SESSIONS,
      1
    ),
    6
  );
  const maxSessions = Math.min(Math.max(Math.floor(input.maxSessions), 1), 8);
  const activeOpen = Math.max(0, Math.floor(input.activeOpenCount));
  const estOpenFee = estimateOpenFeeFromMultiplierRaw(input.nextFeeMultiplierRaw);
  const estRecoveryFee = estimateRecoveryFeeFromMultiplierRaw(input.nextFeeMultiplierRaw);
  const tipRaw = input.estimatedTipRaw !== undefined && input.estimatedTipRaw > 0n ? input.estimatedTipRaw : 0n;
  const minEscrowFloor =
    estOpenFee * DEFAULT_MIN_ESCROW_TO_FEE_MULTIPLE > flopToRaw(DEFAULT_MIN_TIGHT_ESCROW_FLOP)
      ? estOpenFee * DEFAULT_MIN_ESCROW_TO_FEE_MULTIPLE
      : flopToRaw(DEFAULT_MIN_TIGHT_ESCROW_FLOP);
  const perSlotRecoveryCushion = (estRecoveryFee * 125n) / 100n;
  const perSlotBudgetRaw = minEscrowFloor + estOpenFee + tipRaw + perSlotRecoveryCushion;
  const existingOpenRecoveryReserve = BigInt(activeOpen) * perSlotRecoveryCushion;
  const reserveFloorRaw =
    (input.reserveFloorRaw ?? flopToRaw(0.5)) + existingOpenRecoveryReserve;

  if (input.hasGasStarvedDeadlock) {
    return {
      slotCount: 0,
      reason: 'Gas-starved recovery deadlock active; refusing new opens until recovery completes.',
      perSlotBudgetRaw,
      recoveryReserveRaw: reserveFloorRaw,
    };
  }
  const effectiveMaxConc =
    input.networkTimeoutWave === true ? 1 : Math.min(maxConc, maxSessions);
  const headroomSlots = effectiveMaxConc - activeOpen;
  if (headroomSlots <= 0) {
    return {
      slotCount: 0,
      reason: `Active open channels (${activeOpen}/${effectiveMaxConc}) already at concurrency limit; refusing overlap.`,
      perSlotBudgetRaw,
      recoveryReserveRaw: reserveFloorRaw,
    };
  }
  const availableForSlots =
    input.freeRaw > reserveFloorRaw ? input.freeRaw - reserveFloorRaw : 0n;
  if (availableForSlots < perSlotBudgetRaw) {
    const minSingleRaw = minEscrowFloor + estOpenFee + tipRaw + flopToRaw(0.35);
    if (activeOpen === 0 && input.freeRaw >= minSingleRaw) {
      return {
        slotCount: 1,
        reason: `Single-slot balance envelope (${formatFlop(input.freeRaw)} FLOP free).`,
        perSlotBudgetRaw,
        recoveryReserveRaw: reserveFloorRaw,
      };
    }
    return {
      slotCount: 0,
      reason: `Free balance (${formatFlop(input.freeRaw)} FLOP) insufficient for additional parallel slot after reserving ${formatFlop(reserveFloorRaw)} FLOP for ${activeOpen} active open channel(s).`,
      perSlotBudgetRaw,
      recoveryReserveRaw: reserveFloorRaw,
    };
  }

  const affordableSlotsBig = availableForSlots / perSlotBudgetRaw;
  const affordableSlots =
    affordableSlotsBig > BigInt(headroomSlots) ? headroomSlots : Number(affordableSlotsBig);
  const slotCount = Math.max(1, Math.min(affordableSlots, headroomSlots));
  return {
    slotCount,
    reason:
      slotCount > 1
        ? `Launching ${slotCount} parallel independent-miner slots (free=${formatFlop(input.freeRaw)} FLOP, activeOpen=${activeOpen}/${effectiveMaxConc}, perSlot~${formatFlop(perSlotBudgetRaw)} FLOP).`
        : `Launching 1 slot (free=${formatFlop(input.freeRaw)} FLOP, activeOpen=${activeOpen}/${effectiveMaxConc}${input.networkTimeoutWave ? ', capped=1 due to networkTimeoutWave' : ''}).`,
    perSlotBudgetRaw,
    recoveryReserveRaw: reserveFloorRaw,
  };
}

export function selectDirectSessionOffer(
  offers: IndexerSessionOfferRow[],
  options: {
    agentAddress: string;
    maxFlopRaw: bigint;
    minExpiryBlock?: bigint;
    minExpiryMarginBlocks?: bigint;
    modelId?: string;
    minerAddress?: string;
    minerUrl?: string;
    avoidMiners?: string[];
    excludeMiners?: string[];
    preferredProvenMiners?: string[];
    /** Miners with elevated 2h network timeout ratios (soft-penalized behind healthy miners). */
    unhealthyMiners?: string[];
    /** Miners with severe 2h network timeout rates (>=3 timeouts, 0 settles -> hard-excluded). */
    severeUnhealthyMiners?: string[];
    /** Optional on-chain `hwCalibration.benchmarkBurstCaps` map (`miner -> capGflopsPerSec`) for fast-settlement ranking. */
    minerBurstCaps?: Record<string, bigint>;
    /** Optional reservation-aware on-chain capacity profiles (`#3960` per-channel cap + `#3973` full-slot exclusion). */
    minerCapacityProfiles?: Record<string, MinerCapacityProfile>;
    /** Effective escrow floor (default 1.0 FLOP) so sub-floor offers tie on cost and rank by highest calibrated speed. */
    minEffectiveEscrowRaw?: bigint;
    /** Optional estimated open tx fee (raw plancks) included in total buyer spend denominator (`effectiveEscrow + openFee`). */
    estimatedOpenFeeRaw?: bigint;
    /** Optional set of `"${miner}:${nonce}"` keys whose on-chain offer nonce is already spent (`usedOfferNonces`). */
    usedOfferKeys?: Set<string>;
    /** High-contention indexers deprioritized behind fresh-nonce indexers (kept as fallback when others have no eligible offer). */
    deprioritizedIndexers?: readonly string[];
    /** High-contention endpoint hostname suffixes (e.g. `flopmesh.com` syndicated via third-party indexers) kept as last-resort fallback. */
    deprioritizedEndpointSuffixes?: readonly string[];
    /** Whitelist-gated private endpoint hostname suffixes (e.g. `dailyeveryone.net`) hard-excluded unless explicit `minerUrl` is passed. */
    excludeEndpointSuffixes?: readonly string[];
    /** Break ties among equal-value UNLEASED top-tier offers with cryptographic randomness (#4641-safe). */
    randomizeTies?: boolean;
    /** Optional deterministic RNG hook returning `[0, 1)` for testing `randomizeTies`. */
    randomFloatFn?: () => number;
  }
): {
  miner: string;
  endpoint: string;
  model: string;
  enclaveKey?: string;
  minEscrowRaw: bigint;
  expiryBlock: bigint;
  indexerUrl?: string;
  calibratedCap?: bigint;
  freeSlots?: number;
  serverLeased?: boolean;
} | null {
  const avoidSet = new Set(options.avoidMiners ?? []);
  const excludeSet = new Set([
    ...(options.excludeMiners ?? []),
    ...(options.severeUnhealthyMiners ?? []),
  ]);
  const unhealthySet = new Set(options.unhealthyMiners ?? []);
  const provenSet = new Set(options.preferredProvenMiners ?? []);
  const burstCaps = options.minerBurstCaps ?? {};
  const capacityProfiles = options.minerCapacityProfiles ?? {};
  const hasCapacityProfiles = Object.keys(capacityProfiles).length > 0;
  const usedOfferKeys = options.usedOfferKeys;
  const deprioritizedSet = new Set(
    (options.deprioritizedIndexers ?? FLOP_TESTNET_DEPRIORITIZED_INDEXER_URLS)
      .map((u) => u.trim().replace(/\/+$/, '').toLowerCase())
      .filter((u) => u.length > 0)
  );
  const deprioritizedEndpointSuffixes = (
    options.deprioritizedEndpointSuffixes ?? FLOP_TESTNET_DEPRIORITIZED_ENDPOINT_SUFFIXES
  )
    .map((s) => s.trim().replace(/^\.+/, '').toLowerCase())
    .filter((s) => s.length > 0);
  const excludeEndpointSuffixes = (
    options.excludeEndpointSuffixes ?? FLOP_TESTNET_EXCLUDED_ENDPOINT_SUFFIXES
  )
    .map((s) => s.trim().replace(/^\.+/, '').toLowerCase())
    .filter((s) => s.length > 0);
  const highEscrowRoiThresholdRaw = flopToRaw(DEFAULT_HIGH_ESCROW_MIN_ROI_THRESHOLD_FLOP);
  const effectiveFloorRaw =
    options.minEffectiveEscrowRaw !== undefined && options.minEffectiveEscrowRaw >= 0n
      ? options.minEffectiveEscrowRaw
      : flopToRaw(DEFAULT_MIN_TIGHT_ESCROW_FLOP);
  const expiryMarginBlocks =
    options.minExpiryMarginBlocks !== undefined && options.minExpiryMarginBlocks >= 0n
      ? options.minExpiryMarginBlocks
      : DEFAULT_MIN_OFFER_EXPIRY_MARGIN_BLOCKS;
  const candidates: Array<{
    miner: string;
    endpoint: string;
    model: string;
    enclaveKey?: string;
    minEscrowRaw: bigint;
    effectiveEscrowRaw: bigint;
    calibratedCap: bigint;
    freeSlots?: number;
    slowCapPenalty: number;
    capSpeedTier: number;
    lowHeadroomPenalty: number;
    expiryBlock: bigint;
    indexerUrl?: string;
    indexerPenalty: number;
    capacityHint: number;
    modelGnTier: number;
    gnPerFlopScore: bigint;
    shortDurationPenalty: number;
    multiTurnPenalty: number;
    provenRank: number;
    unhealthyPenalty: number;
    avoidPenalty: number;
    serverLeasedPenalty: number;
  }> = [];

  for (const row of offers) {
    try {
      const offer = row?.offer;
      if (!offer || offer.forward) continue;
      if (typeof offer.miner !== 'string' || !offer.miner.trim()) continue;
      if (offer.miner === options.agentAddress) continue; // Strict anti-self-deal guard
      if (excludeSet.has(offer.miner)) continue; // Hard-skip miners that already failed or recently timed out
      const capProfile = capacityProfiles[offer.miner];
      if (capProfile?.isFull) continue; // Hard-skip full miners (#3973 MinerCapacityFullyReserved pre-flight guard)
      if (capProfile?.isUnderCapacityBonded) continue; // Hard-skip under-bonded/inactive/blacklisted miners (#4782 MinerUnderCapacityBonded)
      if (
        usedOfferKeys &&
        typeof offer.nonce === 'string' &&
        usedOfferKeys.has(`${offer.miner}:${offer.nonce}`)
      ) {
        continue; // Hard-skip offers whose nonce is already consumed on-chain
      }
      if (!isValidDirectEndpoint(row.endpoint)) continue;
      let endpointHostEarly = '';
      try {
        endpointHostEarly = new URL(row.endpoint.trim()).hostname.toLowerCase();
      } catch {
        endpointHostEarly = '';
      }
      if (
        !options.minerUrl &&
        endpointHostEarly.length > 0 &&
        excludeEndpointSuffixes.some(
          (suffix) => endpointHostEarly === suffix || endpointHostEarly.endsWith(`.${suffix}`)
        )
      ) {
        continue; // Hard-skip known whitelist-gated private miner domains (403 after open)
      }

      const rawModel =
        typeof row.model_slug === 'string' && row.model_slug.trim().length > 0
          ? row.model_slug.trim()
          : typeof row.model === 'string' && row.model.trim().length > 0
            ? row.model.trim()
            : '';
      // Canonicalize OpenRouter model slug to lowercase: indexers like flopdoctor.xyz advertise
      // mixed-case (`Qwen/Qwen3-14B`, `Qwen/Qwen3-32B-FP8`) while miners' `/session/info` and
      // `@flop-labs/sdk` strictly use lowercase `requestedSlug` (`qwen/qwen3-14b`).
      const modelSlug = rawModel.toLowerCase();
      if (!modelSlug) continue;

      const minEscrowRaw = BigInt(offer.minEscrow);
      const maxDurationBlocks = BigInt(offer.maxDuration);
      const expiryBlock = BigInt(offer.expiry);

      if (minEscrowRaw > options.maxFlopRaw) continue;
      if (maxDurationBlocks < 200n) continue;
      if (
        options.minExpiryBlock !== undefined &&
        expiryBlock <= options.minExpiryBlock + expiryMarginBlocks
      ) {
        continue;
      }

      if (options.minerAddress && offer.miner !== options.minerAddress) continue;
      if (
        options.minerUrl &&
        row.endpoint.replace(/\/+$/, '').toLowerCase() !==
        options.minerUrl.replace(/\/+$/, '').toLowerCase()
      ) {
        continue;
      }

      const lowerModel = modelSlug.toLowerCase();
      if (options.modelId && lowerModel !== options.modelId.toLowerCase()) {
        continue;
      }

      // Rank within each active-parameter tier by exact G_n-per-FLOP value density (`P_active / effectiveEscrow`),
      // preferring true on-chain per-channel calibrated caps (`minerCapacityReservationRate` >= 3,000 G_n/s, #3960),
      // comfortable reservation headroom (>= 2 free slots, #3973), and shorter maxDuration (<= 1,800 blocks).
      const modelGnFactorBps = estimateModelGnFactorBps(lowerModel);
      const capacityHint =
        typeof offer.capacityHint === 'number' && Number.isFinite(offer.capacityHint) && offer.capacityHint > 0
          ? Math.floor(offer.capacityHint)
          : 1;
      const effectiveEscrowRaw = minEscrowRaw > effectiveFloorRaw ? minEscrowRaw : effectiveFloorRaw;
      const openFeeTermRaw =
        options.estimatedOpenFeeRaw !== undefined && options.estimatedOpenFeeRaw > 0n
          ? options.estimatedOpenFeeRaw
          : 0n;
      const totalSpendRaw = effectiveEscrowRaw + openFeeTermRaw;
      const safeDenomRaw = totalSpendRaw > 0n ? totalSpendRaw : 1n;
      const gnPerFlopScore = (BigInt(modelGnFactorBps) * 10n ** 18n * 1_000n) / safeDenomRaw;
      const rawBurstCap = capProfile?.burstCap ?? burstCaps[offer.miner] ?? 0n;
      const calibratedCap =
        capProfile && capProfile.perChannelCap > 0n ? capProfile.perChannelCap : rawBurstCap;
      // High-escrow ROI guard: never lock >= 7 FLOP into a slow (< 8,000 G_n/s) or shallow (< 12 maxTurns)
      // miner unless explicitly pinned by caller (`minerAddress`/`minerUrl`).
      if (!options.minerAddress && !options.minerUrl && minEscrowRaw >= highEscrowRoiThresholdRaw) {
        if (calibratedCap > 0n && calibratedCap < DEFAULT_HIGH_ESCROW_MIN_CAP_GFLOPS) {
          continue;
        }
        if (
          typeof offer.maxTurns === 'number' &&
          offer.maxTurns > 0 &&
          offer.maxTurns < DEFAULT_HIGH_ESCROW_MIN_MAX_TURNS
        ) {
          continue;
        }
      }
      const deepSessionDurationEligible =
        calibratedCap >= ELITE_PER_CHANNEL_CAP_GFLOPS &&
        (capProfile?.freeSlots ?? 0) >= 2 &&
        typeof offer.maxTurns === 'number' &&
        offer.maxTurns >= 32 &&
        maxDurationBlocks <= 5_400n;
      const shortDurationPenalty =
        maxDurationBlocks <= DEFAULT_PREFERRED_MAX_DURATION_BLOCKS || deepSessionDurationEligible
          ? 0
          : 1;
      const slowPerChannelCap =
        capProfile !== undefined &&
        capProfile.perChannelCap > 0n &&
        capProfile.perChannelCap < MIN_HIGH_THROUGHPUT_PER_CHANNEL_CAP_GFLOPS;
      const slowBurstCap =
        calibratedCap > 0n && calibratedCap < MIN_FAST_SETTLEMENT_CAP_GFLOPS;
      const uncalibratedWhenProfilesPresent = hasCapacityProfiles && calibratedCap === 0n;
      const slowCapPenalty =
        slowPerChannelCap || slowBurstCap || uncalibratedWhenProfilesPresent ? 1 : 0;
      const capSpeedTier = !hasCapacityProfiles
        ? 0
        : calibratedCap >= ELITE_PER_CHANNEL_CAP_GFLOPS
          ? 0
          : calibratedCap >= PREFERRED_FAST_PER_CHANNEL_CAP_GFLOPS
            ? 1
            : calibratedCap >= MIN_HIGH_THROUGHPUT_PER_CHANNEL_CAP_GFLOPS
              ? 2
              : 3;
      const lowHeadroomPenalty = capProfile !== undefined && capProfile.freeSlots <= 1 ? 1 : 0;
      const normalizedIndexer =
        typeof row.indexerUrl === 'string'
          ? row.indexerUrl.trim().replace(/\/+$/, '').toLowerCase()
          : '';
      let endpointHost = '';
      try {
        endpointHost = new URL(row.endpoint.trim()).hostname.toLowerCase();
      } catch {
        endpointHost = '';
      }
      const endpointDeprioritized =
        endpointHost.length > 0 &&
        deprioritizedEndpointSuffixes.some(
          (suffix) => endpointHost === suffix || endpointHost.endsWith(`.${suffix}`)
        );
      const indexerPenalty =
        (normalizedIndexer.length > 0 && deprioritizedSet.has(normalizedIndexer)) ||
        endpointDeprioritized
          ? 1
          : 0;
      const enclaveKey =
        typeof offer.enclaveKey === 'string' && offer.enclaveKey.trim().length > 0
          ? offer.enclaveKey.trim()
          : undefined;
      candidates.push({
        miner: offer.miner,
        endpoint: row.endpoint.replace(/\/+$/, ''),
        model: modelSlug,
        ...(enclaveKey ? { enclaveKey } : {}),
        minEscrowRaw,
        effectiveEscrowRaw,
        calibratedCap,
        ...(capProfile !== undefined ? { freeSlots: capProfile.freeSlots } : {}),
        slowCapPenalty,
        capSpeedTier,
        lowHeadroomPenalty,
        expiryBlock,
        indexerUrl: row.indexerUrl,
        indexerPenalty,
        capacityHint,
        modelGnTier: classifyModelGnTier(lowerModel),
        gnPerFlopScore,
        shortDurationPenalty,
        multiTurnPenalty:
          typeof offer.maxTurns === 'number' && offer.maxTurns >= 32
            ? 0
            : typeof offer.maxTurns === 'number' && offer.maxTurns >= 12
              ? 1
              : 2,
        provenRank: provenSet.size > 0 ? (provenSet.has(offer.miner) ? 0 : 1) : 0,
        unhealthyPenalty: unhealthySet.has(offer.miner) ? 1 : 0,
        avoidPenalty: avoidSet.has(offer.miner) ? 1 : 0,
        serverLeasedPenalty: row.serverLeased === true ? 0 : 1,
      });
    } catch {
      // Skip malformed untrusted offer rows
    }
  }

  candidates.sort((a, b) => {
    if (a.unhealthyPenalty !== b.unhealthyPenalty) return a.unhealthyPenalty - b.unhealthyPenalty;
    if (a.avoidPenalty !== b.avoidPenalty) return a.avoidPenalty - b.avoidPenalty;
    if (a.indexerPenalty !== b.indexerPenalty) return a.indexerPenalty - b.indexerPenalty;
    if (a.modelGnTier !== b.modelGnTier) return a.modelGnTier - b.modelGnTier;
    if (a.multiTurnPenalty !== b.multiTurnPenalty) return a.multiTurnPenalty - b.multiTurnPenalty;
    if (a.provenRank !== b.provenRank) return a.provenRank - b.provenRank;
    if (a.slowCapPenalty !== b.slowCapPenalty) return a.slowCapPenalty - b.slowCapPenalty;
    if (a.gnPerFlopScore !== b.gnPerFlopScore) return a.gnPerFlopScore > b.gnPerFlopScore ? -1 : 1;
    if (a.lowHeadroomPenalty !== b.lowHeadroomPenalty) {
      return a.lowHeadroomPenalty - b.lowHeadroomPenalty;
    }
    if (a.capSpeedTier !== b.capSpeedTier) return a.capSpeedTier - b.capSpeedTier;
    if (a.shortDurationPenalty !== b.shortDurationPenalty) {
      return a.shortDurationPenalty - b.shortDurationPenalty;
    }
    if (a.serverLeasedPenalty !== b.serverLeasedPenalty) {
      return a.serverLeasedPenalty - b.serverLeasedPenalty;
    }
    if (a.calibratedCap !== b.calibratedCap) return a.calibratedCap > b.calibratedCap ? -1 : 1;
    if (a.minEscrowRaw !== b.minEscrowRaw) return a.minEscrowRaw < b.minEscrowRaw ? -1 : 1;
    if (a.capacityHint !== b.capacityHint) return b.capacityHint - a.capacityHint;
    if (a.expiryBlock !== b.expiryBlock) return a.expiryBlock > b.expiryBlock ? -1 : 1;
    return 0;
  });

  let best = candidates[0];
  if (!best) return null;
  // Issue #4641 guard: preserve server order ONLY when the winning offer itself is explicitly
  // server-leased (`data[0]` under `X-Flop-Offer-Lease: leased`). Among equal-tier UNLEASED offers,
  // break ties with cryptographic randomness so concurrent buyers do not collide on `OfferNonceUsed`.
  if (options.randomizeTies === true && best.serverLeasedPenalty !== 0) {
    const topBand = candidates.filter(
      (c) =>
        c.avoidPenalty === best.avoidPenalty &&
        c.indexerPenalty === best.indexerPenalty &&
        c.modelGnTier === best.modelGnTier &&
        c.multiTurnPenalty === best.multiTurnPenalty &&
        c.provenRank === best.provenRank &&
        c.slowCapPenalty === best.slowCapPenalty &&
        c.gnPerFlopScore === best.gnPerFlopScore &&
        c.lowHeadroomPenalty === best.lowHeadroomPenalty &&
        c.capSpeedTier === best.capSpeedTier &&
        c.shortDurationPenalty === best.shortDurationPenalty &&
        c.minEscrowRaw === best.minEscrowRaw
    );
    if (topBand.length > 1) {
      const r =
        typeof options.randomFloatFn === 'function'
          ? options.randomFloatFn()
          : crypto.randomBytes(4).readUInt32BE(0) / 0x1_0000_0000;
      const clamped = Number.isFinite(r) ? Math.min(Math.max(r, 0), 0.999999999) : 0;
      best = topBand[Math.floor(clamped * topBand.length)] ?? best;
    }
  }
  return {
    miner: best.miner,
    endpoint: best.endpoint,
    model: best.model,
    ...(best.enclaveKey ? { enclaveKey: best.enclaveKey } : {}),
    minEscrowRaw: best.minEscrowRaw,
    expiryBlock: best.expiryBlock,
    ...(best.indexerUrl ? { indexerUrl: best.indexerUrl } : {}),
    ...(best.calibratedCap > 0n ? { calibratedCap: best.calibratedCap } : {}),
    ...(best.freeSlots !== undefined ? { freeSlots: best.freeSlots } : {}),
    ...(best.serverLeasedPenalty === 0 ? { serverLeased: true } : {}),
  };
}

/**
 * Classifies recent on-chain channels by most recent outcome per miner:
 * - Miners whose latest channel with our agent timed out are hard-blacklisted (`timedoutMiners`).
 * - Up to 3 miners whose latest channel settled cleanly are soft-rotated (`avoidMiners`).
 */
export function classifyHistoricalMiners(
  channels: Array<{ miner: string; status: string; openedBlock?: number }>
): { avoidMiners: string[]; timedoutMiners: string[] } {
  const ordered = [...channels].sort((a, b) => (b.openedBlock ?? 0) - (a.openedBlock ?? 0));
  const seen = new Set<string>();
  const avoidMiners: string[] = [];
  const timedoutMiners: string[] = [];

  for (const ch of ordered) {
    const miner = typeof ch.miner === 'string' ? ch.miner.trim() : '';
    const st = (ch.status || '').toLowerCase();
    // Ignore non-terminal in-flight statuses so an active open channel never masks a prior timeout.
    if (st !== 'timedout' && st !== 'timed_out' && st !== 'expired' && st !== 'settled') {
      continue;
    }
    if (!miner || seen.has(miner)) continue;
    seen.add(miner);
    if (st === 'timedout' || st === 'timed_out' || st === 'expired') {
      timedoutMiners.push(miner);
    } else if (st === 'settled' && avoidMiners.length < 3) {
      avoidMiners.push(miner);
    }
  }

  return { avoidMiners, timedoutMiners };
}

function summarizeDirectSettlement(
  settlement: DirectSessionResult['settlement']
): Record<string, unknown> {
  if ('minerPaid' in settlement) {
    return {
      status: 'settled',
      cooperative: settlement.cooperative,
      minerPaidFlop: formatFlop(settlement.minerPaid),
      burnedFlop: formatFlop(settlement.burned),
      aggregateGn: settlement.aggregateGn.toString(),
      txHash: settlement.txHash,
    };
  }
  return {
    status: 'settlement_posted',
    cooperative: false,
    aggregateGn: settlement.aggregateGn.toString(),
    challengeEnd: settlement.challengeEnd.toString(),
    txHash: settlement.txHash,
  };
}

export async function fetchGatewayHealth(
  gatewayUrl: string
): Promise<{ ok: boolean; status: number; data?: GatewayHealthMetadata; error?: string }> {
  const base = gatewayUrl.replace(/\/+$/, '');
  try {
    const res = await fetch(`${base}/health`, {
      headers: { Accept: 'application/json', 'User-Agent': 'TechnocoreAgentBot/1.0' },
      signal: AbortSignal.timeout(8000),
      cache: 'no-store',
    });
    if (!res.ok) {
      return { ok: false, status: res.status, error: `HTTP ${res.status}` };
    }
    const data = (await res.json()) as GatewayHealthMetadata;
    return { ok: true, status: res.status, data };
  } catch (err: unknown) {
    return {
      ok: false,
      status: 0,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function httpGetNoSecFetch(
  urlStr: string,
  timeoutMs = 20_000
): Promise<{ ok: boolean; status: number; body: string; refusalReason?: string }> {
  return new Promise((resolve, reject) => {
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(urlStr);
    } catch (err) {
      reject(err);
      return;
    }

    const transport = parsedUrl.protocol === 'http:' ? http : https;
    const req = transport.request(
      parsedUrl,
      {
        method: 'GET',
        headers: {
          Accept: 'text/plain, application/json',
          'User-Agent': 'TechnocoreAgentBot/1.0',
        },
        timeout: timeoutMs,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer | string) => {
          chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
        });
        res.on('end', () => {
          const status = res.statusCode ?? 0;
          const body = Buffer.concat(chunks).toString('utf8');
          const rawReason = res.headers['x-flop-refusal-reason'];
          const refusalReason = Array.isArray(rawReason) ? rawReason[0] : rawReason;
          resolve({
            ok: status >= 200 && status < 300,
            status,
            body,
            refusalReason: refusalReason?.trim() || undefined,
          });
        });
        res.on('error', reject);
      }
    );

    req.on('timeout', () => {
      req.destroy(new Error(`Request timed out after ${timeoutMs}ms`));
    });
    req.on('error', reject);
    req.end();
  });
}

export function buildOrganicAgentTask(
  seedIndex?: number,
  liveContext?: OrganicTaskLiveContext
): OrganicTaskSpec {
  const now = new Date();
  const daySeed = now.toISOString().slice(0, 10);
  const utcSlot = now.toISOString().slice(11, 16);
  const deterministic = typeof seedIndex === 'number' && Number.isFinite(seedIndex);
  const entropyTag = deterministic
    ? `d${Math.abs(Math.floor(seedIndex))}`
    : crypto.randomBytes(3).toString('hex');

  const blockLabel =
    liveContext?.blockNumber !== undefined ? `#${liveContext.blockNumber.toString()}` : undefined;
  const feeLabel =
    typeof liveContext?.feeMultiplierX === 'number' && Number.isFinite(liveContext.feeMultiplierX)
      ? `${liveContext.feeMultiplierX.toFixed(2)}x`
      : undefined;
  const escrowLabel =
    typeof liveContext?.escrowFlop === 'number' && Number.isFinite(liveContext.escrowFlop)
      ? `${liveContext.escrowFlop} FLOP`
      : '2.5 FLOP';
  const modelLabel = liveContext?.modelId?.trim() || 'qwen/qwen3-14b';
  const capLabel =
    liveContext?.calibratedCapGflops !== undefined && liveContext.calibratedCapGflops > 0n
      ? `${liveContext.calibratedCapGflops.toString()} G/s`
      : undefined;

  const liveNotes: string[] = [];
  if (blockLabel) liveNotes.push(`block ${blockLabel}`);
  if (feeLabel) liveNotes.push(`fee multiplier ${feeLabel}`);
  if (liveContext?.escrowFlop !== undefined) liveNotes.push(`escrow ${escrowLabel}`);
  if (capLabel) liveNotes.push(`miner cap ${capLabel}`);
  if (typeof liveContext?.offersInspected === 'number' && liveContext.offersInspected > 0) {
    liveNotes.push(`${liveContext.offersInspected} live offers`);
  }
  const telemetryClause =
    liveNotes.length > 0
      ? ` Use live session context (${liveNotes.join(', ')} on ${modelLabel} at ${utcSlot} UTC) where numerical examples apply.`
      : '';

  const lenses = [
    'Provide a thorough comparison table, two worked numerical calculations across normal vs congested conditions, and 4 detailed engineering takeaways.',
    'Write a thorough production architecture memo detailing design trade-offs, state invariants, failure recovery steps, and concrete edge-case mitigations.',
    'Include an exhaustive failure-mode matrix, root-cause telemetry signals, step-by-step triage procedure, and an actionable mitigation checklist.',
    'Present a full step-by-step quantitative derivation, sensitivity bounds, and practical pitfalls observed in live distributed deployments.',
    'Write a detailed technical design review comparing alternatives, operational metrics to alert on, and concrete test invariants to assert in CI.',
    'Provide an operational runbook and decision tree for engineers on call, covering detection thresholds, safe fallback transitions, and post-recovery verification.',
  ];

  const tasks: Array<{
    slug: string;
    topic: string;
    systemPrompt: string;
    turn1: string;
    turn2: string;
  }> = [
    {
      slug: 'substrate-invariants',
      topic: 'Substrate pallet escrow invariants',
      systemPrompt:
        'You are a careful senior systems engineer analyzing state-transition invariants in Substrate payment channels.',
      turn1: `Compare four payment-channel settlement paths (cooperative close, force_settle + finalize, open timeout, and expire_force_open) across trigger condition, finality deadline, funds recipient, and replay/nonce guard. Compute net fee overhead for an ${escrowLabel} escrow settled in 1 turn vs 3 turns assuming ${feeLabel ? `live multiplier ${feeLabel}` : '0.055 FLOP per extrinsic'}.`,
      turn2: 'Write a minimal checklist of invariant assertions an automated integration test should check after force_settle followed by finalize.',
    },
    {
      slug: 'distributed-idempotency',
      topic: 'Idempotent API reconciliation after network timeouts',
      systemPrompt:
        'You are a principal reliability engineer designing idempotent payment and queue clients.',
      turn1: 'Given four HTTP failure classes (429 rate_limit with Retry-After=3600, 503 queue_busy with Retry-After=30, 502 Bad Gateway HTML, and client socket timeout after 25s), classify each as definitive refusal vs ambiguous unknown, safe retry rule, and reconciliation query before retrying.',
      turn2: 'Give a compact state machine (states and allowed transitions) for recovering cleanly from an unknown transaction outcome.',
    },
    {
      slug: 'ed25519-multicodec',
      topic: 'Ed25519 did:key verification and canonical signing',
      systemPrompt:
        'You are a cryptography engineer reviewing message authentication protocols and key encoding.',
      turn1: 'Compare W3C did:key (Ed25519 multicodec 0xed01 + base58btc) and Substrate SS58 (prefix 42 + 32-byte pubkey + 2-byte blake2b512 checksum) on byte length, prefix bytes, checksum algorithm, and encoding pitfalls. Explain why domain-separated payloads block cross-chain replay.',
      turn2: 'List 4 concrete unit tests that verify signature rejection on tampered delimiters, replayed nonces, and trailing padding.',
    },
    {
      slug: 'poui-microstructure',
      topic: 'Verifiable decentralized inference economics',
      systemPrompt:
        'You are a protocol economist evaluating Proof-of-Useful-Inference compute markets.',
      turn1: `Compare three inference pricing models (escrow-capped pricing, fixed per-G_n spot pricing, and forward capacity leases) on predictable agent cost, miner utilization incentives, and self-mining resistance. Estimate effective unit cost across 15,000 vs 30,000 G_n turns for an ${escrowLabel} budget.`,
      turn2: 'Summarize two quantitative metrics a dashboard should track to spot latency degradation before slash thresholds trigger.',
    },
    {
      slug: 'finality-lag-safety',
      topic: 'Finality lag and stale RPC replica detection',
      systemPrompt:
        'You are a blockchain infrastructure engineer analyzing Substrate RPC pools and transaction lifecycles.',
      turn1: 'Analyze four Substrate RPC edge cases (load-balanced syncing replica behind head, 64-block mortal era under finality lag, dropped mempool tx, and best-block vs finalized-block reads) with impact, detection signal, and exact client recovery action.',
      turn2: 'List three defensive pre-flight checks a wallet submitter should perform before signing an escrow-locking extrinsic.',
    },
    {
      slug: 'merkle-transcript-commitments',
      topic: 'Merkle transcript commitments for multi-turn inference',
      systemPrompt:
        'You are a protocol security engineer reviewing off-chain execution receipts and dispute proofs.',
      turn1: 'Compare linear hash chains vs binary Merkle transcript roots for 1-turn, 4-turn, and 16-turn verifiable inference sessions across proof size, omission resistance, reordering resistance, and partial dispute cost.',
      turn2: 'Describe one edge case where an agent should refuse to sign a turn acknowledgement even after receiving valid text output.',
    },
    {
      slug: 'tee-calibration-leases',
      topic: 'Hardware calibration leases and burst caps',
      systemPrompt:
        'You are a distributed GPU scheduling engineer reviewing capacity leases and settlement pacing.',
      turn1: `Compare four GPU serving tiers (4B, 8B, 14B, and 32B-FP8 models) on memory bandwidth, single-turn latency budget under a 60s timeout, calibrated burst cap pacing, and compute density per 768-token turn.`,
      turn2: 'Explain how a client should handle a miner whose live calibration cap drops mid-session.',
    },
    {
      slug: 'da-evidence-retention',
      topic: 'Data availability retention classes for auditability',
      systemPrompt:
        'You are a storage protocol engineer analyzing short-lived dispute data availability.',
      turn1: 'Contrast ephemeral, challenge-window, and long-term data availability commitments for inference dispute resolution across retention window, on-chain bytes pinned, storage cost profile, and challenger failure mode.',
      turn2: 'Outline a concise verification flow for a challenger checking whether published transcript bytes match the settled root.',
    },
    {
      slug: 'rate-limiting-backpressure',
      topic: 'Queue backpressure and fair public API admission',
      systemPrompt:
        'You are a backend SRE designing fair public API queues under bursty traffic.',
      turn1: 'Compare four API admission controls (per-IP WAF rate limit, shared rolling daily cap, async 202 receipt queues, and on-chain 24h cooldown verification) across Sybil resistance, user UX, and optimal client retry cadence.',
      turn2: 'Provide a compact policy for jittered retry intervals and circuit breaking in autonomous CLI agents.',
    },
    {
      slug: 'multi-operator-routing',
      topic: 'Multi-operator routing and offer-nonce contention',
      systemPrompt:
        'You are a distributed systems architect optimizing client routing across heterogeneous compute nodes.',
      turn1: 'Evaluate four client routing heuristics (lowest minEscrow, highest calibrated burst cap, on-chain unused-nonce pre-filtering, and round-robin across independent operators) on contention risk, timeout risk, and failover behavior.',
      turn2: 'Describe two telemetry signals a client can read from public chain history to avoid overloaded endpoints.',
    },
    {
      slug: 'kv-cache-batching',
      topic: 'LLM KV-cache memory sizing and continuous batching',
      systemPrompt:
        'You are an ML inference systems engineer optimizing transformer serving engines on modern GPUs.',
      turn1: `Calculate approximate KV-cache VRAM footprint for a 14B parameter grouped-query-attention transformer serving concurrent 2,048-token contexts in BF16 vs FP8, and explain how paged attention reduces memory fragmentation under mixed prefill/decode workloads.`,
      turn2: 'List three concrete metrics (TTFT, TPOT, preemption rate) that signal a serving batch size is set too aggressively.',
    },
    {
      slug: 'postgres-mvcc-indexing',
      topic: 'PostgreSQL MVCC bloat and high-write time-series indexing',
      systemPrompt:
        'You are a database internals engineer tuning high-throughput relational indexers.',
      turn1: 'Compare B-tree, BRIN, and hash indexes for an append-heavy blockchain event indexer handling 3M+ rows with frequent status updates (open -> settled/timedout), covering write amplification, autovacuum pressure, and point-lookup latency.',
      turn2: 'Explain how HOT (Heap-Only Tuple) updates work and what schema mistake silently disables them.',
    },
    {
      slug: 'websocket-resilience',
      topic: 'WebSocket connection pooling and heartbeat recovery',
      systemPrompt:
        'You are a network systems engineer hardening long-lived WebSocket clients behind reverse proxies.',
      turn1: 'Analyze half-open TCP sockets, proxy idle-timeout drops, and stale-replica pinning behind Cloudflare WebSocket pools. Compare reconnect-per-call vs health-checked shared connections with bounded RPC timeouts.',
      turn2: 'Specify exact timeout and disconnect cleanup invariants to prevent leaked event listeners in Node.js.',
    },
    {
      slug: 'rust-async-cancellation',
      topic: 'Rust async cancellation safety in consensus and networking',
      systemPrompt:
        'You are a systems Rust engineer auditing Tokio-based networking and state machines.',
      turn1: 'Explain why `tokio::select!` breaks cancellation safety for non-idempotent I/O futures, contrast `AsyncReadExt::read` vs buffered framing, and show how to design a cancel-safe RPC request pipeline.',
      turn2: 'Give three code-review red flags that indicate a dropped future can corrupt shared channel state.',
    },
    {
      slug: 'typescript-boundary-validation',
      topic: 'Runtime schema validation at untrusted API boundaries',
      systemPrompt:
        'You are a staff TypeScript security engineer hardening financial and RPC client libraries.',
      turn1: 'Compare manual narrowing, JSON Schema, and strict structural parsers for validating untrusted indexer offers (BigInt strings, hex hashes, URLs, and numeric bounds) so malformed payloads never trigger NaN arithmetic or unintended transfers.',
      turn2: 'List four concrete fuzz-test inputs every decimal-to-BigInt currency parser should reject cleanly.',
    },
    {
      slug: 'consensus-split-brain',
      topic: 'Finality gadgets, fork choice, and safe-mode freezes',
      systemPrompt:
        'You are a consensus protocol researcher analyzing BFT finality lag and liveness trade-offs.',
      turn1: 'Compare longest-chain fork choice paired with a BFT finality gadget (e.g., BABE + GRANDPA/Aleph) when finality lags 30 vs 120 blocks. Explain why settlement channels should read finalized state rather than best-block state.',
      turn2: 'Describe how foreign-chain HTLC timeout margins must expand when local finality enters safe mode.',
    },
    {
      slug: 'auction-fee-markets',
      topic: 'Dynamic fee multipliers and priority congestion control',
      systemPrompt:
        'You are a mechanism-design engineer analyzing blockchain transaction fee markets.',
      turn1: `Analyze exponential dynamic fee multipliers (like Substrate nextFeeMultiplier oscillating between 1x and 100x, currently ${feeLabel ?? '10x'}) versus EIP-1559 base fees on fee predictability, spike damping, and client fee-guard design.`,
      turn2: 'Derive a safe pre-submission profitability rule for recovery transactions whose fixed cost can exceed the recovered escrow.',
    },
    {
      slug: 'cloud-ci-stateless-workers',
      topic: 'Stateless cron orchestration and concurrency locking',
      systemPrompt:
        'You are a DevOps and distributed-cron engineer designing zero-overlap autonomous workflows.',
      turn1: 'Compare stateful VM daemons vs stateless ephemeral CI runners with concurrency groups and on-chain state reconstruction. Detail how to avoid overlapping financial transactions when a job exceeds its trigger interval.',
      turn2: 'Explain why deriving cooldowns and blacklists from finalized chain state beats relying on local JSON caches.',
    },
  ];

  const idx = deterministic
    ? Math.abs(Math.floor(seedIndex)) % tasks.length
    : crypto.randomInt(0, tasks.length);
  const lensIdx = deterministic
    ? Math.abs(Math.floor(seedIndex)) % lenses.length
    : crypto.randomInt(0, lenses.length);

  const chosen = tasks[idx] ?? tasks[0];
  const lens = lenses[lensIdx] ?? lenses[0];

  return {
    id: `${chosen.slug}-${daySeed}-${entropyTag}`,
    topic: chosen.topic,
    systemPrompt: `${chosen.systemPrompt} ${lens}`,
    turns: [
      `${chosen.turn1}${telemetryClause}`,
      chosen.turn2,
    ],
  };
}

export async function probeTestnetHealth(
  seedHex: string,
  config: FlopTestnetEnvConfig,
  options: { allowDevnetProbe?: boolean } = {}
): Promise<void> {
  const identity = await deriveAgentSubstrateIdentity(seedHex, config.substrateUri);
  const roomHealth = await getRoomHealth(config.roomName, config.technocoreUrl, identity.did);
  const state = loadLocalAgentState(config.stateFilePath);

  console.log('================================================================');
  console.log('FLOP NETWORK TESTNET (ERA-T) PRE-FLIGHT DOCTOR');
  console.log('================================================================');
  console.log(`Target Network    : ${config.network.toUpperCase()}`);
  console.log(`Agent DID         : ${identity.did}`);
  console.log(`Substrate SS58(42): ${identity.ss58Address}`);
  console.log(`Technocore Room   : /r/${roomHealth.room} (${roomHealth.exists ? 'LIVE' : 'MISSING'}, ${roomHealth.totalMessages} msgs, reap in ${roomHealth.hoursUntilReap}h)`);
  console.log(`DID Note KV       : ${roomHealth.didNotePath ?? 'n/a'} (${roomHealth.didNoteExists ? 'HTTP 200 OK' : 'MISSING'})`);
  console.log(`Configured RPC    : ${config.rpcUrl}`);
  console.log(`Configured Gateway: ${config.gatewayUrl || 'none'}`);
  console.log(`Configured Faucet : ${config.faucetUrl ?? 'none'}`);
  console.log(`ConfiguredExplorer: ${config.explorerUrl}`);
  console.log(`Configured Indexer: ${config.indexerUrl ?? 'none'}`);
  if (config.network === 'testnet') {
    console.log(`Pinned Genesis    : ${FLOP_TESTNET_GENESIS_HASH}`);
  }
  console.log(`Local State File  : ${config.stateFilePath}`);
  console.log(`Last Faucet Claim : ${state.lastFaucetAttemptAt ?? 'none'} (${state.lastFaucetOutcome ?? 'n/a'})`);
  console.log('----------------------------------------------------------------');

  // Query FLOPScan sequentially to avoid burst HTTP 503 rate limits
  const scanStats = await fetchFlopscanStats(config.explorerUrl);
  const spendStats = await fetchFlopscanInferenceSpend(config.explorerUrl);
  const voucherStats = await fetchFlopscanAccountVouchers(
    config.explorerUrl,
    identity.ss58Address
  );
  if (scanStats.ok && scanStats.data) {
    const s = scanStats.data;
    const finBlock = s.finality?.finalizedBlock ?? 'n/a';
    const finState = s.finality?.state ?? 'n/a';
    const consState = s.consensus?.state ?? 'n/a';
    const peers = s.consensus?.peers ?? 'n/a';
    console.log(
      `FLOPScan Chain    : block #${s.latestBlockNumber} (finalized #${finBlock}, ${finState}) | consensus=${consState} peers=${peers}`
    );
    console.log(
      `FLOPScan Network  : validators=${s.activeValidators}, miners=${s.registeredMiners}, agents=${s.activeAgents}, accounts=${s.totalAccounts}, htlcs=${s.totalHTLCs}, proofs24h=${s.proofs24h}`
    );
  } else {
    console.log(`FLOPScan Chain    : UNREACHABLE (${scanStats.error ?? `HTTP ${scanStats.status}`})`);
  }
  if (spendStats.ok && spendStats.data) {
    const sp = spendStats.data;
    const spentFlop = formatFlop(BigInt(sp.totalSpentRaw || '0'));
    console.log(
      `FLOPScan Spend    : settledChannels=${sp.settledChannels}, uniqueAgents=${sp.uniqueAgents}, totalSpent=${spentFlop} FLOP`
    );
  }
  if (voucherStats.ok && voucherStats.data) {
    const streams = Array.isArray(voucherStats.data.streams) ? voucherStats.data.streams : [];
    const agentStreams = streams.filter((st) => st.source.toLowerCase() === 'agent');
    const agentTotalRaw = agentStreams.reduce((acc, st) => acc + BigInt(st.totalUnits || '0'), 0n);
    const agentMints = agentStreams.reduce((acc, st) => acc + (st.mints || 0), 0);
    const lastBlock = agentStreams.reduce<number | undefined>(
      (max, st) =>
        typeof st.lastBlock === 'number' && (max === undefined || st.lastBlock > max)
          ? st.lastBlock
          : max,
      undefined
    );
    const otherStreams = streams.filter((st) => st.source.toLowerCase() !== 'agent');
    const extraSummary =
      otherStreams.length > 0
        ? ` | other=${otherStreams.map((st) => `${st.source}:${formatFlop(BigInt(st.totalUnits || '0'))}`).join(',')}`
        : '';
    console.log(
      `Agent Vouchers    : ${formatFlop(agentTotalRaw)} units (${agentMints} mints${lastBlock !== undefined ? `, lastBlock=#${lastBlock}` : ''})${extraSummary}`
    );
  } else {
    console.log(
      `Agent Vouchers    : UNREACHABLE (${voucherStats.error ?? `HTTP ${voucherStats.status}`})`
    );
  }

  let faucetMatchesTestnet = false;
  if (config.faucetUrl) {
    const [chainMeta, limitsRes, healthRes] = await Promise.all([
      fetchFaucetChainMetadata(config.faucetUrl),
      fetchFaucetLimits(config.faucetUrl),
      fetchFaucetHealth(config.faucetUrl),
    ]);
    if (chainMeta.ok && chainMeta.data) {
      const genesisOk =
        config.network !== 'testnet' ||
        chainMeta.data.genesisHash.toLowerCase() === FLOP_TESTNET_GENESIS_HASH;
      faucetMatchesTestnet = genesisOk;
      const genesisTag =
        config.network === 'testnet'
          ? genesisOk
            ? '[GENESIS MATCH]'
            : '[GENESIS MISMATCH]'
          : '';
      const asyncTag = chainMeta.data.asyncClaims === true ? ' [ASYNC QUEUE]' : '';
      console.log(
        `Faucet /chain     : REACHABLE (${chainMeta.data.network}, genesis ${chainMeta.data.genesisHash.slice(0, 14)}...) ${genesisTag}${asyncTag}`.trim()
      );
      if (chainMeta.data.technocoreBot) {
        console.log(`Faucet Bot        : room=/r/${chainMeta.data.technocoreBot.room} did=${chainMeta.data.technocoreBot.did}`);
      }
    } else {
      console.log(`Faucet /chain     : NOT LIVE YET (${chainMeta.error ?? `HTTP ${chainMeta.status}`})`);
    }
    if (healthRes.ok && healthRes.data) {
      const d = healthRes.data;
      const signerOk = d.dependencies?.signer?.ok ? 'ok' : 'err';
      const indexerOk = d.dependencies?.indexer?.ok ? 'ok' : 'err';
      const lag = d.dependencies?.indexer?.details?.lagBlocks ?? 'n/a';
      const agentReady = isAgentFaucetReady(d, limitsRes.data);
      const healthLabel = d.ready
        ? 'READY'
        : agentReady
          ? 'AGENT FAUCET OPEN (sponsor cap full)'
          : 'NOT READY';
      console.log(
        `Faucet /health    : ${healthLabel} (live=${String(Boolean(d.live))}, signer=${signerOk}, indexer=${indexerOk} lag=${lag})`
      );
    } else {
      console.log(
        `Faucet /health    : NOT READY (${healthRes.error ?? `HTTP ${healthRes.status}`})`
      );
    }
    if (limitsRes.ok && limitsRes.data?.faucet) {
      const f = limitsRes.data.faucet;
      if (f.agent) {
        const multTag =
          f.agent.refillSpendMultiplier !== undefined
            ? `, refillMult=${f.agent.refillSpendMultiplier}x, cap24h=${f.agent.rolling24HourCapFlop ?? 'n/a'} FLOP`
            : '';
        const queueTag = f.agent.queue
          ? `, queue=${f.agent.queue.waiting ?? 0}/${f.agent.queue.capacity ?? 0}(accepting=${String(Boolean(f.agent.queue.accepting))})`
          : '';
        console.log(
          `Faucet Agent Tier : grant=${f.agent.grantFlop ?? 'n/a'} FLOP, refill=${f.agent.refillFlop ?? 'n/a'} FLOP${multTag}${queueTag}, path=${f.agent.claimPath ?? 'n/a'}, rolloverRequiresSpend=${String(f.agent.rolloverRequiresSpend ?? 'n/a')}`
        );
      }
      if (f.dailyCap) {
        console.log(
          `Faucet Daily Cap  : remaining=${f.dailyCap.remainingFlop ?? 'n/a'} / ${f.dailyCap.limitFlop ?? 'n/a'} FLOP (pending=${f.pendingGrants ?? 0})`
        );
      }
    }
  }

  const [gwModels, gwHealth] = config.gatewayUrl
    ? await Promise.all([
      getLiveFlopModels(config.gatewayUrl),
      fetchGatewayHealth(config.gatewayUrl),
    ])
    : [
      [] as FlopModelInfo[],
      { ok: false, status: 0 } as {
        ok: boolean;
        status: number;
        data?: GatewayHealthMetadata;
        error?: string;
      },
    ];

  if (gwHealth.ok && gwHealth.data) {
    const h = gwHealth.data;
    const expected = h.network?.expected_genesis_hash?.toLowerCase();
    const observed = h.network?.observed_genesis_hash?.toLowerCase();
    const genesisStatus =
      expected && observed
        ? expected === observed &&
          (config.network !== 'testnet' || observed === FLOP_TESTNET_GENESIS_HASH)
          ? 'MATCH'
          : 'MISMATCH'
        : 'n/a';
    const settleOk = h.dependencies?.settlement?.ok ? 'ok' : 'err';
    console.log(
      `Gateway /health   : ${h.status === 'ok' ? 'OK' : String(h.status ?? 'UNKNOWN')} (v${h.image?.version ?? h.version ?? 'n/a'}, genesis=${genesisStatus}, settlement=${settleOk})`
    );
  } else if (config.gatewayUrl) {
    console.log(
      `Gateway /health   : UNREACHABLE (${gwHealth.error ?? `HTTP ${gwHealth.status}`})`
    );
  }
  const modelIds = gwModels.map((m) => m.id).join(', ');
  console.log(
    `Gateway /v1/models: ${gwModels.length > 0 ? `ONLINE (${gwModels.length} models: ${modelIds})` : 'NOT LIVE YET / UNREACHABLE'}`
  );

  if (options.allowDevnetProbe && config.network !== 'devnet') {
    const devnet = getFlopNetworkProfile('devnet');
    const devChain = devnet.faucet ? await fetchFaucetChainMetadata(devnet.faucet) : { ok: false, status: 0 };
    const devModels = devnet.gateway ? await getLiveFlopModels(devnet.gateway) : [];
    console.log('----------------------------------------------------------------');
    console.log(`Devnet Baseline   : faucet=${devChain.ok ? `OK (${devChain.data?.technocoreBot?.room ?? 'no-bot'})` : 'ERR'}, models=${devModels.length}`);
  }

  // Check on-chain RPC connectivity & balance when live
  try {
    let api: FlopApi;
    try {
      const freshConn = await connectFreshFlopApi(config.rpcUrl, {
        expectedGenesisHash: config.network === 'testnet' ? D10_FAUCET_GENESIS_HASH : undefined,
        timeoutMs: 25_000,
        maxAttempts: 3,
        minBlockNumber:
          scanStats.data?.latestBlockNumber && scanStats.data.latestBlockNumber > 0
            ? BigInt(scanStats.data.latestBlockNumber)
            : undefined,
        minFinalizedBlock:
          scanStats.data?.finality?.finalizedBlock && scanStats.data.finality.finalizedBlock > 0
            ? BigInt(scanStats.data.finality.finalizedBlock)
            : undefined,
      });
      api = freshConn.api;
    } catch {
      api = await connectFlopApi(config.rpcUrl, undefined, {
        expectedGenesisHash: config.network === 'testnet' ? D10_FAUCET_GENESIS_HASH : undefined,
        timeoutMs: 30_000,
      });
    }
    const chainClient = FlopChainClient.fromApi(api, identity.pair);
    try {
      const info = await chainClient.getAccountInfo(identity.ss58Address);
      const health = await chainClient.health();
      const specVer = api.runtimeVersion.specVersion.toString();
      const multRaw = await readLiveFeeMultiplierRaw(api);
      const multX = Number(multRaw / 10_000_000_000_000_000n) / 100;
      const estOpenFee = estimateOpenFeeFromMultiplierRaw(multRaw);
      console.log(
        `RPC Node Status   : CONNECTED (runtime=${specVer}, peers=${health.peers}, syncing=${health.isSyncing})`
      );
      console.log(`On-Chain Balance  : ${formatFlop(info.free)} FLOP free (decimals=${FLOP_DECIMALS})`);
      console.log(
        `Fee Multiplier    : ${multX.toFixed(2)}x (~${formatFlop(estOpenFee)} FLOP est. open fee)`
      );
    } finally {
      await chainClient.disconnect();
    }
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.log(`RPC Node Status   : NOT REACHABLE YET (${msg.slice(0, 120)})`);
  }

  console.log('----------------------------------------------------------------');
  const minersCount = scanStats.data?.registeredMiners ?? 0;
  const agentsCount = scanStats.data?.activeAgents ?? 0;
  const currentBlock = scanStats.data?.latestBlockNumber ?? 0;
  if (config.network === 'testnet' && !faucetMatchesTestnet) {
    console.log(
      `Readiness Summary : Testnet faucet not live/matched yet (miners=${minersCount}, agents=${agentsCount}, gatewayModels=${gwModels.length}).`
    );
    console.log('Hold faucet/spend until Faucet /chain reports [GENESIS MATCH].');
  } else if (config.network === 'testnet' && minersCount === 0) {
    console.log(
      `Readiness Summary : Testnet faucet is LIVE ([GENESIS MATCH]), awaiting active miners (miners=${minersCount}, agents=${agentsCount}, gatewayModels=${gwModels.length}).`
    );
    console.log('Safe for single-shot: npm run flop-testnet:faucet | Hold --spend until miners activate.');
  } else if (config.network === 'testnet' && currentBlock >= FLOP_SCORED_VOUCHER_START_BLOCK) {
    console.log(
      `Readiness Summary : Scored Agent Voucher Campaign LIVE (eligible since block #${FLOP_SCORED_VOUCHER_START_BLOCK}; miners=${minersCount}, agents=${agentsCount}, gatewayModels=${gwModels.length}).`
    );
    console.log(
      'Ready for direct ComputeChannel spend (1:1 Agent vouchers on settle): npm run flop-testnet:spend -- --escrow 1'
    );
  } else if (config.network === 'testnet') {
    console.log(
      `Readiness Summary : Testnet Gateway & Miners LIVE (miners=${minersCount}, models=${gwModels.length}, agents=${agentsCount}).`
    );
    console.log('Ready for direct ComputeChannel spend: npm run flop-testnet:spend -- --escrow 1');
  } else {
    console.log(
      `Readiness Summary : Network online (miners=${minersCount}, agents=${agentsCount}, models=${gwModels.length}).`
    );
    console.log('Ready to run: npm run flop-testnet:run');
  }
  console.log('================================================================');
}

/**
 * Claims testnet $FLOP via the official HTTPS Faucet API or its verified
 * Technocore Faucet Bot, enforcing strict anti-sybil / no-blind-retry guards.
 */
export async function claimDailyFaucet(
  seedHex: string,
  config: FlopTestnetEnvConfig,
  options: {
    viaTechnocoreBot?: boolean;
    skipNetworkMatch?: boolean;
    reconcileUnknown?: boolean;
    timeoutMs?: number;
  } = {}
): Promise<{
  claimed: boolean;
  outcome: string;
  txHash?: string;
  reason?: string;
  refusalCode?: string;
  retryAfterSeconds?: number;
  httpStatus?: number;
  nonce?: string;
  transferStatus?: string;
}> {
  if (!config.faucetUrl) {
    return { claimed: false, outcome: 'unavailable', reason: 'No FLOP_FAUCET_URL configured' };
  }

  const identity = await deriveAgentSubstrateIdentity(seedHex, config.substrateUri);
  const state = loadLocalAgentState(config.stateFilePath);

  let reconcileNonce: string | undefined;
  if (state.lastFaucetAttemptAt && state.network === config.network) {
    const elapsed = Date.now() - Date.parse(state.lastFaucetAttemptAt);
    if (state.lastFaucetOutcome === 'unknown') {
      if (!options.reconcileUnknown) {
        return {
          claimed: false,
          outcome: 'unknown_pending_reconcile',
          nonce: state.lastFaucetNonce,
          reason:
            'Prior faucet request outcome was unknown; run with --reconcile to verify balance and repeat the same nonce safely.',
        };
      }

      const { api } = await connectFreshFlopApi(config.rpcUrl, {
        expectedGenesisHash: config.network === 'testnet' ? D10_FAUCET_GENESIS_HASH : undefined,
        timeoutMs: 25_000,
        maxAttempts: 4,
      });
      const chainClient = FlopChainClient.fromApi(api, identity.pair);
      try {
        const acct = await chainClient.getAccountInfo(identity.ss58Address);
        if (acct.free > 0n) {
          state.lastFaucetOutcome = 'accepted';
          saveLocalAgentState(config.stateFilePath, state);
          return {
            claimed: true,
            outcome: 'reconciled_onchain',
            nonce: state.lastFaucetNonce,
            reason: `Balance already credited on-chain (${formatFlop(acct.free)} FLOP free)`,
          };
        }
      } finally {
        await chainClient.disconnect();
      }

      if (state.lastFaucetNonce) {
        reconcileNonce = state.lastFaucetNonce;
      }
    } else if (
      config.network !== 'testnet' &&
      state.lastFaucetOutcome === 'accepted' &&
      Number.isFinite(elapsed) &&
      elapsed < FAU_COOLDOWN_MS
    ) {
      const hrsLeft = ((FAU_COOLDOWN_MS - elapsed) / 3_600_000).toFixed(1);
      return {
        claimed: false,
        outcome: 'cooldown',
        reason: `Already claimed within 24h (${hrsLeft}h remaining before next daily faucet claim).`,
      };
    }
  }

  const chainCheck = await fetchFaucetChainMetadata(config.faucetUrl);
  if (!chainCheck.ok || !chainCheck.data) {
    return {
      claimed: false,
      outcome: 'unavailable',
      reason: `Faucet /chain unreachable: ${chainCheck.error ?? `HTTP ${chainCheck.status}`}`,
    };
  }

  if (!options.skipNetworkMatch && chainCheck.data.network !== config.network) {
    return {
      claimed: false,
      outcome: 'network_mismatch',
      reason: `Refusing claim: expected network=${config.network}, faucet /chain reported ${chainCheck.data.network}`,
    };
  }

  if (
    !options.skipNetworkMatch &&
    config.network === 'testnet' &&
    chainCheck.data.genesisHash?.toLowerCase() !== FLOP_TESTNET_GENESIS_HASH
  ) {
    return {
      claimed: false,
      outcome: 'genesis_mismatch',
      reason: `Refusing claim: expected Testnet genesis ${FLOP_TESTNET_GENESIS_HASH}, faucet /chain reported ${chainCheck.data.genesisHash}`,
    };
  }

  if (options.viaTechnocoreBot && chainCheck.data.technocoreBot) {
    const bot = chainCheck.data.technocoreBot;
    const preHealth = await getRoomHealth(bot.room, config.technocoreUrl);
    const lastSeq = preHealth.messages.at(-1)?.seq ?? 0;
    const nonce = Date.now();
    const cmdText = `!faucet request ${identity.ss58Address} ${nonce}`;
    const postRes = await postSignedTechnocoreMessage(seedHex, bot.room, nonce, cmdText, config.technocoreUrl);

    if (postRes.status !== 200) {
      return {
        claimed: false,
        outcome: 'refused',
        reason: `Technocore faucet room post failed (HTTP ${postRes.status}): ${postRes.text}`,
      };
    }

    // Long-poll once for the bot's signed reply (`patterns.md` §8)
    const pollRes = await fetch(
      `${config.technocoreUrl}/r/${bot.room}?since=${lastSeq}&wait=10&format=json`,
      { headers: { 'User-Agent': 'TechnocoreAgentBot/1.0' }, signal: AbortSignal.timeout(15_000) }
    );
    if (!pollRes.ok) {
      return { claimed: false, outcome: 'unknown', reason: `Technocore poll failed: HTTP ${pollRes.status}` };
    }
    const pollJson = (await pollRes.json()) as {
      messages?: Array<{ seq: number; from?: string; sender?: string; text?: string; sig?: string; nonce?: number }>;
    };
    const botReply = (pollJson.messages ?? []).find((m) => {
      const sender = m.from || m.sender || '';
      const text = m.text || '';
      if (sender !== bot.did || typeof m.sig !== 'string' || m.nonce === undefined) return false;
      if (!verifyRoomMessage(bot.did, bot.room, m.nonce, text, m.sig)) return false;
      return (
        text.includes(`fund|${identity.ss58Address}|${nonce}`) ||
        text.includes(identity.ss58Address) ||
        text.includes(String(nonce))
      );
    });

    if (!botReply?.text) {
      state.lastFaucetAttemptAt = new Date().toISOString();
      state.lastFaucetOutcome = 'unknown';
      state.address = identity.ss58Address;
      state.network = config.network;
      saveLocalAgentState(config.stateFilePath, state);
      return {
        claimed: false,
        outcome: 'unknown',
        reason: 'Did not receive a verified signed reply from the official faucet bot within 10s.',
      };
    }

    const challenge = `fund|${identity.ss58Address}|${nonce}`;
    if (!botReply.text.includes(challenge)) {
      const txMatch = botReply.text.match(/\b(0x[0-9a-fA-F]{64})\b/);
      state.lastFaucetAttemptAt = new Date().toISOString();
      state.address = identity.ss58Address;
      state.network = config.network;
      if (txMatch && !botReply.text.includes('Unsigned challenge:')) {
        state.lastFaucetOutcome = 'accepted';
        state.lastFaucetTxHash = txMatch[1];
        saveLocalAgentState(config.stateFilePath, state);
        return {
          claimed: true,
          outcome: 'accepted',
          txHash: txMatch[1],
          reason: botReply.text.slice(0, 300),
        };
      }
      state.lastFaucetOutcome = 'refused';
      saveLocalAgentState(config.stateFilePath, state);
      return {
        claimed: false,
        outcome: 'refused',
        reason: botReply.text.slice(0, 300),
      };
    }

    const signedChallenge = signChallengeBytes(seedHex, challenge);
    const urlOriginMatch = botReply.text.match(/https:\/\/[a-z0-9.-]+(?=\/faucet\/fund\/)/i);
    const faucetBase = (urlOriginMatch ? urlOriginMatch[0] : config.faucetUrl).replace(/\/+$/, '');
    const fundUrl = `${faucetBase}/faucet/fund/${identity.ss58Address}/${nonce}/${signedChallenge.sigHex}`;
    const claimRes = await httpGetNoSecFetch(fundUrl, 20_000);
    state.lastFaucetAttemptAt = new Date().toISOString();
    state.address = identity.ss58Address;
    state.network = config.network;
    state.lastFaucetOutcome = claimRes.ok ? 'accepted' : claimRes.status >= 500 || claimRes.status === 0 ? 'unknown' : 'refused';
    const txMatch = claimRes.body.match(/\b(0x[0-9a-fA-F]{64})\b/);
    if (claimRes.ok && txMatch) {
      state.lastFaucetTxHash = txMatch[1];
    }
    saveLocalAgentState(config.stateFilePath, state);
    return {
      claimed: claimRes.ok,
      outcome: state.lastFaucetOutcome,
      txHash: claimRes.ok && txMatch ? txMatch[1] : undefined,
      reason: claimRes.refusalReason
        ? `${claimRes.refusalReason}: ${claimRes.body.slice(0, 260)}`
        : claimRes.body.slice(0, 300),
    };
  }

  if (config.network === 'testnet') {
    let claimPath: string | undefined;
    if (!reconcileNonce) {
      const [healthRes, limitsRes] = await Promise.all([
        fetchFaucetHealth(config.faucetUrl),
        fetchFaucetLimits(config.faucetUrl),
      ]);
      if (!isAgentFaucetReady(healthRes.data, limitsRes.data)) {
        const signerOk = healthRes.data?.dependencies?.signer?.ok;
        const indexerOk = healthRes.data?.dependencies?.indexer?.ok;
        const signingHeld = healthRes.data?.dependencies?.signing?.held === true;
        const signingReason = healthRes.data?.dependencies?.signing?.reason;
        const faucetStatus =
          healthRes.data?.dependencies?.funding?.faucet?.status ??
          limitsRes.data?.faucet?.status ??
          'unknown';
        return {
          claimed: false,
          outcome: 'unavailable',
          reason: `Agent faucet not open (${healthRes.error ?? `HTTP ${healthRes.status}`}, faucet=${faucetStatus}, signer=${String(signerOk)}, indexer=${String(indexerOk)}, signingHeld=${String(signingHeld)}${signingReason ? ` [${signingReason}]` : ''}). Aborted before signing.`,
        };
      }

      claimPath = limitsRes.data?.faucet?.agent?.claimPath;

      // Stateless on-chain rolling-24h cap & post-grant spend check (no fixed 24h lock on qualifying refills)
      const onchainCooldown = await fetchOnchainFaucetCooldown(
        config.explorerUrl,
        identity.ss58Address,
        limitsRes.data?.faucet?.signer,
        {
          rolling24HourCapFlop: limitsRes.data?.faucet?.agent?.rolling24HourCapFlop,
        }
      );
      if (onchainCooldown.inCooldown) {
        return {
          claimed: false,
          outcome: 'cooldown',
          txHash: onchainCooldown.lastGrantTxHash,
          reason:
            onchainCooldown.reason ??
            `Already funded on-chain within 24h (${onchainCooldown.hoursRemaining ?? 0}h remaining, lastGrant=${onchainCooldown.lastGrantAt ?? 'n/a'}).`,
        };
      }
    }

    const res = await postSignedTestnetAgentClaim(identity, config.faucetUrl, {
      claimPath,
      nonce: reconcileNonce,
      async: chainCheck.data.asyncClaims === true,
      timeoutMs: options.timeoutMs ?? 120_000,
    });

    state.address = identity.ss58Address;
    state.network = config.network;
    state.lastFaucetAttemptAt = new Date().toISOString();
    state.lastFaucetOutcome = res.outcome;
    state.lastFaucetNonce = res.nonce;
    if (res.txHash) state.lastFaucetTxHash = res.txHash;
    if (res.transferStatus) state.lastFaucetTransferStatus = res.transferStatus;
    saveLocalAgentState(config.stateFilePath, state);

    return res;
  }

  // Standard SDK single-shot POST /fund (never retries blindly; devnet/local)
  const res = await requestFaucetFunding(identity.ss58Address, {
    network: config.network,
    endpoint: config.faucetUrl,
  });

  state.address = identity.ss58Address;
  state.network = config.network;
  state.lastFaucetAttemptAt = res.timestamp;
  state.lastFaucetOutcome = res.outcome ?? (res.success ? 'accepted' : 'unknown');
  if (res.txHash) state.lastFaucetTxHash = res.txHash;
  saveLocalAgentState(config.stateFilePath, state);

  return {
    claimed: res.success,
    outcome: state.lastFaucetOutcome,
    txHash: res.txHash,
    reason: res.error ?? res.reason,
  };
}

const DEFINITIVE_FAUCET_SERVER_REFUSALS = new Set([
  'faucet_busy',
  'signing_held',
  'transfer_failed',
  'transfer_preparation_failed',
]);

export interface FaucetClaimOutcome {
  claimed: boolean;
  outcome: string;
  amount?: number;
  txHash?: string;
  reason?: string;
  refusalCode?: string;
  queueBusy?: boolean;
  retryAfterSeconds?: number;
  httpStatus?: number;
  nonce?: string;
  transferStatus?: string;
  attempts?: number;
}

function parseRetryAfterSeconds(header: string | null): number | undefined {
  if (!header) return undefined;
  const parsed = /^\d+$/.test(header)
    ? Number(header)
    : Math.ceil((Date.parse(header) - Date.now()) / 1000);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
}

/**
 * Sends one direct signed POST to `/v1/testnet/agent-claims` without redundant
 * `/chain`, `/health`, or `/limits` GETs, strictly matching `@flop-labs/sdk@0.17.1`
 * signature format, `async: true` HTTP 202 receipt polling on `/status`,
 * response validation, and definitive-vs-unknown error rules.
 */
export async function postSignedTestnetAgentClaim(
  identity: DerivedSubstrateIdentity,
  faucetUrl: string,
  options: {
    claimPath?: string;
    nonce?: string;
    async?: boolean;
    timeoutMs?: number;
    /** Total wall-clock budget (ms) to poll `GET /status` after `HTTP 202` receipt acceptance. */
    statusPollTimeoutMs?: number;
    sleepMs?: (ms: number) => Promise<void>;
  } = {}
): Promise<FaucetClaimOutcome> {
  const base = faucetUrl.replace(/\/+$/, '');
  const claimPath = options.claimPath || '/v1/testnet/agent-claims';
  const claimUrl = `${base}${claimPath}`;
  const nonce = options.nonce ?? String(Date.now());
  if (!/^(0|[1-9][0-9]{0,18})$/.test(nonce)) {
    return {
      claimed: false,
      outcome: 'refused',
      nonce,
      reason: 'nonce must be a canonical decimal of 1-19 digits',
    };
  }

  const message = d10AgentClaimMessage(identity.ss58Address, nonce);
  const sigBytes = identity.pair.sign(new TextEncoder().encode(message));
  const signature = `0x${Buffer.from(sigBytes).toString('hex')}`;
  const statusPollTimeoutMs =
    options.statusPollTimeoutMs ??
    options.timeoutMs ??
    DEFAULT_FAUCET_ASYNC_STATUS_TIMEOUT_MS;
  const perRequestTimeoutMs = Math.max(
    1_000,
    Math.min(
      options.timeoutMs ?? DEFAULT_FAUCET_SINGLE_REQUEST_TIMEOUT_MS,
      statusPollTimeoutMs
    )
  );
  const sleep =
    options.sleepMs ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

  let observedStatus: number | undefined;
  let observedRetryAfter: number | undefined;
  let receipt: string | undefined;
  try {
    const payload = {
      address: identity.ss58Address,
      nonce,
      signature,
      ...(options.async === true ? { async: true } : {}),
    };
    let res: Response | null = await fetch(claimUrl, {
      method: 'POST',
      redirect: 'error',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'User-Agent': 'TechnocoreAgentBot/1.0',
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(perRequestTimeoutMs),
      cache: 'no-store',
    });

    observedStatus = res.status;
    let statusDeadline = Date.now() + statusPollTimeoutMs;
    let statusPollStartedAt = 0;
    let lastStatusLogAt = 0;
    let statusPollCount = 0;
    let prefetchedErrorText: string | undefined;

    const pollStatusOnce = async (): Promise<Response | null> => {
      const remainingMs = statusDeadline - Date.now();
      if (remainingMs <= 0) return null;
      const reqTimeoutMs = Math.max(1_000, Math.min(perRequestTimeoutMs, remainingMs));
      try {
        // Never follow a server-supplied URL with the receipt, or submit a second transfer.
        return await fetch(`${claimUrl}/status`, {
          redirect: 'error',
          cache: 'no-store',
          headers: {
            Authorization: `Bearer ${receipt}`,
            Accept: 'application/json',
            'User-Agent': 'TechnocoreAgentBot/1.0',
          },
          signal: AbortSignal.timeout(reqTimeoutMs),
        });
      } catch {
        return null;
      }
    };

    for (;;) {
      if (res === null) {
        // Transient network / socket timeout on GET /status while holding a valid 202 receipt.
        const retrySec = 10;
        observedRetryAfter = retrySec;
        if (Date.now() + retrySec * 1000 < statusDeadline) {
          await sleep(retrySec * 1000);
          statusPollCount += 1;
          res = await pollStatusOnce();
          if (res !== null) observedStatus = res.status;
          continue;
        }
        throw new Error('Grant still pending');
      }

      if (res.status === 202) {
        const pending = (await res.json()) as Record<string, unknown>;
        if (
          options.async !== true ||
          pending.status !== 'pending' ||
          pending.success !== false ||
          typeof pending.receipt !== 'string' ||
          !/^0x[0-9a-f]{32}$/.test(pending.receipt) ||
          (receipt && pending.receipt !== receipt)
        ) {
          throw new Error('Invalid claim receipt');
        }
        const retry = parseRetryAfterSeconds(res.headers.get('retry-after'));
        const delaySec = retry !== undefined && retry > 0 ? Math.min(retry, 60) : 3;
        observedStatus = 202;
        observedRetryAfter = delaySec;
        if (!receipt) {
          receipt = pending.receipt;
          statusPollStartedAt = Date.now();
          lastStatusLogAt = statusPollStartedAt;
          statusDeadline = statusPollStartedAt + statusPollTimeoutMs;
          console.log(
            `[cycle 1/2] Faucet claim accepted into async queue (HTTP 202, nonce=${nonce}); polling /status up to ${Math.round(statusPollTimeoutMs / 1000)}s (retryAfter=${delaySec}s)...`
          );
        } else if (Date.now() - lastStatusLogAt >= 120_000) {
          lastStatusLogAt = Date.now();
          const elapsedSec = Math.round((lastStatusLogAt - statusPollStartedAt) / 1000);
          console.log(
            `[cycle 1/2] Faucet async claim still pending (nonce=${nonce}, elapsed=${elapsedSec}s/${Math.round(statusPollTimeoutMs / 1000)}s, polls=${statusPollCount}, retryAfter=${delaySec}s)...`
          );
        }
        if (Date.now() + delaySec * 1000 >= statusDeadline) {
          throw new Error('Grant still pending');
        }
        await sleep(delaySec * 1000);
        statusPollCount += 1;
        res = await pollStatusOnce();
        if (res !== null) observedStatus = res.status;
        continue;
      }

      if (
        receipt &&
        (res.status === 502 ||
          res.status === 503 ||
          res.status === 504 ||
          res.status === 520 ||
          res.status === 522 ||
          res.status === 524)
      ) {
        prefetchedErrorText = await res.text();
        let parsedReason: string | undefined;
        let statusQueueBusy = false;
        try {
          const parsed = JSON.parse(prefetchedErrorText) as Record<string, unknown>;
          if (typeof parsed?.reason === 'string') parsedReason = parsed.reason;
          statusQueueBusy = parsed?.queue === 'busy';
        } catch {
          // Non-JSON response (e.g. Cloudflare HTML 502/503/504 on GET /status, #4279)
        }
        // Definitive unpaid transfer failure stops immediately per llms.txt; transient 502/503/504 keep polling.
        if (res.status === 502 && parsedReason === 'transfer_failed') {
          break;
        }
        const retry = parseRetryAfterSeconds(res.headers.get('retry-after'));
        const defaultBackoffSec = statusQueueBusy ? 3 : 10;
        const delaySec =
          retry !== undefined && retry > 0 ? Math.min(retry, 30) : defaultBackoffSec;
        observedStatus = res.status;
        observedRetryAfter = delaySec;
        if (Date.now() + delaySec * 1000 < statusDeadline) {
          if (Date.now() - lastStatusLogAt >= 120_000) {
            lastStatusLogAt = Date.now();
            const elapsedSec = Math.round((lastStatusLogAt - statusPollStartedAt) / 1000);
            console.log(
              `[cycle 1/2] Faucet /status returned transient HTTP ${res.status} (nonce=${nonce}, elapsed=${elapsedSec}s, polls=${statusPollCount}); continuing receipt poll in ${delaySec}s...`
            );
          }
          prefetchedErrorText = undefined;
          await sleep(delaySec * 1000);
          statusPollCount += 1;
          res = await pollStatusOnce();
          if (res !== null) observedStatus = res.status;
          continue;
        }
      }
      break;
    }

    if (receipt && res.ok && res.status !== 200) {
      throw new Error('Unexpected claim status');
    }

    if (!res.ok) {
      const retryAfterSeconds = parseRetryAfterSeconds(res.headers.get('retry-after'));
      observedRetryAfter = retryAfterSeconds;

      const text = prefetchedErrorText ?? (await res.text());
      let messageText = text;
      let refusalCode: string | undefined;
      let queueBusy = false;
      try {
        const parsed = JSON.parse(text) as unknown;
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          const obj = parsed as Record<string, unknown>;
          if (typeof obj.error === 'string') messageText = obj.error;
          if (typeof obj.reason === 'string') refusalCode = obj.reason;
          if (obj.queue === 'busy') queueBusy = true;
        } else if (typeof parsed === 'string') {
          messageText = parsed;
        }
      } catch {
        // Non-JSON response (e.g. Cloudflare HTML)
      }

      const ambiguous = receipt
        ? !(res.status === 502 && refusalCode === 'transfer_failed')
        : (res.status >= 500 || res.status === 408) &&
          !(refusalCode !== undefined && DEFINITIVE_FAUCET_SERVER_REFUSALS.has(refusalCode));

      if (receipt && ambiguous) {
        return {
          claimed: false,
          outcome: 'unknown',
          refusalCode: 'grant_pending',
          reason: 'Claim status unavailable. Reconcile the original nonce.',
          retryAfterSeconds,
          httpStatus: res.status,
          nonce,
        };
      }

      const cleanMessage = sanitizeFaucetError(messageText, res.status);
      const formattedReason =
        cleanMessage && cleanMessage.startsWith(`HTTP ${res.status}`)
          ? cleanMessage
          : `Faucet request failed: HTTP ${res.status}${cleanMessage ? ` - ${cleanMessage}` : ''}`;

      return {
        claimed: false,
        outcome: ambiguous ? 'unknown' : 'refused',
        reason: formattedReason,
        refusalCode,
        ...(queueBusy ? { queueBusy: true } : {}),
        retryAfterSeconds,
        httpStatus: res.status,
        nonce,
      };
    }

    const data = (await res.json()) as Record<string, unknown>;
    const transferStatus =
      data.status === 'included' || data.status === 'finalized' ? data.status : undefined;
    const txHash = typeof data.txHash === 'string' ? data.txHash : undefined;
    const validTxHash = Boolean(txHash && /^0x[0-9a-f]{64}$/i.test(txHash));
    const validAmount =
      typeof data.amount === 'number' && Number.isSafeInteger(data.amount) && data.amount > 0;

    if ((receipt && !transferStatus) || data.success !== true || !validTxHash || !validAmount) {
      return {
        claimed: false,
        outcome: 'unknown',
        txHash: validTxHash ? txHash : undefined,
        reason: 'Faucet returned an incomplete funding response',
        httpStatus: res.status,
        nonce,
      };
    }

    return {
      claimed: true,
      outcome: 'accepted',
      amount: data.amount as number,
      txHash,
      reason: transferStatus ? `Accepted (${transferStatus})` : 'Accepted',
      httpStatus: res.status,
      nonce,
      transferStatus,
    };
  } catch (err: unknown) {
    return {
      claimed: false,
      outcome: 'unknown',
      ...(receipt ? { refusalCode: 'grant_pending' } : {}),
      reason: `Faucet request outcome unknown: ${err instanceof Error ? err.message : String(err)}`,
      httpStatus: observedStatus,
      retryAfterSeconds: observedRetryAfter,
      nonce,
    };
  }
}

export function computeRefillPoolWaitMs(
  refillPool?: {
    remainingFlop?: string;
    nextFreeAt?: string | null;
  },
  options: {
    nowMs?: number;
    minNeededFlop?: number;
    minWaitMs?: number;
    maxWaitMs?: number;
    settlePaddingMs?: number;
  } = {}
): { waitMs: number; remainingFlop: number; nextFreeAt: string } | null {
  if (!refillPool || typeof refillPool.nextFreeAt !== 'string' || !refillPool.nextFreeAt.trim()) {
    return null;
  }
  const remainingFlop = Number(refillPool.remainingFlop);
  const minNeeded = options.minNeededFlop ?? 10;
  if (!Number.isFinite(remainingFlop) || remainingFlop >= minNeeded) {
    return null;
  }
  const nextFreeAtMs = Date.parse(refillPool.nextFreeAt);
  const nowMs = options.nowMs ?? Date.now();
  if (!Number.isFinite(nextFreeAtMs)) {
    return null;
  }
  const delayMs = nextFreeAtMs - nowMs;
  const minWaitMs = options.minWaitMs ?? 2_000;
  const maxWaitMs = options.maxWaitMs ?? DEFAULT_REFILL_POOL_ALIGN_MAX_WAIT_MS;
  if (delayMs < minWaitMs || delayMs > maxWaitMs) {
    return null;
  }
  const paddingMs = options.settlePaddingMs ?? 1_200;
  return {
    waitMs: Math.round(delayMs + paddingMs),
    remainingFlop,
    nextFreeAt: refillPool.nextFreeAt,
  };
}

/**
 * Runs one pre-flight check (`/chain` genesis pin, `/health`, `/limits`, and
 * stateless on-chain 24h cooldown) and then up to `maxAttempts` (default 3, up to 8
 * for unforwarded edge `queue=busy`) direct signed POSTs with ZERO redundant GETs
 * between retries — aligning Attempt #1 to `pools.refill.nextFreeAt` when imminent.
 */
export async function claimTestnetFaucetWithPacing(
  seedHex: string,
  config: FlopTestnetEnvConfig,
  options: {
    maxAttempts?: number;
    baseDelaySec?: number;
    jitterMaxSec?: number;
    timeoutMs?: number;
    statusPollTimeoutMs?: number;
    sleepMs?: (ms: number) => Promise<void>;
    /** Optional pre-fetched account channels to verify >=0.425 FLOP post-grant minerPaid spend without extra GETs. */
    recentChannels?: OnchainChannelSummary[];
  } = {}
): Promise<FaucetClaimOutcome> {
  if (!config.faucetUrl) {
    return { claimed: false, outcome: 'unavailable', reason: 'No FLOP_FAUCET_URL configured', attempts: 0 };
  }

  const identity = await deriveAgentSubstrateIdentity(seedHex, config.substrateUri);
  const state = loadLocalAgentState(config.stateFilePath);

  if (state.lastFaucetAttemptAt && state.network === config.network) {
    if (state.lastFaucetOutcome === 'unknown') {
      return {
        claimed: false,
        outcome: 'unknown_pending_reconcile',
        nonce: state.lastFaucetNonce,
        reason:
          'Prior faucet request outcome was unknown; run with --reconcile to verify balance and repeat the same nonce safely.',
        attempts: 0,
      };
    }
  }

  // Single pre-flight check per cycle (never repeated between spaced POST attempts)
  const chainCheck = await fetchFaucetChainMetadata(config.faucetUrl);
  if (!chainCheck.ok || !chainCheck.data) {
    return {
      claimed: false,
      outcome: 'unavailable',
      reason: `Faucet /chain unreachable: ${chainCheck.error ?? `HTTP ${chainCheck.status}`}`,
      attempts: 0,
    };
  }
  if (
    chainCheck.data.network !== config.network ||
    (config.network === 'testnet' &&
      chainCheck.data.genesisHash?.toLowerCase() !== FLOP_TESTNET_GENESIS_HASH)
  ) {
    return {
      claimed: false,
      outcome: 'genesis_mismatch',
      reason: `Refusing claim: faucet /chain reported network=${chainCheck.data.network}, genesis=${chainCheck.data.genesisHash}`,
      attempts: 0,
    };
  }

  const [healthRes, limitsRes] = await Promise.all([
    fetchFaucetHealth(config.faucetUrl),
    fetchFaucetLimits(config.faucetUrl),
  ]);
  if (!isAgentFaucetReady(healthRes.data, limitsRes.data)) {
    const signerOk = healthRes.data?.dependencies?.signer?.ok;
    const indexerOk = healthRes.data?.dependencies?.indexer?.ok;
    const signingHeld = healthRes.data?.dependencies?.signing?.held === true;
    const signingReason = healthRes.data?.dependencies?.signing?.reason;
    const faucetStatus =
      healthRes.data?.dependencies?.funding?.faucet?.status ??
      limitsRes.data?.faucet?.status ??
      'unknown';
    return {
      claimed: false,
      outcome: 'unavailable',
      reason: `Agent faucet not open (${healthRes.error ?? `HTTP ${healthRes.status}`}, faucet=${faucetStatus}, signer=${String(signerOk)}, indexer=${String(indexerOk)}, signingHeld=${String(signingHeld)}${signingReason ? ` [${signingReason}]` : ''}). Aborted before signing.`,
      attempts: 0,
    };
  }

  const sleep =
    options.sleepMs ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

  const rollingCapFlop = limitsRes.data?.faucet?.agent?.rolling24HourCapFlop;
  let onchainCooldown = await fetchOnchainFaucetCooldown(
    config.explorerUrl,
    identity.ss58Address,
    limitsRes.data?.faucet?.signer,
    {
      rolling24HourCapFlop: rollingCapFlop,
      channels: options.recentChannels,
    }
  );
  if (!onchainCooldown.checked) {
    await sleep(2_500);
    onchainCooldown = await fetchOnchainFaucetCooldown(
      config.explorerUrl,
      identity.ss58Address,
      limitsRes.data?.faucet?.signer,
      {
        maxAttempts: 2,
        rolling24HourCapFlop: rollingCapFlop,
        channels: options.recentChannels,
      }
    );
  }
  if (onchainCooldown.inCooldown) {
    return {
      claimed: false,
      outcome: 'cooldown',
      txHash: onchainCooldown.lastGrantTxHash,
      reason:
        onchainCooldown.reason ??
        `Already funded on-chain within 24h (${onchainCooldown.hoursRemaining ?? 0}h remaining, lastGrant=${onchainCooldown.lastGrantAt ?? 'n/a'}).`,
      attempts: 0,
    };
  }
  if (onchainCooldown.rolling24hGrantedFlop) {
    console.log(
      `[cycle 1/2] Qualifying refill unlocked (no address cooldown): rolling24h=${onchainCooldown.rolling24hGrantedFlop} FLOP, remainingAllowance=${onchainCooldown.remaining24hAllowanceFlop ?? '?'} FLOP, postGrantMinerPaid=${onchainCooldown.postGrantMinerPaidFlop ?? '?'} FLOP.`
    );
  }

  const claimPath = limitsRes.data?.faucet?.agent?.claimPath || '/v1/testnet/agent-claims';
  const requestedAttempts = Math.min(
    Math.max(
      typeof options.maxAttempts === 'number' && Number.isFinite(options.maxAttempts)
        ? Math.floor(options.maxAttempts)
        : 3,
      1
    ),
    DEFAULT_MAX_EDGE_QUEUE_BUSY_ATTEMPTS
  );
  // If FLOPScan cooldown verification failed (e.g. HTTP 503), cap ORIGIN faucet retries to 1
  // so we never spam a potentially active 24h cooldown window, while still allowing up to
  // `requestedAttempts` same-nonce retries when the Cloudflare edge rejects with `queue="busy"`
  // ("This attempt was not forwarded" — never reached the faucet origin).
  const maxAttempts = requestedAttempts;
  const maxOriginQueueAttempts = onchainCooldown.checked ? Math.min(requestedAttempts, 3) : 1;
  if (!onchainCooldown.checked) {
    console.log(
      `[cycle 1/2] Warning: FLOPScan cooldown check unavailable (${onchainCooldown.error ?? 'unknown'}); capping origin faucet POST retries to 1 (unforwarded edge queue=busy still allowed up to ${maxAttempts} same-nonce retries).`
    );
  }
  const minDelaySec =
    typeof options.baseDelaySec === 'number' && Number.isFinite(options.baseDelaySec) && options.baseDelaySec >= 0
      ? options.baseDelaySec
      : 68;
  const jitterMaxSec =
    typeof options.jitterMaxSec === 'number' && Number.isFinite(options.jitterMaxSec) && options.jitterMaxSec >= 0
      ? options.jitterMaxSec
      : 8;

  const asyncClaims = chainCheck.data.asyncClaims === true;
  if (onchainCooldown.checked && onchainCooldown.postGrantMinerPaidFlop) {
    const align = computeRefillPoolWaitMs(limitsRes.data?.faucet?.agent?.pools?.refill);
    if (align) {
      console.log(
        `[cycle 1/2] Global 50M refill pool low (remaining=${align.remainingFlop} FLOP, nextFreeAt=${align.nextFreeAt}); aligning attempt 1/${maxAttempts} by ${(align.waitMs / 1000).toFixed(1)}s (zero extra GETs)...`
      );
      await sleep(align.waitMs);
    }
  }
  let lastNonceNum = 0;
  let reuseLastNonce = false;
  let originBusyCount = 0;
  let lastResult: FaucetClaimOutcome = {
    claimed: false,
    outcome: 'unavailable',
    reason: 'No faucet attempts executed',
    attempts: 0,
  };

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const nonceNum = reuseLastNonce && lastNonceNum > 0 ? lastNonceNum : Math.max(Date.now(), lastNonceNum + 1);
    lastNonceNum = nonceNum;
    reuseLastNonce = false;
    const res = await postSignedTestnetAgentClaim(identity, config.faucetUrl, {
      claimPath,
      nonce: String(nonceNum),
      async: asyncClaims,
      timeoutMs: options.timeoutMs,
      statusPollTimeoutMs:
        options.statusPollTimeoutMs ??
        options.timeoutMs ??
        DEFAULT_FAUCET_ASYNC_STATUS_TIMEOUT_MS,
      sleepMs: sleep,
    });
    lastResult = { ...res, attempts: attempt };

    state.address = identity.ss58Address;
    state.network = config.network;
    state.lastFaucetAttemptAt = new Date().toISOString();
    state.lastFaucetOutcome = res.outcome;
    state.lastFaucetNonce = res.nonce;
    if (res.txHash) state.lastFaucetTxHash = res.txHash;
    if (res.transferStatus) state.lastFaucetTransferStatus = res.transferStatus;
    saveLocalAgentState(config.stateFilePath, state);

    console.log(`[cycle 1/2] Faucet (attempt ${attempt}/${maxAttempts}):`, JSON.stringify(res));

    if (res.claimed) {
      break;
    }

    const isQueueFull =
      res.outcome === 'refused' &&
      res.httpStatus !== 429 &&
      (res.refusalCode === 'faucet_busy' ||
        res.queueBusy === true ||
        (typeof res.reason === 'string' &&
          (res.reason.toLowerCase().includes('claim queue is full') ||
            res.reason.toLowerCase().includes('claim capacity full'))));

    if (!isQueueFull || attempt >= maxAttempts) {
      break;
    }

    // Per official flop.network/llms.txt guidance:
    // - When `queue === "busy"` (edge/proxy refusal before reaching origin), repeat the EXACT same signed nonce
    //   after the edge's `Retry-After` + short jitter (up to 5 clean shots inside one 5m cycle).
    // - Otherwise (origin queue refusal), advance nonce with the proven 68-76s spacing (capped at 3 tries).
    let waitSec: number;
    if (res.queueBusy === true) {
      reuseLastNonce = true;
      const edgeMin =
        typeof options.baseDelaySec === 'number' && Number.isFinite(options.baseDelaySec) && options.baseDelaySec >= 0
          ? options.baseDelaySec
          : DEFAULT_EDGE_QUEUE_BUSY_MIN_DELAY_SEC;
      const edgeJitterMax =
        typeof options.jitterMaxSec === 'number' && Number.isFinite(options.jitterMaxSec) && options.jitterMaxSec >= 0
          ? options.jitterMaxSec
          : DEFAULT_EDGE_QUEUE_BUSY_JITTER_MAX_SEC;
      const edgeBase = Math.min(Math.max(res.retryAfterSeconds ?? edgeMin, edgeMin), 60);
      const jitterSec = edgeJitterMax > 0 ? Math.floor(Math.random() * (edgeJitterMax + 1)) : 0;
      waitSec = edgeBase + jitterSec;
    } else {
      originBusyCount += 1;
      if (originBusyCount >= maxOriginQueueAttempts) {
        break;
      }
      const baseDelaySec = Math.min(Math.max(res.retryAfterSeconds ?? minDelaySec, minDelaySec), 95);
      const jitterSec = jitterMaxSec > 0 ? Math.floor(Math.random() * (jitterMaxSec + 1)) : 0;
      waitSec = baseDelaySec + jitterSec;
    }
    console.log(
      `[cycle 1/2] Faucet queue full (${res.queueBusy ? 'edge queue=busy, reusing same nonce' : 'faucet_busy, advancing nonce'}); waiting ${waitSec}s (zero extra GETs) before attempt ${attempt + 1}/${maxAttempts}...`
    );
    await sleep(waitSec * 1000);
  }

  return lastResult;
}

export function sanitizeFaucetError(raw?: string, httpStatus?: number): string | undefined {
  if (!raw) return undefined;
  const lower = raw.toLowerCase();
  if (lower.includes('<!doctype html') || lower.includes('<html')) {
    if (lower.includes('1015') || lower.includes('rate limited')) {
      return `HTTP ${httpStatus ?? 429} - Cloudflare rate limited (Error 1015)`;
    }
    if (httpStatus === 524 || lower.includes('error code 524') || lower.includes('524: a timeout')) {
      return `HTTP ${httpStatus ?? 524} - Cloudflare origin timeout (Error 524)`;
    }
    if (httpStatus === 502 || lower.includes('502 bad gateway')) {
      return `HTTP ${httpStatus ?? 502} - Cloudflare bad gateway (HTTP 502)`;
    }
    if (httpStatus === 504 || lower.includes('504 gateway')) {
      return `HTTP ${httpStatus ?? 504} - Cloudflare gateway timeout (HTTP 504)`;
    }
    return `HTTP ${httpStatus ?? 0} - Non-JSON HTML error response`;
  }
  return raw.length > 300 ? `${raw.slice(0, 300)}...` : raw;
}

function formatErrorCauseChain(err: unknown, depth = 0): string[] {
  if (!err || depth > 4) return [];
  const out: string[] = [];
  if (err instanceof AggregateError) {
    for (const sub of err.errors) {
      out.push(...formatErrorCauseChain(sub, depth + 1));
    }
  }
  if (err instanceof Error) {
    if (depth > 0) {
      out.push(err.message);
    }
    if ('cause' in err && err.cause) {
      out.push(...formatErrorCauseChain(err.cause, depth + 1));
    }
  } else if (depth > 0) {
    out.push(String(err));
  }
  return out;
}

const LOW_PRIORITY_POOL_ERROR_PATTERN =
  /\b1014\b|priority\s+is\s+too\s+low|temporarily\s+banned/i;

const ANCIENT_BIRTH_BLOCK_ERROR_PATTERN = /ancient\s+birth\s+block/i;

/**
 * Detects Substrate RPC transaction pool rejection `1014: Priority is too low` (or `1012` banned
 * duplicate) when a lower-tip or zero-tip transaction at the same nonce is still sitting in the
 * node mempool and requires a higher-tip replacement extrinsic (flop-labs/network#4361).
 */
export function isLowPriorityPoolError(err: unknown): boolean {
  const parts: string[] = [];
  if (err instanceof Error) {
    parts.push(err.message);
  } else if (err !== undefined && err !== null) {
    parts.push(String(err));
  }
  parts.push(...formatErrorCauseChain(err));
  return LOW_PRIORITY_POOL_ERROR_PATTERN.test(parts.join(' | '));
}

/**
 * Detects Substrate `CheckMortality` rejection `1010: Invalid Transaction: Transaction has an ancient birth block`,
 * which occurs on load-balanced RPC pools when Polkadot.js anchors an extrinsic at a replica's newest `best`
 * block that a slightly lagging peer replica does not yet hold in `System::BlockHash`.
 */
export function isAncientBirthBlockError(err: unknown): boolean {
  const parts: string[] = [];
  if (err instanceof Error) {
    parts.push(err.message);
  } else if (err !== undefined && err !== null) {
    parts.push(String(err));
  }
  parts.push(...formatErrorCauseChain(err));
  return ANCIENT_BIRTH_BLOCK_ERROR_PATTERN.test(parts.join(' | '));
}

type FinalizedExtrinsicResult = {
  dispatchError?: { toString(): string };
  isError?: boolean;
  txHash?: { toHex(): string };
  status: {
    isFinalized?: boolean;
    isDropped?: boolean;
    isInvalid?: boolean;
    isUsurped?: boolean;
    type?: string;
  };
};

type SignAndSendExtraOptions = {
  tip?: string | bigint;
  blockHash?: string | Uint8Array;
  era?: SignerOptions['era'];
};

type SubmittableFinalizedExtrinsic = {
  hash: { toHex(): string };
  paymentInfo?(sender: string): Promise<{
    weight?: { refTime?: { toString(): string } };
    partialFee?: { toString(): string };
  }>;
  signAndSend(
    pair: KeyringPair,
    cb: (res: FinalizedExtrinsicResult) => void
  ): Promise<() => void>;
  signAndSend(
    pair: KeyringPair,
    options: SignAndSendExtraOptions,
    cb: (res: FinalizedExtrinsicResult) => void
  ): Promise<() => void>;
};

export interface ResolvedMortalEraOptions {
  blockHash: string | Uint8Array;
  era: SignerOptions['era'];
  birthBlock: number;
}

async function resolveSafeMortalEraOptions(
  api: FlopApi,
  lagBlocks = DEFAULT_RECOVERY_ERA_LAG_BLOCKS,
  period = DEFAULT_RECOVERY_ERA_PERIOD
): Promise<ResolvedMortalEraOptions | undefined> {
  try {
    const finHead = await api.rpc.chain.getFinalizedHead();
    const finHeader = await api.rpc.chain.getHeader(finHead);
    const finNum = Number(finHeader.number.toString());
    if (!Number.isSafeInteger(finNum) || finNum <= 0) {
      return undefined;
    }
    const birthBlock = Math.max(0, finNum - Math.max(0, lagBlocks));
    const birthHash =
      birthBlock === finNum ? finHead : await api.rpc.chain.getBlockHash(birthBlock);
    const era = api.registry.createType('ExtrinsicEra', {
      current: birthBlock,
      period,
    }) as unknown as SignerOptions['era'];
    return { blockHash: birthHash.toHex(), era, birthBlock };
  } catch {
    return undefined;
  }
}

export async function submitFinalizedExtrinsic(
  tx: SubmittableFinalizedExtrinsic,
  pair: KeyringPair,
  label: string,
  timeoutMs = 120_000,
  options: {
    api?: FlopApi;
    tipRaw?: bigint;
    bumpTipRaw?: bigint;
    maxTipRaw?: bigint;
    escrowRaw?: bigint;
    maxEscrowShareBps?: bigint;
    eraLagBlocks?: number;
    retryEraLagBlocks?: number;
    eraPeriod?: number;
    resolveEra?: (lagBlocks: number, period: number) => Promise<ResolvedMortalEraOptions | undefined>;
  } = {}
): Promise<string> {
  let initialTipRaw = options.tipRaw ?? flopToRaw(DEFAULT_RECOVERY_TX_TIP_FLOP);
  let bumpTipRaw = options.bumpTipRaw ?? flopToRaw(DEFAULT_RECOVERY_TX_BUMP_TIP_FLOP);
  const maxTipCapRaw = options.maxTipRaw ?? flopToRaw(DEFAULT_RECOVERY_TX_MAX_TIP_FLOP);
  if (options.tipRaw === undefined && options.api) {
    try {
      const multRaw = await readLiveFeeMultiplierRaw(options.api);
      if (multRaw < DEFAULT_PRIORITY_TIP_MIN_FEE_MULTIPLIER_RAW) {
        initialTipRaw = 0n;
      } else {
        const specVersion = options.api.runtimeVersion?.specVersion?.toNumber?.() ?? 0;
        let txRefTime = 0n;
        let partialFeeRaw = 0n;
        let blockMaxRefTime = 0n;
        let affordableTipCeilingRaw: bigint | undefined;
        try {
          if (typeof tx.paymentInfo === 'function' && pair?.address) {
            const pinfo = await tx.paymentInfo(pair.address);
            txRefTime = BigInt(pinfo?.weight?.refTime?.toString() ?? '0');
            partialFeeRaw = BigInt(pinfo?.partialFee?.toString() ?? '0');
          }
          blockMaxRefTime = BigInt(
            (
              options.api.consts.system?.blockWeights as unknown as {
                maxBlock?: { refTime?: { toString(): string } };
              }
            )?.maxBlock?.refTime?.toString() ?? '0'
          );
          if (pair?.address && partialFeeRaw > 0n) {
            const acctSnap = await readAccountBalanceSnapshot(
              options.api as unknown as QueryApi,
              pair.address
            ).catch(() => null);
            const edRaw = readExistentialDepositRaw(options.api as unknown as QueryApi);
            if (acctSnap) {
              const bufferedFee =
                (partialFeeRaw * (10_000n + DEFAULT_RECOVERY_FEE_HEADROOM_BPS) + 9_999n) / 10_000n;
              const minKeep = bufferedFee + edRaw + flopToRaw(0.05);
              affordableTipCeilingRaw =
                acctSnap.freeRaw > minKeep ? acctSnap.freeRaw - minKeep : 0n;
            }
          }
        } catch {
          // Fall back to calibrated DEFAULT_RECOVERY_TX_TIP_FLOP
        }
        if (specVersion >= SCALED_TIP_PRIORITY_MIN_SPEC_VERSION) {
          const isFinalize = label.toLowerCase().includes('finalize');
          const sampleMethods = isFinalize
            ? ['computeChannel.finalize']
            : ['computeChannel.timeout', 'computeChannel.expireForceOpen'];
          const recentSample = await sampleRecentBlockCallTipsRaw(options.api, sampleMethods);
          let scaledMaxCap =
            options.maxTipRaw ??
            flopToRaw(
              isFinalize ? DEFAULT_FINALIZE_TX_MAX_TIP_FLOP : DEFAULT_SCALED_RECOVERY_TX_MAX_TIP_FLOP
            );
          if (affordableTipCeilingRaw !== undefined && affordableTipCeilingRaw < scaledMaxCap) {
            scaledMaxCap = affordableTipCeilingRaw;
          }
          const computed = computeScaledPriorityTipRaw({
            feeMultiplierRaw: multRaw,
            specVersion,
            recentSample,
            estimatedFeeRaw: partialFeeRaw,
            txRefTime,
            blockMaxRefTime,
            escrowRaw: options.escrowRaw,
            maxEscrowShareBps: options.maxEscrowShareBps ?? 2_500n,
            percentileBps: 4_000, // Match 1014062 p40 inclusion band so timeout/refund clears in 1-3 blocks
            marginBps: 11_000n,
            legacyMaxCapRaw: maxTipCapRaw,
            legacyFallbackTipRaw: flopToRaw(DEFAULT_RECOVERY_TX_TIP_FLOP),
            scaledMaxCapRaw: scaledMaxCap,
            scaledFallbackTipRaw: flopToRaw(
              isFinalize ? DEFAULT_FINALIZE_TX_MAX_TIP_FLOP : DEFAULT_SCALED_RECOVERY_TX_FALLBACK_TIP_FLOP
            ),
          });
          initialTipRaw = computed.tipRaw;
          if (affordableTipCeilingRaw !== undefined && initialTipRaw > affordableTipCeilingRaw) {
            initialTipRaw = affordableTipCeilingRaw;
          }
          if (options.bumpTipRaw === undefined) {
            let scaledBumpCap = flopToRaw(
              isFinalize
                ? DEFAULT_FINALIZE_TX_MAX_TIP_FLOP
                : DEFAULT_SCALED_RECOVERY_TX_BUMP_TIP_FLOP
            );
            if (affordableTipCeilingRaw !== undefined && affordableTipCeilingRaw < scaledBumpCap) {
              scaledBumpCap = affordableTipCeilingRaw;
            }
            bumpTipRaw =
              initialTipRaw > 0n
                ? (initialTipRaw * 135n) / 100n > scaledBumpCap
                  ? scaledBumpCap
                  : (initialTipRaw * 135n) / 100n
                : scaledBumpCap;
          }
        } else {
          initialTipRaw = computeU64MaxSaturationTipRaw({
            txRefTime,
            blockMaxRefTime,
            maxCapRaw: maxTipCapRaw,
            fallbackTipRaw: flopToRaw(DEFAULT_RECOVERY_TX_TIP_FLOP),
          });
        }
      }
    } catch {
      // Retain calibrated DEFAULT_RECOVERY_TX_TIP_FLOP fallback
    }
  }
  const initialLagBlocks = options.eraLagBlocks ?? DEFAULT_RECOVERY_ERA_LAG_BLOCKS;
  const retryLagBlocks = options.retryEraLagBlocks ?? DEFAULT_RECOVERY_ERA_RETRY_LAG_BLOCKS;
  const eraPeriod = options.eraPeriod ?? DEFAULT_RECOVERY_ERA_PERIOD;
  const eraResolver =
    options.resolveEra ??
    (options.api
      ? (lag: number, period: number) => resolveSafeMortalEraOptions(options.api!, lag, period)
      : undefined);

  const sendOnce = (
    activeTipRaw: bigint,
    eraOpts: ResolvedMortalEraOptions | undefined
  ): Promise<string> =>
    new Promise<string>((resolve, reject) => {
      let unsub: (() => void) | undefined;
      let settled = false;
      const finish = (err: Error | null, hash?: string) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try {
          unsub?.();
        } catch {
          // Ignore unsubscribe cleanup error
        }
        if (err) reject(err);
        else resolve(hash ?? tx.hash.toHex());
      };
      const timer = setTimeout(
        () => finish(new Error(`${label} timed out after ${timeoutMs}ms waiting for finality`)),
        timeoutMs
      );

      const statusCb = (res: FinalizedExtrinsicResult) => {
        if (res.dispatchError) {
          finish(new Error(`${label} dispatchError: ${res.dispatchError.toString()}`));
          return;
        }
        if (
          res.isError ||
          res.status.isDropped ||
          res.status.isInvalid ||
          res.status.isUsurped
        ) {
          finish(new Error(`${label} transaction failed (${res.status.type ?? 'error'})`));
          return;
        }
        if (res.status.isFinalized) {
          finish(null, res.txHash?.toHex?.() ?? tx.hash.toHex());
        }
      };

      const signOpts: SignAndSendExtraOptions = {};
      if (activeTipRaw > 0n) {
        signOpts.tip = activeTipRaw.toString();
      }
      if (eraOpts) {
        signOpts.blockHash = eraOpts.blockHash;
        signOpts.era = eraOpts.era;
      }

      if (activeTipRaw > 0n || eraOpts) {
        console.log(
          `[recovery] Submitting ${label} with mempool priority tip=${formatFlop(activeTipRaw)} FLOP${eraOpts ? ` (era birth=#${eraOpts.birthBlock}, period=${eraPeriod})` : ''}...`
        );
      }

      const sendPromise =
        Object.keys(signOpts).length > 0
          ? tx.signAndSend(pair, signOpts, statusCb)
          : tx.signAndSend(pair, statusCb);

      sendPromise
        .then((u) => {
          if (settled) {
            try {
              u();
            } catch {
              // Already settled
            }
          } else {
            unsub = u;
          }
        })
        .catch((err: unknown) => {
          finish(err instanceof Error ? err : new Error(String(err)));
        });
    });

  let activeTipRaw = initialTipRaw;
  let activeLagBlocks = initialLagBlocks;

  for (let attempt = 1; attempt <= 3; attempt++) {
    const eraOpts = eraResolver ? await eraResolver(activeLagBlocks, eraPeriod) : undefined;
    try {
      return await sendOnce(activeTipRaw, eraOpts);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (attempt < 3 && isLowPriorityPoolError(err) && bumpTipRaw > activeTipRaw) {
        console.log(
          `[recovery] ${label} hit mempool priority rejection (${msg.slice(0, 140)}) at tip=${formatFlop(activeTipRaw)} FLOP; replacing stuck mempool tx with bumped tip=${formatFlop(bumpTipRaw)} FLOP...`
        );
        activeTipRaw = bumpTipRaw;
        continue;
      }
      if (attempt < 3 && isAncientBirthBlockError(err) && eraResolver && retryLagBlocks > activeLagBlocks) {
        console.log(
          `[recovery] ${label} hit ancient birth block across load-balanced RPC (${msg.slice(0, 140)}); re-anchoring mortal era ${retryLagBlocks} blocks behind finalized...`
        );
        activeLagBlocks = retryLagBlocks;
        continue;
      }
      throw err;
    }
  }
  throw new Error(`${label} failed after recovery submission retries`);
}

function extractBigIntField(obj: unknown, keys: string[]): bigint | null {
  if (typeof obj === 'number' && Number.isFinite(obj)) return BigInt(Math.floor(obj));
  if (typeof obj === 'string' && /^\d+$/.test(obj)) return BigInt(obj);
  if (!obj || typeof obj !== 'object') return null;
  const rec = obj as Record<string, unknown>;
  for (const key of keys) {
    const val = rec[key];
    if (typeof val === 'number' && Number.isFinite(val)) return BigInt(Math.floor(val));
    if (typeof val === 'string' && /^\d+$/.test(val)) return BigInt(val);
    if (val && typeof val === 'object') {
      const nested = extractBigIntField(val, keys);
      if (nested !== null) return nested;
    }
  }
  for (const val of Object.values(rec)) {
    if (val && typeof val === 'object') {
      const nested = extractBigIntField(val, keys);
      if (nested !== null) return nested;
    }
  }
  return null;
}

/**
 * Recovers an eligible non-closed ComputeChannel on finalized state:
 * - `Open` past `openedAt + maxDuration` -> `computeChannel.timeout(channelId)`
 * - `PendingAck` past `ackDeadline` -> `computeChannel.expireForceOpen(channelId)`
 * - `Settling` past `challengeEnd` -> `computeChannel.finalize(channelId)`
 */
export async function refundExpiredChannel(
  seedHex: string,
  config: FlopTestnetEnvConfig,
  channelIdHex: string,
  options: {
    minBlockNumber?: bigint;
    minFinalizedBlock?: bigint;
  } = {}
): Promise<{ refunded: boolean; action: string; details: Record<string, unknown> }> {
  const normalized = channelIdHex.trim();
  if (!/^0x[0-9a-fA-F]{64}$/.test(normalized)) {
    return {
      refunded: false,
      action: 'invalid',
      details: { reason: `Invalid 32-byte hex channelId: ${channelIdHex}` },
    };
  }

  const identity = await deriveAgentSubstrateIdentity(seedHex, config.substrateUri);
  const { api } = await connectFreshFlopApi(config.rpcUrl, {
    expectedGenesisHash: config.network === 'testnet' ? D10_FAUCET_GENESIS_HASH : undefined,
    timeoutMs: 25_000,
    maxAttempts: DEFAULT_FRESH_RPC_MAX_ATTEMPTS,
    minBlockNumber: options.minBlockNumber,
    minFinalizedBlock: options.minFinalizedBlock,
  });

  try {
    const finHead = await api.rpc.chain.getFinalizedHead();
    const [at, header] = await Promise.all([
      api.at(finHead),
      api.rpc.chain.getHeader(finHead),
    ]);
    const finalizedBlock = BigInt(header.number.toString());
    const raw = await at.query.computeChannel.channels(normalized);
    const channelOpt = raw as unknown as {
      isSome?: boolean;
      unwrap: () => {
        state: { type: string; toJSON?: () => unknown };
        openedAt: { toString(): string };
        escrow: { toString(): string };
        sla: { maxDuration: { toString(): string } };
      };
    };

    if (!channelOpt.isSome) {
      return {
        refunded: false,
        action: 'missing',
        details: { channelId: normalized, finalizedBlock: finalizedBlock.toString(), reason: 'Channel not found in finalized state.' },
      };
    }

    const c = channelOpt.unwrap();
    const stateType = c.state.type;
    const openedAt = BigInt(c.openedAt.toString());
    const maxDuration = BigInt(c.sla.maxDuration.toString());
    const escrowRaw = BigInt(c.escrow.toString());
    const timeoutBlock = openedAt + maxDuration;
    const stateJson = typeof c.state.toJSON === 'function' ? c.state.toJSON() : undefined;

    if (stateType === 'Closed') {
      return {
        refunded: false,
        action: 'already_closed',
        details: { channelId: normalized, state: stateType, finalizedBlock: finalizedBlock.toString() },
      };
    }

    if (stateType === 'Open') {
      if (finalizedBlock <= timeoutBlock) {
        return {
          refunded: false,
          action: 'not_expired_yet',
          details: {
            channelId: normalized,
            state: stateType,
            finalizedBlock: finalizedBlock.toString(),
            timeoutBlock: timeoutBlock.toString(),
            blocksRemaining: (timeoutBlock - finalizedBlock + 1n).toString(),
          },
        };
      }
      const tx = api.tx.computeChannel.timeout(normalized);
      await assertRecoveryTxAffordable(
        api,
        tx,
        identity.ss58Address,
        'computeChannel.timeout',
        escrowRaw,
        DEFAULT_MAX_REFUND_FEE_SHARE_BPS
      );
      const txHash = await submitFinalizedExtrinsic(
        tx,
        identity.pair,
        'computeChannel.timeout',
        120_000,
        { api, escrowRaw }
      );
      return {
        refunded: true,
        action: 'timeout',
        details: {
          channelId: normalized,
          escrowFlop: formatFlop(escrowRaw),
          txHash,
          finalizedBlock: finalizedBlock.toString(),
        },
      };
    }

    if (stateType === 'PendingAck' && typeof api.tx.computeChannel?.expireForceOpen === 'function') {
      const ackDeadline = extractBigIntField(stateJson, ['ackDeadline', 'ack_deadline', 'pendingAck', 'PendingAck']);
      if (ackDeadline !== null && finalizedBlock <= ackDeadline) {
        return {
          refunded: false,
          action: 'not_expired_yet',
          details: {
            channelId: normalized,
            state: stateType,
            finalizedBlock: finalizedBlock.toString(),
            ackDeadline: ackDeadline.toString(),
            blocksRemaining: (ackDeadline - finalizedBlock + 1n).toString(),
          },
        };
      }
      const tx = api.tx.computeChannel.expireForceOpen(normalized);
      await assertRecoveryTxAffordable(
        api,
        tx,
        identity.ss58Address,
        'computeChannel.expireForceOpen',
        escrowRaw,
        DEFAULT_MAX_REFUND_FEE_SHARE_BPS
      );
      const txHash = await submitFinalizedExtrinsic(
        tx,
        identity.pair,
        'computeChannel.expireForceOpen',
        120_000,
        { api, escrowRaw }
      );
      return {
        refunded: true,
        action: 'expireForceOpen',
        details: {
          channelId: normalized,
          escrowFlop: formatFlop(escrowRaw),
          txHash,
          finalizedBlock: finalizedBlock.toString(),
        },
      };
    }

    if (stateType === 'Settling' && typeof api.tx.computeChannel?.finalize === 'function') {
      const challengeEnd = extractBigIntField(stateJson, ['challengeEnd', 'challenge_end', 'settling', 'Settling']);
      if (challengeEnd !== null && finalizedBlock <= challengeEnd) {
        return {
          refunded: false,
          action: 'not_expired_yet',
          details: {
            channelId: normalized,
            state: stateType,
            finalizedBlock: finalizedBlock.toString(),
            challengeEnd: challengeEnd.toString(),
            blocksRemaining: (challengeEnd - finalizedBlock + 1n).toString(),
          },
        };
      }
      const tx = api.tx.computeChannel.finalize(normalized);
      await assertRecoveryTxAffordable(
        api,
        tx,
        identity.ss58Address,
        'computeChannel.finalize',
        escrowRaw,
        DEFAULT_MAX_FINALIZE_FEE_SHARE_BPS,
        flopToRaw(DEFAULT_FINALIZE_TX_MAX_TIP_FLOP)
      );
      const txHash = await submitFinalizedExtrinsic(
        tx,
        identity.pair,
        'computeChannel.finalize',
        120_000,
        {
          api,
          maxTipRaw: flopToRaw(DEFAULT_FINALIZE_TX_MAX_TIP_FLOP),
          bumpTipRaw: flopToRaw(DEFAULT_FINALIZE_TX_MAX_TIP_FLOP),
        }
      );
      return {
        refunded: true,
        action: 'finalize',
        details: {
          channelId: normalized,
          escrowFlop: formatFlop(escrowRaw),
          txHash,
          finalizedBlock: finalizedBlock.toString(),
        },
      };
    }

    return {
      refunded: false,
      action: 'unsupported_state',
      details: {
        channelId: normalized,
        state: stateType,
        finalizedBlock: finalizedBlock.toString(),
      },
    };
  } finally {
    await api.disconnect();
  }
}

// Raised to 5.0 FLOP (~446x multiplier) after 12h telemetry showed runtime 1014047 valleys at 367x-410x (~4.11-4.58 FLOP),
// while still strictly blocking destructive 500x-842x (~5.6-9.4 FLOP) spikes with zero fee burns.
export const DEFAULT_MAX_OPEN_FEE_FLOP = 5.0;
export const DEFAULT_RECOVERY_FEE_HEADROOM_BPS = 1_000n; // +10% next-block multiplier headroom
export const DEFAULT_RECOVERY_TX_TIP_FLOP = 0.085; // fallback recovery tip saturating u64::MAX for timeout (> 0.0686 FLOP, <= 1014058)
export const DEFAULT_RECOVERY_TX_BUMP_TIP_FLOP = 0.11; // legacy bump tip on 1014 (<= 1014058)
export const DEFAULT_RECOVERY_TX_MAX_TIP_FLOP = 0.15; // legacy hard ceiling on dynamic timeout/expire priority tip (<= 1014058)
// Runtime 1014062 (#6378 scaled tip priority) recovery tip envelope for timeout/expire windows:
// Live 1014062 mempool tips clear at p25-p50 ~0.80-1.00 FLOP; capped dynamically by 25% of recovered
// escrow AND live available balance surplus so tight balances recover cleanly on the first block.
export const DEFAULT_SCALED_RECOVERY_TX_FALLBACK_TIP_FLOP = 0.55;
export const DEFAULT_SCALED_RECOVERY_TX_MAX_TIP_FLOP = 1.0;
export const DEFAULT_SCALED_RECOVERY_TX_BUMP_TIP_FLOP = 1.2;
// Compounding refill batch target under the Dec 31 2026 10,000 FLOP rolling-24h cap:
// unlock qualifying 2x refills once 50 FLOP gross spend has settled (instead of waiting for 5,000 FLOP).
export const DEFAULT_REFILL_BATCH_GROSS_TARGET_FLOP = 50;
// Per flop-labs/network#4588: computeChannel.finalize weighs 14.85B refTime (5.33x timeout), needing ~0.37 FLOP tip to saturate u64::MAX.
export const DEFAULT_FINALIZE_TX_MAX_TIP_FLOP = 0.45;
export const DEFAULT_RECOVERY_ERA_LAG_BLOCKS = 16; // anchor mortal era 16 blocks behind finalized so load-balanced RPC replicas never reject ancient birth block
export const DEFAULT_RECOVERY_ERA_RETRY_LAG_BLOCKS = 48; // fallback anchor lag if a replica lags >16 blocks behind finalized
export const DEFAULT_RECOVERY_ERA_PERIOD = 256; // ~6.5 min mortal window (256 - 48 = 208 blocks headroom)
export const DEFAULT_MAX_REFUND_FEE_SHARE_BPS = 5_000n; // max 50% of escrow for pure timeout/expire refunds
export const DEFAULT_MAX_FINALIZE_FEE_SHARE_BPS = 7_500n; // max 75% of escrow for voucher-minting finalize
const ONE_FLOP_MULTIPLIER_RAW = 10n ** 18n;
// Empirical openChannelWithProfiledOffer cost on Testnet runtime 1014047 (~0.01107 FLOP/x + ~1.2% cushion).
const OPEN_FEE_AT_1X_RAW = 11_200_000_000_000_000n;
const ESCROW_STEP_RAW = 10n ** BigInt(FLOP_DECIMALS - 1); // 0.1 FLOP increments

export type PreflightFeeAbortCode =
  | 'ENDPOINT_UNHEALTHY'
  | 'MINER_CAPACITY_FULL'
  | 'MINER_UNDER_BONDED'
  | 'FEE_SPIKE'
  | 'INSUFFICIENT_BALANCE'
  | 'OFFER_EXPIRING'
  | 'OFFER_NONCE_USED'
  | 'RECOVERY_UNECONOMICAL'
  | 'STALE_RPC_REPLICA';

export const DEFAULT_MAX_RPC_HEAD_AGE_MS = 90_000;
export const DEFAULT_FRESH_RPC_MAX_ATTEMPTS = 10;

export interface RpcNodeFreshnessInput {
  isSyncing: boolean;
  bestBlock: bigint;
  finalizedBlock: bigint;
  blockTimestampMs?: number | null;
  nowMs?: number;
  minBlockNumber?: bigint;
  minFinalizedBlock?: bigint;
  maxHeadAgeMs?: number;
}

export interface RpcNodeFreshnessResult {
  fresh: boolean;
  ageMs?: number;
  reason?: string;
}

/**
 * Evaluates whether a connected public RPC replica is sufficiently synced and fresh.
 * Rejects replicas reporting `isSyncing=true`, heads lagging behind previously observed
 * finalized/best blocks, or block timestamps older than `maxHeadAgeMs` (default 90s).
 */
export function evaluateRpcNodeFreshness(
  input: RpcNodeFreshnessInput
): RpcNodeFreshnessResult {
  const nowMs = input.nowMs ?? Date.now();
  const maxHeadAgeMs = input.maxHeadAgeMs ?? DEFAULT_MAX_RPC_HEAD_AGE_MS;
  const ageMs =
    typeof input.blockTimestampMs === 'number' &&
    Number.isFinite(input.blockTimestampMs) &&
    input.blockTimestampMs > 0
      ? Math.max(0, nowMs - input.blockTimestampMs)
      : undefined;

  if (input.isSyncing) {
    return {
      fresh: false,
      ageMs,
      reason: `RPC replica is still syncing (isSyncing=true, best=#${input.bestBlock.toString()}, fin=#${input.finalizedBlock.toString()}${ageMs !== undefined ? `, age=${Math.round(ageMs / 1000)}s` : ''})`,
    };
  }
  if (input.minBlockNumber !== undefined && input.bestBlock < input.minBlockNumber) {
    return {
      fresh: false,
      ageMs,
      reason: `RPC replica best #${input.bestBlock.toString()} is behind known block #${input.minBlockNumber.toString()}`,
    };
  }
  if (input.minFinalizedBlock !== undefined && input.finalizedBlock < input.minFinalizedBlock) {
    return {
      fresh: false,
      ageMs,
      reason: `RPC replica finalized #${input.finalizedBlock.toString()} is behind known finalized #${input.minFinalizedBlock.toString()}`,
    };
  }
  if (ageMs !== undefined && ageMs > maxHeadAgeMs) {
    return {
      fresh: false,
      ageMs,
      reason: `RPC replica head #${input.bestBlock.toString()} is stale (age=${Math.round(ageMs / 1000)}s > ${Math.round(maxHeadAgeMs / 1000)}s)`,
    };
  }
  return { fresh: true, ageMs };
}

export function isAmbiguousSettlementError(
  err: unknown,
  diagnostics?: ReturnType<typeof getDirectSessionDiagnostics> | null
): boolean {
  const failureStage = diagnostics?.failure?.stage;
  const failureCode = diagnostics?.failure?.code;
  const recoveryCode = diagnostics?.recovery?.code;
  if (
    failureStage === 'settlement' ||
    failureCode === 'RECONCILIATION_UNKNOWN' ||
    recoveryCode === 'RECONCILIATION_UNKNOWN'
  ) {
    return true;
  }
  const combined = [
    err instanceof Error ? err.message : String(err ?? ''),
    ...formatErrorCauseChain(err),
  ].join(' | ');
  return /RECONCILIATION_UNKNOWN|cooperative settlement outcome unknown|cooperative close and reconciliation failed/i.test(
    combined
  );
}

export interface AmbiguousSettlementReconciliationResult {
  outcome: 'settled' | 'timedout' | 'settling' | 'open' | 'unknown';
  via: 'flopscan_channel' | 'flopscan_voucher_and_rpc' | 'rpc_voucher_delta' | 'rpc_state' | 'none';
  aggregateGn?: string;
  minerPaidRaw?: string;
  statusBlockNumber?: number;
  detail?: string;
}

/**
 * Authoritatively reconciles a channel after `@flop-labs/sdk` throws `RECONCILIATION_UNKNOWN`
 * (e.g. close HTTP timeout + SDK `reading 'isSome'` bug or miner `forceBatch` settlement #3583).
 * Never false-positives: marks `settled` ONLY when FLOPScan's exact `channelId` row reports
 * `status='settled'` OR finalized RPC closure (`closed`/`absent`) is paired with either a post-open
 * matching FLOPScan voucher mint or an exact finalized RPC `assets.account` Agent Voucher balance delta.
 */
export async function reconcileAmbiguousChannelSettlement(input: {
  explorerUrl: string;
  address: string;
  channelIdHex: string;
  escrowRaw: bigint;
  openedMinBlock: bigint;
  verifiedGn?: bigint;
  preOpenVoucherBalanceRaw?: bigint;
  maxPolls?: number;
  pollDelayMs?: number;
  sleepMs?: (ms: number) => Promise<void>;
  fetchChannels?: () => Promise<{ ok: boolean; channels: OnchainChannelSummary[]; error?: string }>;
  fetchVouchers?: () => Promise<{ ok: boolean; status: number; data?: FlopscanAccountVouchers; error?: string }>;
  readRpcChannelState?: () => Promise<'open' | 'settling' | 'pending_ack' | 'closed' | 'absent' | 'error'>;
  readRpcVoucherBalanceRaw?: () => Promise<bigint | null>;
}): Promise<AmbiguousSettlementReconciliationResult> {
  const targetId = input.channelIdHex.trim().toLowerCase();
  const maxPolls = Math.max(1, Math.floor(input.maxPolls ?? 3));
  const pollDelayMs = Math.max(0, Math.floor(input.pollDelayMs ?? 4_000));
  const sleep = input.sleepMs ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const fetchChannels =
    input.fetchChannels ?? (() => fetchOnchainAccountChannels(input.explorerUrl, input.address));
  const fetchVouchers =
    input.fetchVouchers ?? (() => fetchFlopscanAccountVouchers(input.explorerUrl, input.address));
  const fallbackGn =
    input.verifiedGn !== undefined && input.verifiedGn > 0n ? input.verifiedGn.toString() : undefined;

  let sawOpen = false;
  let lastOpenVia: 'flopscan_channel' | 'rpc_state' = 'flopscan_channel';

  for (let poll = 1; poll <= maxPolls; poll++) {
    const chRes = await fetchChannels();
    if (chRes.ok) {
      const match = chRes.channels.find(
        (c) => typeof c.channelId === 'string' && c.channelId.trim().toLowerCase() === targetId
      );
      if (match) {
        const st = (match.status || '').toLowerCase();
        if (st === 'settled') {
          return {
            outcome: 'settled',
            via: 'flopscan_channel',
            aggregateGn:
              typeof match.aggregateGn === 'string' && match.aggregateGn.length > 0
                ? match.aggregateGn
                : fallbackGn,
            minerPaidRaw: typeof match.minerPaid === 'string' ? match.minerPaid : undefined,
            statusBlockNumber: match.statusBlockNumber,
          };
        }
        if (st === 'timedout' || st === 'timed_out' || st === 'expired') {
          return {
            outcome: 'timedout',
            via: 'flopscan_channel',
            statusBlockNumber: match.statusBlockNumber,
          };
        }
        if (st === 'settling') {
          return {
            outcome: 'settling',
            via: 'flopscan_channel',
            statusBlockNumber: match.statusBlockNumber,
          };
        }
        if (st === 'open' || st === 'pending_ack' || st === 'pendingack') {
          sawOpen = true;
          lastOpenVia = 'flopscan_channel';
        }
      }
    }

    if (input.readRpcChannelState) {
      const rpcState = await input.readRpcChannelState();
      if (rpcState === 'settling') {
        return { outcome: 'settling', via: 'rpc_state' };
      }
      if (rpcState === 'open' || rpcState === 'pending_ack') {
        sawOpen = true;
        lastOpenVia = 'rpc_state';
      } else if (rpcState === 'closed' || rpcState === 'absent') {
        const vRes = await fetchVouchers();
        if (vRes.ok && vRes.data && Array.isArray(vRes.data.recent)) {
          const minBlk = Number(input.openedMinBlock);
          const matchingMint = vRes.data.recent.find((ev) => {
            if (typeof ev.source !== 'string' || ev.source.toLowerCase() !== 'agent') return false;
            if (typeof ev.blockNumber !== 'number' || ev.blockNumber < minBlk) return false;
            try {
              const units = BigInt(ev.units || '0');
              if (units <= 0n) return false;
              // Pre-1014057 escrow-based mint
              if (units === input.escrowRaw) return true;
              // Runtime 1014057 G_n-based mint: `aggregateGn * 20_000_000_000 + turns * 1` (#3888)
              if (input.verifiedGn !== undefined && input.verifiedGn > 0n) {
                const expectedBase = input.verifiedGn * FLOP_TESTNET_VOUCHER_PRICE_PER_GN_RAW;
                if (units >= expectedBase && units <= expectedBase + 1024n) {
                  return true;
                }
              }
              return false;
            } catch {
              return false;
            }
          });
          if (matchingMint) {
            return {
              outcome: 'settled',
              via: 'flopscan_voucher_and_rpc',
              aggregateGn: fallbackGn,
              statusBlockNumber: matchingMint.blockNumber,
              detail: `Finalized RPC channel ${rpcState} + matching post-open agent voucher mint at block #${matchingMint.blockNumber}`,
            };
          }
        }
        // FLOPScan-independent RPC fallback: when FLOPScan returns 503 during a slow 12-14 turn close,
        // verify settlement directly from finalized on-chain `assets.account` Agent Voucher delta.
        if (input.preOpenVoucherBalanceRaw !== undefined && input.readRpcVoucherBalanceRaw) {
          const postVoucherRaw = await input.readRpcVoucherBalanceRaw().catch(() => null);
          if (postVoucherRaw !== null && postVoucherRaw > input.preOpenVoucherBalanceRaw) {
            const deltaRaw = postVoucherRaw - input.preOpenVoucherBalanceRaw;
            const matchesEscrow = deltaRaw === input.escrowRaw;
            const expectedBase =
              input.verifiedGn !== undefined && input.verifiedGn > 0n
                ? input.verifiedGn * FLOP_TESTNET_VOUCHER_PRICE_PER_GN_RAW
                : 0n;
            const matchesGn =
              expectedBase > 0n && deltaRaw >= expectedBase && deltaRaw <= expectedBase + 1024n;
            if (matchesEscrow || matchesGn) {
              return {
                outcome: 'settled',
                via: 'rpc_voucher_delta',
                aggregateGn: fallbackGn,
                detail: `Finalized RPC channel ${rpcState} + exact on-chain Agent Voucher delta (+${deltaRaw.toString()} raw)`,
              };
            }
          }
        }
      }
    }

    if (poll < maxPolls && pollDelayMs > 0) {
      await sleep(pollDelayMs);
    }
  }

  if (sawOpen) {
    return {
      outcome: 'open',
      via: lastOpenVia,
      detail: 'Channel remained open across post-settlement reconciliation polls.',
    };
  }
  return {
    outcome: 'unknown',
    via: 'none',
    detail: 'Unable to confirm terminal channel state via FLOPScan or finalized RPC.',
  };
}

export function isSdkFeeMultiplierExceededError(err: unknown): boolean {
  return (
    err instanceof Error &&
    ((err as { code?: unknown }).code === 'FEE_MULTIPLIER_EXCEEDED' ||
      err.name === 'FeeMultiplierExceededError')
  );
}

export class PreflightFeeAbortError extends Error {
  readonly code: PreflightFeeAbortCode;
  readonly abortedBeforeSubmit = true;

  constructor(code: PreflightFeeAbortCode, message: string) {
    super(message);
    this.name = 'PreflightFeeAbortError';
    this.code = code;
  }
}

export interface SafeAutoEscrowInput {
  freeRaw: bigint;
  frozenFreeRaw?: bigint;
  existentialDepositRaw: bigint;
  nextFeeMultiplierRaw: bigint;
  maxCapRaw: bigint;
  minEscrowRaw?: bigint;
  maxOpenFeeRaw?: bigint;
  baseReserveRaw?: bigint;
  /** Optional pre-sampled priority tip (raw plancks) added to safety reserve on runtime 1014062+ scaled tip auctions. */
  estimatedTipRaw?: bigint;
  /** Also reserve worst-case timeout-recovery gas (`computeRecoveryGasReserveRaw`) so an aborted channel never strands the wallet below recovery fee. */
  reserveRecoveryGas?: boolean;
}

export type SafeAutoEscrowResult =
  | {
      ok: true;
      escrowRaw: bigint;
      escrowFlop: number;
      estimatedFeeRaw: bigint;
      safetyReserveRaw: bigint;
    }
  | {
      ok: false;
      code: PreflightFeeAbortCode;
      reason: string;
      estimatedFeeRaw: bigint;
      safetyReserveRaw: bigint;
    };

export interface OpeningRequiredInput {
  maxFlopRaw: bigint;
  feeRaw: bigint;
  existentialDepositRaw: bigint;
  reservedRaw: bigint;
  frozenRaw: bigint;
  consumers: bigint;
  providers?: bigint;
  sufficients?: bigint;
  headroomBps?: bigint;
  /** Preserve existential deposit after escrow transfer so the wallet is never reaped. */
  preserveAccount?: boolean;
}

interface AccountBalanceSnapshot {
  freeRaw: bigint;
  reservedRaw: bigint;
  frozenRaw: bigint;
  frozenFreeRaw: bigint;
  consumers: bigint;
  providers: bigint;
  sufficients: bigint;
  nonce: unknown;
}

// Conservative recovery (`timeout` / `finalize`) cost scaling on runtime 1014047 (~0.01502 FLOP/x + ~6.5% cushion).
const RECOVERY_FEE_AT_1X_RAW = 16_000_000_000_000_000n;

/**
 * Floors a FLOP float downward to the nearest 0.1 FLOP raw step without ever rounding up past `flop`.
 */
export function floorFlopToStepRaw(flop: number): bigint {
  if (!Number.isFinite(flop) || flop <= 0) {
    return 0n;
  }
  const steps = Math.floor(flop * 10 + 1e-9);
  return steps > 0 ? BigInt(steps) * ESCROW_STEP_RAW : 0n;
}

/**
 * Estimates the `openChannelWithProfiledOffer` transaction fee in raw atoms
 * from Substrate `transactionPayment.nextFeeMultiplier` (`FixedU128`, 1x = 10^18).
 */
export function estimateOpenFeeFromMultiplierRaw(nextFeeMultiplierRaw: bigint): bigint {
  if (nextFeeMultiplierRaw <= 0n) {
    return 0n;
  }
  return (nextFeeMultiplierRaw * OPEN_FEE_AT_1X_RAW) / ONE_FLOP_MULTIPLIER_RAW;
}

export interface RecoveryProfitabilityInput {
  escrowRaw: bigint;
  feeRaw: bigint;
  headroomBps?: bigint;
  /** Maximum allowable buffered fee as basis points of `escrowRaw` (default 5000 = 50%, clamped to [1, 9999]). */
  maxFeeShareBps?: bigint;
}

export interface RecoveryProfitabilityResult {
  economical: boolean;
  bufferedFeeRaw: bigint;
  maxAllowedFeeRaw: bigint;
  estimatedNetRecoveryRaw: bigint;
  reason?: string;
}

/**
 * Ensures a channel recovery extrinsic (`timeout`, `expireForceOpen`, `finalize`) is strictly
 * net-positive after fee headroom and stays within its configured share of the channel's escrow.
 * Prevents burning e.g. 14 FLOP gas to recover a 6.3 FLOP channel during fee-multiplier spikes.
 */
export function evaluateRecoveryProfitability(
  input: RecoveryProfitabilityInput
): RecoveryProfitabilityResult {
  const headroomBps =
    input.headroomBps !== undefined && input.headroomBps >= 0n
      ? input.headroomBps
      : DEFAULT_RECOVERY_FEE_HEADROOM_BPS;
  const rawShareBps = input.maxFeeShareBps ?? DEFAULT_MAX_REFUND_FEE_SHARE_BPS;
  const clampedShareBps =
    rawShareBps < 1n ? 1n : rawShareBps > 9_999n ? 9_999n : rawShareBps;
  const safeFeeRaw = input.feeRaw > 0n ? input.feeRaw : 0n;
  const bufferedFeeRaw = safeFeeRaw + (safeFeeRaw * headroomBps) / 10_000n;
  const maxAllowedFeeRaw =
    input.escrowRaw > 0n ? (input.escrowRaw * clampedShareBps) / 10_000n : 0n;
  const estimatedNetRecoveryRaw = input.escrowRaw - bufferedFeeRaw;

  if (input.escrowRaw <= 0n) {
    return {
      economical: false,
      bufferedFeeRaw,
      maxAllowedFeeRaw,
      estimatedNetRecoveryRaw,
      reason: 'Channel escrow is zero; skipping paid recovery extrinsic.',
    };
  }

  if (bufferedFeeRaw >= input.escrowRaw) {
    return {
      economical: false,
      bufferedFeeRaw,
      maxAllowedFeeRaw,
      estimatedNetRecoveryRaw,
      reason: `Buffered recovery fee (${formatFlop(bufferedFeeRaw)} FLOP) is >= channel escrow (${formatFlop(input.escrowRaw)} FLOP); net-negative recovery aborted.`,
    };
  }

  if (bufferedFeeRaw > maxAllowedFeeRaw) {
    const sharePct = (Number(clampedShareBps) / 100).toFixed(0);
    return {
      economical: false,
      bufferedFeeRaw,
      maxAllowedFeeRaw,
      estimatedNetRecoveryRaw,
      reason: `Buffered recovery fee (${formatFlop(bufferedFeeRaw)} FLOP) exceeds ${sharePct}% cap (${formatFlop(maxAllowedFeeRaw)} FLOP) of channel escrow (${formatFlop(input.escrowRaw)} FLOP); waiting for lower fees.`,
    };
  }

  return {
    economical: true,
    bufferedFeeRaw,
    maxAllowedFeeRaw,
    estimatedNetRecoveryRaw,
  };
}

/**
 * Estimates channel recovery (`timeout` / `expireForceOpen` / `finalize`) fee in raw atoms
 * from `nextFeeMultiplier` as a safe fallback if runtime fee quoting is unavailable.
 */
export function estimateRecoveryFeeFromMultiplierRaw(nextFeeMultiplierRaw: bigint): bigint {
  if (nextFeeMultiplierRaw <= 0n) {
    return 0n;
  }
  return (nextFeeMultiplierRaw * RECOVERY_FEE_AT_1X_RAW) / ONE_FLOP_MULTIPLIER_RAW;
}

/**
 * Computes the conservative free-balance reserve required to submit a worst-case
 * `computeChannel.timeout` / `expireForceOpen` recovery extrinsic at `nextFeeMultiplierRaw`
 * (estimated recovery fee + bumped priority tip + `+10%` recovery headroom), matching
 * `assertRecoveryTxAffordable` so opening a channel never strands the wallet below recovery gas.
 */
export function computeRecoveryGasReserveRaw(nextFeeMultiplierRaw: bigint): bigint {
  if (nextFeeMultiplierRaw <= 0n) {
    return 0n;
  }
  const estRecoveryFeeRaw = estimateRecoveryFeeFromMultiplierRaw(nextFeeMultiplierRaw);
  const tipReserveRaw = flopToRaw(DEFAULT_RECOVERY_TX_BUMP_TIP_FLOP);
  const totalWithTipRaw = estRecoveryFeeRaw + tipReserveRaw;
  return totalWithTipRaw + (totalWithTipRaw * DEFAULT_RECOVERY_FEE_HEADROOM_BPS) / 10_000n;
}

/**
 * Mirrors `pallet_balances` + `@flop-labs/sdk` `direct-session-grant.js` opening balance floors
 * (`fee + max(feeFloor, maxFlop + escrowFloor)`) with next-block fee headroom so extrinsics never
 * dispatch and burn fees on `Token.FundsUnavailable`.
 */
export function computeOpeningRequiredRaw(input: OpeningRequiredInput): bigint {
  const headroomBps = input.headroomBps ?? 2_000n;
  const bufferedFeeRaw = input.feeRaw + (input.feeRaw * headroomBps) / 10_000n;
  const frozenFreeRaw = input.frozenRaw > input.reservedRaw ? input.frozenRaw - input.reservedRaw : 0n;
  const canDropProvider = input.consumers === 0n || (input.providers ?? 0n) > 1n;
  const ed = input.existentialDepositRaw;
  const edOrFrozen = frozenFreeRaw > ed ? frozenFreeRaw : ed;
  // FungibleAdapter withdraws nonzero fee with Preserve; escrow transfers with Expendable
  // unless consumers > 0 (with providers <= 1) or caller explicitly preserves ED.
  const feeFloor = bufferedFeeRaw === 0n ? 0n : edOrFrozen;
  const escrowFloor = !canDropProvider || input.preserveAccount === true ? edOrFrozen : frozenFreeRaw;
  const postFeeFloor =
    feeFloor > input.maxFlopRaw + escrowFloor ? feeFloor : input.maxFlopRaw + escrowFloor;
  return bufferedFeeRaw + postFeeFloor;
}

/**
 * Computes conservative reserve above `estimatedFeeRaw` (+30% multiplier tick cushion + ED/frozen + settle cushion).
 */
export function computeDynamicFeeReserveRaw(input: {
  estimatedFeeRaw: bigint;
  frozenFreeRaw?: bigint;
  existentialDepositRaw: bigint;
  baseReserveRaw?: bigint;
}): bigint {
  const frozenFreeRaw = input.frozenFreeRaw ?? 0n;
  const floorKeepRaw =
    frozenFreeRaw > input.existentialDepositRaw ? frozenFreeRaw : input.existentialDepositRaw;
  const dynamicReserveRaw =
    (input.estimatedFeeRaw * 130n) / 100n + floorKeepRaw + flopToRaw(0.15);
  const minReserveRaw = input.baseReserveRaw ?? flopToRaw(0.35);
  return dynamicReserveRaw > minReserveRaw ? dynamicReserveRaw : minReserveRaw;
}

/**
 * Computes the largest safe escrow (in 0.1 FLOP increments) that leaves enough headroom
 * for dynamic multiplier fees and existential deposit, or aborts cleanly on fee spikes.
 */
export function computeSafeAutoEscrowRaw(input: SafeAutoEscrowInput): SafeAutoEscrowResult {
  const estimatedFeeRaw = estimateOpenFeeFromMultiplierRaw(input.nextFeeMultiplierRaw);
  const maxOpenFeeRaw = input.maxOpenFeeRaw ?? flopToRaw(DEFAULT_MAX_OPEN_FEE_FLOP);
  const baseSafetyReserveRaw = computeDynamicFeeReserveRaw({
    estimatedFeeRaw,
    frozenFreeRaw: input.frozenFreeRaw,
    existentialDepositRaw: input.existentialDepositRaw,
    baseReserveRaw: input.baseReserveRaw,
  });
  const tipReserveRaw =
    input.estimatedTipRaw !== undefined && input.estimatedTipRaw > 0n
      ? input.estimatedTipRaw
      : 0n;
  const recoveryGasReserveRaw =
    input.reserveRecoveryGas === true
      ? computeRecoveryGasReserveRaw(input.nextFeeMultiplierRaw)
      : 0n;
  const safetyReserveRaw = baseSafetyReserveRaw + tipReserveRaw + recoveryGasReserveRaw;

  if (estimatedFeeRaw > maxOpenFeeRaw) {
    return {
      ok: false,
      code: 'FEE_SPIKE',
      reason: `Estimated open fee (~${formatFlop(estimatedFeeRaw)} FLOP) exceeds max open fee guard (${formatFlop(maxOpenFeeRaw)} FLOP); skipping without burning fees.`,
      estimatedFeeRaw,
      safetyReserveRaw,
    };
  }

  const spendableRaw = input.freeRaw > safetyReserveRaw ? input.freeRaw - safetyReserveRaw : 0n;
  const cappedRaw = spendableRaw < input.maxCapRaw ? spendableRaw : input.maxCapRaw;
  const steps = cappedRaw / ESCROW_STEP_RAW;
  const escrowRaw = steps * ESCROW_STEP_RAW;
  const minEscrowRaw = input.minEscrowRaw ?? flopToRaw(1);

  if (escrowRaw < minEscrowRaw || escrowRaw <= 0n) {
    return {
      ok: false,
      code: 'INSUFFICIENT_BALANCE',
      reason: `Insufficient spendable balance (${formatFlop(input.freeRaw)} FLOP free; reserving ${formatFlop(safetyReserveRaw)} FLOP for ~${formatFlop(estimatedFeeRaw)} FLOP open fee + safety buffer)`,
      estimatedFeeRaw,
      safetyReserveRaw,
    };
  }

  return {
    ok: true,
    escrowRaw,
    escrowFlop: Number(steps) / 10,
    estimatedFeeRaw,
    safetyReserveRaw,
  };
}

/**
 * Tight-sizes an auto-escrow channel to match the chosen offer's `minEscrowRaw` while preserving
 * a minimum tariff floor (`1.0 FLOP`) and keeping gas overhead <= ~10% (`10x estimatedFeeRaw`).
 * Under the Dec 9 `min(escrow, delivered G_n * price)` voucher rule, avoiding 30+ FLOP single-turn
 * overpayment yields 10x-100x more delivered G_n per FLOP spent.
 */
export function computeOfferTightEscrowRaw(input: {
  offerMinEscrowRaw: bigint;
  maxSpendableRaw: bigint;
  estimatedFeeRaw: bigint;
  minFloorRaw?: bigint;
  minFeeMultiple?: bigint;
  /** Optional total free wallet balance used to adaptively scale escrow (~free / 12) for 24h 2x faucet rollover pacing. */
  walletFreeRaw?: bigint;
  adaptiveClearDivisor?: bigint;
}): { ok: true; escrowRaw: bigint; escrowFlop: number } | { ok: false; reason: string } {
  if (input.maxSpendableRaw <= 0n || input.offerMinEscrowRaw > input.maxSpendableRaw) {
    return {
      ok: false,
      reason: `Offer minEscrow (${formatFlop(input.offerMinEscrowRaw)} FLOP) exceeds spendable session budget (${formatFlop(input.maxSpendableRaw)} FLOP).`,
    };
  }
  const minFloorRaw = input.minFloorRaw ?? flopToRaw(DEFAULT_MIN_TIGHT_ESCROW_FLOP);
  const feeMultiple = input.minFeeMultiple ?? DEFAULT_MIN_ESCROW_TO_FEE_MULTIPLE;
  const feeFloorRaw =
    input.estimatedFeeRaw > 0n && feeMultiple > 0n ? input.estimatedFeeRaw * feeMultiple : 0n;
  const clearDivisor =
    input.adaptiveClearDivisor !== undefined && input.adaptiveClearDivisor > 0n
      ? input.adaptiveClearDivisor
      : DEFAULT_ADAPTIVE_CLEAR_DIVISOR;
  const adaptiveBalanceFloorRaw =
    input.walletFreeRaw !== undefined && input.walletFreeRaw > 0n
      ? input.walletFreeRaw / clearDivisor
      : 0n;

  let targetRaw = input.offerMinEscrowRaw;
  if (minFloorRaw > targetRaw) targetRaw = minFloorRaw;
  if (feeFloorRaw > targetRaw) targetRaw = feeFloorRaw;
  if (adaptiveBalanceFloorRaw > targetRaw) targetRaw = adaptiveBalanceFloorRaw;
  if (targetRaw > input.maxSpendableRaw) {
    targetRaw = input.maxSpendableRaw;
  }

  // Round upward to clean 0.1 FLOP increment when it fits inside maxSpendableRaw,
  // while never dropping below offerMinEscrowRaw.
  const roundedUpSteps = (targetRaw + ESCROW_STEP_RAW - 1n) / ESCROW_STEP_RAW;
  const roundedUpRaw = roundedUpSteps * ESCROW_STEP_RAW;
  const escrowRaw =
    roundedUpRaw <= input.maxSpendableRaw && roundedUpRaw >= input.offerMinEscrowRaw
      ? roundedUpRaw
      : targetRaw;

  const escrowFlop = Number(escrowRaw / (10n ** BigInt(FLOP_DECIMALS - 4))) / 10_000;
  return {
    ok: true,
    escrowRaw,
    escrowFlop,
  };
}

/**
 * Ensures an auto-sized session escrow leaves miners strictly net-profitable after runtime 1014049
 * settlement gas (~4.14x agent open fee; break-even ~4.87x at 85% miner payout, guarded at >=6x).
 * Prevents small leftover balances from opening unviable channels during 90x-100x fee waves (#3701).
 */
export function isMinerProfitableEscrow(
  escrowRaw: bigint,
  estimatedOpenFeeRaw: bigint,
  minMultiple: bigint = MIN_VIABLE_MINER_ESCROW_TO_FEE_MULTIPLE
): boolean {
  if (escrowRaw <= 0n) return false;
  if (estimatedOpenFeeRaw <= 0n || minMultiple <= 0n) return true;
  return escrowRaw >= estimatedOpenFeeRaw * minMultiple;
}

/**
 * Computes the free-balance threshold above which the bot should keep spending its current grant
 * before requesting the next qualifying 2x faucet refill. Fee-aware so high-fee leftovers that
 * fall below the 6x miner-profitability guard never deadlock against the faucet skip check.
 */
export function computeFaucetSkipBalanceFloorRaw(
  nextFeeMultiplierRaw: bigint,
  estimatedOpenTipRaw: bigint = 0n
): bigint {
  const baseFloorRaw = flopToRaw(2.0);
  const estFeeRaw = estimateOpenFeeFromMultiplierRaw(nextFeeMultiplierRaw);
  if (estFeeRaw <= 0n) return baseFloorRaw;
  const safeTipRaw = estimatedOpenTipRaw > 0n ? estimatedOpenTipRaw : 0n;
  const reserveRaw =
    computeDynamicFeeReserveRaw({
      estimatedFeeRaw: estFeeRaw,
      existentialDepositRaw: flopToRaw(0.01),
    }) +
    safeTipRaw +
    computeRecoveryGasReserveRaw(nextFeeMultiplierRaw);
  const minViableEscrowRaw = estFeeRaw * MIN_VIABLE_MINER_ESCROW_TO_FEE_MULTIPLE;
  const steppedMinViableEscrowRaw =
    ((minViableEscrowRaw + ESCROW_STEP_RAW - 1n) / ESCROW_STEP_RAW) * ESCROW_STEP_RAW;
  const feeAwareFloorRaw = steppedMinViableEscrowRaw + reserveRaw;
  return feeAwareFloorRaw > baseFloorRaw ? feeAwareFloorRaw : baseFloorRaw;
}

/**
 * Determines whether a channel recovery result should block new inference sessions and faucet refills.
 * Passive `Settling` channels have already finished inference and submitted evidence — they wait out
 * the 604,800-block (~13 day) on-chain dispute window (`challengeEnd`) and MUST NOT freeze the bot,
 * whereas active `Open` / `PendingAck` channels still block overlap until closed or timed out.
 */
export function isBlockingChannelRecoveryOutcome(
  ref: { refunded?: boolean; action?: string; details?: Record<string, unknown> },
  channelStatus?: string
): boolean {
  if (ref.refunded === true) return false;
  if (ref.action === 'already_closed' || ref.action === 'missing') return false;
  const stateLabel = String(ref.details?.state ?? channelStatus ?? '').toLowerCase();
  if (
    stateLabel === 'settling' &&
    (ref.action === 'not_expired_yet' || ref.action === 'skipped_preflight')
  ) {
    return false;
  }
  return true;
}

/**
 * Deadlock breaker: unlocks Phase 2 faucet refills when the only reason a blocking expired
 * channel remains unresolved is that the wallet lacks free balance to pay on-chain recovery gas
 * (`PreflightFeeAbortError('INSUFFICIENT_BALANCE')`). Never unlocks while a healthy non-expired
 * in-flight channel is active.
 */
export function shouldUnlockFaucetForGasStarvedRecovery(input: {
  activeOpenChannelId: string | null;
  recoveryGasBlockedChannelIds: readonly string[];
  nonGasBlockedChannelIds?: readonly string[];
}): boolean {
  if (!input.activeOpenChannelId) return false;
  if (input.nonGasBlockedChannelIds && input.nonGasBlockedChannelIds.length > 0) {
    return false;
  }
  return input.recoveryGasBlockedChannelIds.includes(input.activeOpenChannelId);
}

/**
 * Decides whether Phase 2 should skip checking the Testnet faucet while spending the current batch.
 * Unlocks faucet checking whenever:
 * 1. Free balance is below the fee-aware spendable floor; OR
 * 2. Settled 24h gross spend already reaches `rollingCapFlop / 2` (50 FLOP -> full 100 FLOP 2x refill); OR
 * 3. Auto-spend is currently paused due to a high-fee wave (`nextFeeMultiplierRaw > maxAutoSpendFeeMultiplierRaw`),
 *    so qualifying no-cooldown Testnet refills can be captured while waiting for fees to drop (remaining 24h
 *    allowance stays claimable later once fees normalize and further spend settles).
 */
export function shouldSkipFaucetForCurrentBatch(input: {
  freeRaw: bigint;
  nextFeeMultiplierRaw: bigint;
  recentSettledGross24hRaw?: bigint;
  rollingCapFlop?: number;
  batchGrossTargetFlop?: number;
  estimatedOpenTipRaw?: bigint;
  maxAutoSpendFeeMultiplierRaw?: bigint;
}): { skip: boolean; skipFloorRaw: bigint; fullRefillGrossTargetRaw: bigint; reason: string } {
  const skipFloorRaw = computeFaucetSkipBalanceFloorRaw(
    input.nextFeeMultiplierRaw,
    input.estimatedOpenTipRaw
  );
  const capFlop =
    typeof input.rollingCapFlop === 'number' &&
    Number.isFinite(input.rollingCapFlop) &&
    input.rollingCapFlop > 0
      ? input.rollingCapFlop
      : DEFAULT_ROLLING_24H_FAUCET_CAP_FLOP;
  const batchTargetFlop =
    typeof input.batchGrossTargetFlop === 'number' &&
    Number.isFinite(input.batchGrossTargetFlop) &&
    input.batchGrossTargetFlop > 0
      ? Math.min(capFlop / 2, input.batchGrossTargetFlop)
      : Math.min(capFlop / 2, DEFAULT_REFILL_BATCH_GROSS_TARGET_FLOP);
  const fullRefillGrossTargetRaw = flopToRaw(batchTargetFlop);
  const maxAutoMultRaw =
    input.maxAutoSpendFeeMultiplierRaw !== undefined && input.maxAutoSpendFeeMultiplierRaw > 0n
      ? input.maxAutoSpendFeeMultiplierRaw
      : DEFAULT_MAX_AUTO_SPEND_FEE_MULTIPLIER_RAW;

  if (input.freeRaw < skipFloorRaw) {
    return {
      skip: false,
      skipFloorRaw,
      fullRefillGrossTargetRaw,
      reason: `free balance (${formatFlop(input.freeRaw)} FLOP) is below spendable floor (${formatFlop(skipFloorRaw)} FLOP)`,
    };
  }
  if (
    input.recentSettledGross24hRaw !== undefined &&
    input.recentSettledGross24hRaw >= fullRefillGrossTargetRaw
  ) {
    return {
      skip: false,
      skipFloorRaw,
      fullRefillGrossTargetRaw,
      reason: `settled 24h gross spend (${formatFlop(input.recentSettledGross24hRaw)} FLOP) already meets 2x full-cap target (${formatFlop(fullRefillGrossTargetRaw)} FLOP for ${capFlop} FLOP cap)`,
    };
  }
  if (maxAutoMultRaw > 0n && input.nextFeeMultiplierRaw > maxAutoMultRaw) {
    const multX = Number(input.nextFeeMultiplierRaw / 10_000_000_000_000_000n) / 100;
    const maxMultX = Number(maxAutoMultRaw / 10_000_000_000_000_000n) / 100;
    return {
      skip: false,
      skipFloorRaw,
      fullRefillGrossTargetRaw,
      reason: `auto-spend paused during high-fee wave (${multX.toFixed(2)}x > ${maxMultX.toFixed(2)}x); checking qualifying no-cooldown refill while waiting for lower fees`,
    };
  }
  return {
    skip: true,
    skipFloorRaw,
    fullRefillGrossTargetRaw,
    reason: `Existing free balance (${formatFlop(input.freeRaw)} FLOP) is ready to spend; completing current batch before next 2x refill.`,
  };
}

/**
 * Adaptive dual-regime spend gate for sustained high-fee waves (> 55x, up to runtime 100x cap):
 * - Below/at 55x: always allow tight-escrow spending down to the normal fee buffer.
 * - Above 55x:
 *   1) Always allow spending until 24h settled gross spend reaches `rollingCapFlop / 2` (50 FLOP),
 *      guaranteeing we never forfeit the rolling-24h +100 FLOP faucet refill.
 *   2) Once >= 50 FLOP gross spend is already locked in, hold a `35 FLOP` low-fee-dip reserve
 *      (spending only excess above `35 FLOP + estSessionCost`), so 100% of every daily +100 FLOP
 *      inflow is still deployed while preserving ~35-45 FLOP of instant ammo for any <= 55x dip
 *      and preventing low-balance timeout-fee stranding (#3991/#4006).
 */
export function evaluateHighFeeSpendGate(input: {
  freeRaw: bigint;
  nextFeeMultiplierRaw: bigint;
  recentSettledGross24hRaw?: bigint;
  rollingCapFlop?: number;
  highFeeThresholdRaw?: bigint;
  highFeeDipReserveFlop?: number;
}): {
  allowSpend: boolean;
  highFeeMode: boolean;
  reserveFloorRaw: bigint;
  fullRefillGrossTargetRaw: bigint;
  reason: string;
} {
  const capFlop =
    typeof input.rollingCapFlop === 'number' &&
    Number.isFinite(input.rollingCapFlop) &&
    input.rollingCapFlop > 0
      ? input.rollingCapFlop
      : DEFAULT_ROLLING_24H_FAUCET_CAP_FLOP;
  const fullRefillGrossTargetRaw = flopToRaw(capFlop / 2);
  const thresholdRaw =
    input.highFeeThresholdRaw !== undefined && input.highFeeThresholdRaw > 0n
      ? input.highFeeThresholdRaw
      : DEFAULT_HIGH_FEE_RESERVE_THRESHOLD_RAW;
  const dipReserveFlop =
    typeof input.highFeeDipReserveFlop === 'number' &&
    Number.isFinite(input.highFeeDipReserveFlop) &&
    input.highFeeDipReserveFlop >= 0
      ? input.highFeeDipReserveFlop
      : DEFAULT_HIGH_FEE_DIP_RESERVE_FLOP;
  const dipReserveRaw = flopToRaw(dipReserveFlop);

  if (input.nextFeeMultiplierRaw <= thresholdRaw) {
    return {
      allowSpend: true,
      highFeeMode: false,
      reserveFloorRaw: 0n,
      fullRefillGrossTargetRaw,
      reason: 'normal fee regime (<= 55x); full tight-escrow throughput enabled',
    };
  }

  const multX = Number(input.nextFeeMultiplierRaw / 10_000_000_000_000_000n) / 100;
  const estOpenFeeRaw = estimateOpenFeeFromMultiplierRaw(input.nextFeeMultiplierRaw);
  const estEscrowRaw = estOpenFeeRaw * DEFAULT_MIN_ESCROW_TO_FEE_MULTIPLE;
  const estSessionCostRaw = estEscrowRaw + estOpenFeeRaw + flopToRaw(0.35);
  const requiredFreeRaw = dipReserveRaw + estSessionCostRaw;

  if (
    input.recentSettledGross24hRaw !== undefined &&
    input.recentSettledGross24hRaw < fullRefillGrossTargetRaw
  ) {
    return {
      allowSpend: true,
      highFeeMode: true,
      reserveFloorRaw: 0n,
      fullRefillGrossTargetRaw,
      reason: `high-fee regime (${multX.toFixed(2)}x) active: spending toward ${formatFlop(fullRefillGrossTargetRaw)} FLOP 24h target (settled=${formatFlop(input.recentSettledGross24hRaw)} FLOP) to secure full +${capFlop} FLOP refill`,
    };
  }

  if (input.freeRaw >= requiredFreeRaw) {
    return {
      allowSpend: true,
      highFeeMode: true,
      reserveFloorRaw: dipReserveRaw,
      fullRefillGrossTargetRaw,
      reason: `high-fee regime (${multX.toFixed(2)}x): free ${formatFlop(input.freeRaw)} FLOP exceeds ${dipReserveFlop} FLOP dip reserve + ~${formatFlop(estSessionCostRaw)} FLOP session cost${input.recentSettledGross24hRaw === undefined ? ' (24h spend temporarily unknown via FLOPScan 503)' : ''}; deploying excess`,
    };
  }

  if (input.recentSettledGross24hRaw === undefined) {
    return {
      allowSpend: false,
      highFeeMode: true,
      reserveFloorRaw: dipReserveRaw,
      fullRefillGrossTargetRaw,
      reason: `High-fee dip reserve fail-safe (${multX.toFixed(2)}x > 55x): 24h settled spend is temporarily unavailable (FLOPScan 503); holding ${formatFlop(input.freeRaw)} FLOP (< ${dipReserveFlop} FLOP dip reserve + ~${formatFlop(estSessionCostRaw)} FLOP buffer) until 24h spend is confirmed.`,
    };
  }

  return {
    allowSpend: false,
    highFeeMode: true,
    reserveFloorRaw: dipReserveRaw,
    fullRefillGrossTargetRaw,
    reason: `High-fee dip reserve active (${multX.toFixed(2)}x > 55x): 24h settled spend (${formatFlop(input.recentSettledGross24hRaw)} FLOP >= ${formatFlop(fullRefillGrossTargetRaw)} FLOP) already secures next +${capFlop} FLOP refill; holding ${formatFlop(input.freeRaw)} FLOP (reserve ${dipReserveFlop} FLOP + session buffer) for lower-fee windows or next grant.`,
  };
}

/**
 * Reads the authoritative Agent Voucher balance directly from finalized on-chain `assets.account`
 * storage so cycle summaries remain accurate even when FLOPScan's Era-T reader returns HTTP 503.
 */
async function readOnchainAgentVoucherBalanceRpc(
  api: FlopApi,
  address: string
): Promise<{
  ok: boolean;
  finalizedBlock?: number;
  agentTotalRaw: string;
  agentTotalFlop: string;
  source?: string;
  error?: string;
}> {
  try {
    const finHash = await withBoundedTimeout(api.rpc.chain.getFinalizedHead(), 10_000, 'rpc.finHead');
    const [finHeader, atFin] = await withBoundedTimeout(
      Promise.all([api.rpc.chain.getHeader(finHash), api.at(finHash)]),
      12_000,
      'rpc.atFin'
    );
    const assetsAccount = (
      atFin.query as unknown as {
        assets?: {
          account?: (
            assetId: string,
            who: string
          ) => Promise<{ isSome?: boolean; unwrap?: () => { balance?: { toString(): string } } }>;
        };
      }
    ).assets?.account;
    if (typeof assetsAccount !== 'function') {
      return { ok: false, agentTotalRaw: '0', agentTotalFlop: '0', error: 'assets.account unavailable' };
    }
    const entry = await withBoundedTimeout(
      assetsAccount(FLOP_TESTNET_AGENT_VOUCHER_ASSET_ID, address),
      10_000,
      'rpc.assets.account'
    );
    const rawStr = entry?.isSome && entry.unwrap ? (entry.unwrap().balance?.toString() ?? '0') : '0';
    return {
      ok: true,
      finalizedBlock: finHeader.number.toNumber(),
      agentTotalRaw: rawStr,
      agentTotalFlop: formatFlop(BigInt(rawStr)),
      source: 'rpc_assets_account',
    };
  } catch (err: unknown) {
    return {
      ok: false,
      agentTotalRaw: '0',
      agentTotalFlop: '0',
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

type FlopApi = Awaited<ReturnType<typeof connectFlopApi>>;
type QueryApi = {
  query: {
    system: { account(addr: string): Promise<unknown> };
    transactionPayment?: { nextFeeMultiplier(): Promise<{ toString(): string }> };
  };
  consts?: { balances?: { existentialDeposit?: { toString(): string } } };
};

async function withBoundedTimeout<T>(
  promise: Promise<T>,
  ms: number,
  label: string
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Builds the ordered list of WebSocket RPC endpoints for Testnet failover:
 * always prioritizes the primary official RPC first, then appends verified genesis-pinned
 * community backups (`PublicNode`, `RubyNodes`) for non-loopback Testnet connections.
 */
export function buildTestnetRpcCandidates(
  primaryRpcUrl: string,
  options: {
    expectedGenesisHash?: string;
    backupRpcUrls?: readonly string[];
  } = {}
): string[] {
  const primary = primaryRpcUrl.trim().replace(/\/+$/, '');
  const out: string[] = [];
  const seen = new Set<string>();
  const pushUnique = (raw: string) => {
    const clean = raw.trim().replace(/\/+$/, '');
    if (!clean) return;
    const key = clean.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(clean);
  };

  pushUnique(primary);

  let isLoopback = false;
  try {
    const u = new URL(primary);
    isLoopback = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname.toLowerCase());
  } catch {
    isLoopback = false;
  }

  const backups =
    options.backupRpcUrls !== undefined
      ? options.backupRpcUrls
      : options.expectedGenesisHash === D10_FAUCET_GENESIS_HASH && !isLoopback
        ? FLOP_TESTNET_BACKUP_RPC_URLS
        : [];
  for (const b of backups) {
    pushUnique(b);
  }
  return out;
}

export async function connectFreshFlopApi(
  rpcUrl: string,
  options: {
    expectedGenesisHash?: string;
    backupRpcUrls?: readonly string[];
    timeoutMs?: number;
    maxAttempts?: number;
    minBlockNumber?: bigint;
    minFinalizedBlock?: bigint;
    maxHeadAgeMs?: number;
  } = {}
): Promise<{
  api: FlopApi;
  bestBlock: bigint;
  finalizedBlock: bigint;
  blockTimestampMs?: number;
  rpcUrl: string;
}> {
  const maxAttempts = Math.max(1, Math.floor(options.maxAttempts ?? DEFAULT_FRESH_RPC_MAX_ATTEMPTS));
  const connectTimeoutMs = options.timeoutMs ?? 25_000;
  const rpcCandidates = buildTestnetRpcCandidates(rpcUrl, {
    expectedGenesisHash: options.expectedGenesisHash,
    backupRpcUrls: options.backupRpcUrls,
  });
  let lastStaleReason: string | undefined;
  let lastError: unknown;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const candidateUrl = rpcCandidates[(attempt - 1) % rpcCandidates.length];
    let api: FlopApi | undefined;
    try {
      api = await connectFlopApi(candidateUrl, undefined, {
        expectedGenesisHash: options.expectedGenesisHash,
        timeoutMs: connectTimeoutMs,
      });
      const [health, bestHash, finHash] = await withBoundedTimeout(
        Promise.all([
          api.rpc.system.health().catch(() => null),
          api.rpc.chain.getBlockHash(),
          api.rpc.chain.getFinalizedHead(),
        ]),
        15_000,
        'rpc.freshness.heads'
      );
      const [bestHeader, finHeader, atBest] = await withBoundedTimeout(
        Promise.all([
          api.rpc.chain.getHeader(bestHash),
          api.rpc.chain.getHeader(finHash),
          api.at(bestHash),
        ]),
        15_000,
        'rpc.freshness.headers'
      );
      const bestBlock = BigInt(bestHeader.number.toString());
      const finalizedBlock = BigInt(finHeader.number.toString());
      const isSyncing = Boolean(
        (health as { isSyncing?: { isTrue?: boolean } } | null)?.isSyncing?.isTrue === true
      );
      let blockTimestampMs: number | undefined;
      try {
        const tsQuery = (
          atBest.query as unknown as {
            timestamp?: { now?: () => Promise<{ toString(): string }> };
          }
        ).timestamp?.now;
        if (typeof tsQuery === 'function') {
          const tsCodec = await withBoundedTimeout(tsQuery(), 10_000, 'timestamp.now');
          const parsedTs = Number(tsCodec.toString());
          if (Number.isFinite(parsedTs) && parsedTs > 0) {
            blockTimestampMs = parsedTs;
          }
        }
      } catch {
        // Optional timestamp query; rely on isSyncing + minBlock checks
      }

      const check = evaluateRpcNodeFreshness({
        isSyncing,
        bestBlock,
        finalizedBlock,
        blockTimestampMs,
        minBlockNumber: options.minBlockNumber,
        minFinalizedBlock: options.minFinalizedBlock,
        maxHeadAgeMs: options.maxHeadAgeMs,
      });

      if (check.fresh) {
        if (candidateUrl !== rpcCandidates[0]) {
          console.log(
            `[rpc-freshness] Connected via verified backup RPC ${candidateUrl} (genesis match, finalized=#${finalizedBlock.toString()}).`
          );
        }
        return { api, bestBlock, finalizedBlock, blockTimestampMs, rpcUrl: candidateUrl };
      }

      lastStaleReason = check.reason ?? 'RPC replica failed freshness check';
      console.log(
        `[rpc-freshness] Rejected stale RPC replica ${candidateUrl} (attempt ${attempt}/${maxAttempts}): ${lastStaleReason}${attempt < maxAttempts ? '; reconnecting...' : '.'}`
      );
      await withBoundedTimeout(api.disconnect(), 5_000, 'api.disconnect').catch(() => {});
      api = undefined;
    } catch (err: unknown) {
      lastError = err;
      if (api) {
        await withBoundedTimeout(api.disconnect(), 5_000, 'api.disconnect').catch(() => {});
      }
      const msg = err instanceof Error ? err.message : String(err);
      console.log(
        `[rpc-freshness] RPC connect/probe attempt ${attempt}/${maxAttempts} on ${candidateUrl} failed (${msg})${attempt < maxAttempts ? '; retrying...' : '.'}`
      );
    }

    if (attempt < maxAttempts) {
      await new Promise((r) => setTimeout(r, 300));
    }
  }

  if (lastStaleReason) {
    throw new PreflightFeeAbortError(
      'STALE_RPC_REPLICA',
      `All ${maxAttempts} RPC connections landed on stale/syncing replicas (last: ${lastStaleReason}); aborted cleanly before submit (0 FLOP burned).`
    );
  }
  throw lastError instanceof Error
    ? lastError
    : new Error(String(lastError ?? 'Failed to connect fresh RPC replica'));
}

async function readRpcChannelStateSafe(
  api: FlopApi,
  channelIdHex: string
): Promise<'open' | 'settling' | 'pending_ack' | 'closed' | 'absent' | 'error'> {
  try {
    const finHead = await withBoundedTimeout(
      api.rpc.chain.getFinalizedHead(),
      12_000,
      'getFinalizedHead'
    );
    const atFin = await withBoundedTimeout(api.at(finHead), 12_000, 'api.at');
    const channelsQuery = (
      atFin.query as unknown as {
        computeChannel?: { channels?: (id: string) => Promise<unknown> };
      }
    ).computeChannel?.channels;
    if (typeof channelsQuery !== 'function') {
      return 'error';
    }
    const raw = (await withBoundedTimeout(
      channelsQuery(channelIdHex),
      12_000,
      'computeChannel.channels'
    )) as
      | {
          isNone?: boolean;
          isSome?: boolean;
          unwrap?: () => { state?: { type?: string }; get?: (k: string) => { type?: string } };
        }
      | undefined;
    if (!raw) return 'error';
    if (raw.isNone) return 'absent';
    if (!raw.isSome || typeof raw.unwrap !== 'function') return 'error';
    const ch = raw.unwrap();
    const stateType = String(ch?.state?.type ?? ch?.get?.('state')?.type ?? '').toLowerCase();
    if (stateType === 'closed') return 'closed';
    if (stateType === 'open') return 'open';
    if (stateType === 'settling') return 'settling';
    if (stateType === 'pendingack' || stateType === 'pending_ack') return 'pending_ack';
    return 'error';
  } catch {
    return 'error';
  }
}

async function fetchMinerCapacityProfiles(
  atFin: unknown,
  miners: string[],
  finalizedBlock: bigint
): Promise<{
  burstCaps: Record<string, bigint>;
  profiles: Record<string, MinerCapacityProfile>;
}> {
  const burstCaps: Record<string, bigint> = {};
  const profiles: Record<string, MinerCapacityProfile> = {};
  if (miners.length === 0) return { burstCaps, profiles };
  try {
    const at = atFin as {
      query?: {
        hwCalibration?: {
          benchmarkBurstCaps?: (miner: string) => Promise<{
            isSome?: boolean;
            unwrap?: () => {
              capGflopsPerSec?: { toString(): string };
              acceptedAt?: { toString(): string };
            };
          }>;
        };
        computeChannel?: {
          minerCapacityReservationRate?: (miner: string) => Promise<{
            toJSON?: () => unknown;
            toString?: () => string;
          }>;
          minerCapacityReservations?: (miner: string) => Promise<{
            toJSON?: () => unknown;
          }>;
        };
        minerStaking?: {
          miners?: (miner: string) => Promise<{
            isSome?: boolean;
            unwrap?: () => {
              selfStake?: { toString(): string };
              isActive?: { isTrue?: boolean } | boolean;
            };
          }>;
          sponsoredStakeByMiner?: (miner: string) => Promise<{
            toString?: () => string;
          }>;
        };
        minerSlashing?: {
          blacklist?: (miner: string) => Promise<{
            isSome?: boolean;
          }>;
        };
      };
      consts?: {
        hwCalibration?: { calibrationLeaseBlocks?: { toString(): string } };
        computeChannel?: { maxCapacityReservationsPerMiner?: { toString(): string } };
        minerStaking?: {
          minMinerSelfStake?: { toString(): string };
          capacityStakePerGflop?: { toString(): string };
          surgeStakeMultiplierPpm?: { toString(): string };
        };
      };
    };
    const burstQueryFn = at.query?.hwCalibration?.benchmarkBurstCaps;
    const rateQueryFn = at.query?.computeChannel?.minerCapacityReservationRate;
    const resQueryFn = at.query?.computeChannel?.minerCapacityReservations;
    const stakingMinersQueryFn = at.query?.minerStaking?.miners;
    const sponsoredStakeQueryFn = at.query?.minerStaking?.sponsoredStakeByMiner;
    const blacklistQueryFn = at.query?.minerSlashing?.blacklist;
    if (typeof burstQueryFn !== 'function' && typeof rateQueryFn !== 'function') {
      return { burstCaps, profiles };
    }
    const leaseRaw = at.consts?.hwCalibration?.calibrationLeaseBlocks?.toString();
    const lease = leaseRaw && /^\d+$/.test(leaseRaw) ? BigInt(leaseRaw) : 0n;
    const maxResRaw = at.consts?.computeChannel?.maxCapacityReservationsPerMiner?.toString();
    const maxReservations =
      maxResRaw && /^\d+$/.test(maxResRaw)
        ? Math.max(1, Number(maxResRaw))
        : DEFAULT_MAX_CAPACITY_RESERVATIONS_PER_MINER;
    const minSelfRawStr = at.consts?.minerStaking?.minMinerSelfStake?.toString();
    const minMinerSelfStakeRaw =
      minSelfRawStr && /^\d+$/.test(minSelfRawStr)
        ? BigInt(minSelfRawStr)
        : DEFAULT_MIN_MINER_SELF_STAKE_RAW;
    const stakePerGflopStr = at.consts?.minerStaking?.capacityStakePerGflop?.toString();
    const capacityStakePerGflopRaw =
      stakePerGflopStr && /^\d+$/.test(stakePerGflopStr)
        ? BigInt(stakePerGflopStr)
        : DEFAULT_CAPACITY_STAKE_PER_GFLOP_RAW;
    const surgePpmStr = at.consts?.minerStaking?.surgeStakeMultiplierPpm?.toString();
    const surgeStakeMultiplierPpm =
      surgePpmStr && /^\d+$/.test(surgePpmStr)
        ? BigInt(surgePpmStr)
        : DEFAULT_SURGE_STAKE_MULTIPLIER_PPM;
    const bondLeaseBlocks = lease > 0n ? lease : DEFAULT_CALIBRATION_LEASE_BLOCKS;
    const unique = Array.from(new Set(miners)).slice(0, 90);
    // Chunk into 8 miners per batch so community backup RPCs (e.g. PublicNode)
    // never drop the WebSocket with `1013:: Internal Error` under parallel storage bursts.
    const minerBatchSize = 8;
    await withBoundedTimeout(
      (async () => {
        for (let offset = 0; offset < unique.length; offset += minerBatchSize) {
          const batch = unique.slice(offset, offset + minerBatchSize);
          await Promise.all(
            batch.map(async (miner) => {
              try {
                const [burstOpt, rateRes, resListRes, minerStakeOpt, sponsoredRes, blacklistOpt] =
                  await Promise.all([
                    typeof burstQueryFn === 'function' ? burstQueryFn(miner).catch(() => null) : Promise.resolve(null),
                    typeof rateQueryFn === 'function' ? rateQueryFn(miner).catch(() => null) : Promise.resolve(null),
                    typeof resQueryFn === 'function' ? resQueryFn(miner).catch(() => null) : Promise.resolve(null),
                    typeof stakingMinersQueryFn === 'function'
                      ? stakingMinersQueryFn(miner).catch(() => null)
                      : Promise.resolve(null),
                    typeof sponsoredStakeQueryFn === 'function'
                      ? sponsoredStakeQueryFn(miner).catch(() => null)
                      : Promise.resolve(null),
                    typeof blacklistQueryFn === 'function'
                      ? blacklistQueryFn(miner).catch(() => null)
                      : Promise.resolve(null),
                  ]);

                let burstCap = 0n;
                if (burstOpt?.isSome && typeof burstOpt.unwrap === 'function') {
                  const entry = burstOpt.unwrap();
                  const capStr = entry?.capGflopsPerSec?.toString();
                  const accStr = entry?.acceptedAt?.toString();
                  if (capStr && /^\d+$/.test(capStr)) {
                    const parsedCap = BigInt(capStr);
                    const expired =
                      lease > 0n &&
                      accStr &&
                      /^\d+$/.test(accStr) &&
                      finalizedBlock >= BigInt(accStr) + lease;
                    if (!expired && parsedCap > 0n) {
                      burstCap = parsedCap;
                      burstCaps[miner] = parsedCap;
                    }
                  }
                }

                let reservationRate = 0n;
                if (rateRes) {
                  const jsonVal = typeof rateRes.toJSON === 'function' ? rateRes.toJSON() : rateRes.toString?.();
                  const rawStr =
                    typeof jsonVal === 'number' || typeof jsonVal === 'string' || typeof jsonVal === 'bigint'
                      ? String(jsonVal).trim()
                      : '';
                  if (/^\d+$/.test(rawStr)) {
                    reservationRate = BigInt(rawStr);
                  }
                }

                const rawRes =
                  resListRes && typeof resListRes.toJSON === 'function' ? resListRes.toJSON() : [];
                const reservations: Array<{
                  rateGnPerSec: bigint | number | string;
                  lapsesAt: bigint | number | string;
                }> = Array.isArray(rawRes)
                  ? rawRes.filter(
                      (item): item is { rateGnPerSec: bigint | number | string; lapsesAt: bigint | number | string } =>
                        Boolean(
                          item &&
                            typeof item === 'object' &&
                            'rateGnPerSec' in item &&
                            'lapsesAt' in item
                        )
                    )
                  : [];

                let bondHealth: MinerBondHealth | undefined;
                if (minerStakeOpt !== null) {
                  const isSome = minerStakeOpt.isSome === true && typeof minerStakeOpt.unwrap === 'function';
                  const mInfo = isSome ? minerStakeOpt.unwrap!() : null;
                  const selfStakeStr = mInfo?.selfStake?.toString();
                  const selfStakeRaw = selfStakeStr && /^\d+$/.test(selfStakeStr) ? BigInt(selfStakeStr) : 0n;
                  const rawActive = mInfo?.isActive;
                  const isActive =
                    isSome &&
                    (rawActive === true ||
                      (typeof rawActive === 'object' && rawActive !== null && rawActive.isTrue === true));
                  const sponsoredStr = sponsoredRes?.toString?.();
                  const sponsoredStakeRaw =
                    sponsoredStr && /^\d+$/.test(sponsoredStr) ? BigInt(sponsoredStr) : 0n;
                  const isBlacklisted = blacklistOpt?.isSome === true;
                  bondHealth = evaluateMinerBondHealth({
                    capGflopsPerSec: burstCap,
                    isActive,
                    isBlacklisted,
                    selfStakeRaw,
                    sponsoredStakeRaw,
                    minMinerSelfStakeRaw,
                    capacityStakePerGflopRaw,
                    calibrationLeaseBlocks: bondLeaseBlocks,
                    surgeStakeMultiplierPpm,
                  });
                }

                if (
                  burstCap > 0n ||
                  reservationRate > 0n ||
                  reservations.length > 0 ||
                  bondHealth?.isUnderCapacityBonded === true
                ) {
                  const baseProfile = evaluateMinerCapacityProfile({
                    burstCap,
                    reservationRate,
                    reservations,
                    currentBlock: finalizedBlock,
                    maxReservations,
                  });
                  profiles[miner] = {
                    ...baseProfile,
                    ...(bondHealth !== undefined
                      ? {
                          isUnderCapacityBonded: bondHealth.isUnderCapacityBonded,
                          bondShortfallRaw: bondHealth.shortfallRaw,
                        }
                      : {}),
                  };
                }
              } catch {
                // Skip individual miner capacity lookup failure
              }
            })
          );
        }
      })(),
      14_000,
      'minerCapacityProfiles'
    );
  } catch {
    // Optional fast-settlement optimization; fall back cleanly to default offer ranking
  }
  return { burstCaps, profiles };
}

async function fetchUsedOfferNonceKeys(
  atHead: unknown,
  offers: IndexerSessionOfferRow[],
  maxChecks: number = DEFAULT_MAX_USED_OFFER_NONCE_CHECKS
): Promise<Set<string>> {
  const used = new Set<string>();
  if (offers.length === 0) return used;
  try {
    const queryFn = (
      atHead as {
        query?: {
          computeChannel?: {
            usedOfferNonces?: (miner: string, nonce: string) => Promise<{ isSome?: boolean }>;
          };
        };
      }
    ).query?.computeChannel?.usedOfferNonces;
    if (typeof queryFn !== 'function') return used;

    const deprioritizedSet = new Set(
      FLOP_TESTNET_DEPRIORITIZED_INDEXER_URLS.map((u) => u.trim().replace(/\/+$/, '').toLowerCase())
    );
    const prioritizedOffers = [
      ...offers.filter((row) => {
        const idx = typeof row?.indexerUrl === 'string' ? row.indexerUrl.trim().replace(/\/+$/, '').toLowerCase() : '';
        return !idx || !deprioritizedSet.has(idx);
      }),
      ...offers.filter((row) => {
        const idx = typeof row?.indexerUrl === 'string' ? row.indexerUrl.trim().replace(/\/+$/, '').toLowerCase() : '';
        return idx.length > 0 && deprioritizedSet.has(idx);
      }),
    ];

    const limit = Math.max(1, Math.floor(maxChecks));
    const pairs: Array<{ miner: string; nonce: string; key: string }> = [];
    const seen = new Set<string>();
    for (const row of prioritizedOffers) {
      const miner = row?.offer?.miner;
      const nonce = row?.offer?.nonce;
      if (typeof miner !== 'string' || !miner || typeof nonce !== 'string' || !/^\d+$/.test(nonce)) {
        continue;
      }
      const key = `${miner}:${nonce}`;
      if (seen.has(key)) continue;
      seen.add(key);
      pairs.push({ miner, nonce, key });
      if (pairs.length >= limit) break;
    }

    const batchSize = 15;
    await withBoundedTimeout(
      (async () => {
        for (let offset = 0; offset < pairs.length; offset += batchSize) {
          const batch = pairs.slice(offset, offset + batchSize);
          await Promise.all(
            batch.map(async (p) => {
              try {
                const res = await queryFn(p.miner, p.nonce);
                if (res?.isSome === true) {
                  used.add(p.key);
                }
              } catch {
                // Skip individual nonce query failure
              }
            })
          );
        }
      })(),
      10_000,
      'computeChannel.usedOfferNonces'
    );
  } catch {
    // Optional pre-filter; fall back to normal pre-open failover
  }
  return used;
}

async function readAccountBalanceSnapshot(
  source: QueryApi,
  address: string
): Promise<AccountBalanceSnapshot> {
  const codec = (await source.query.system.account(address)) as {
    nonce?: unknown;
    consumers?: { toString(): string };
    providers?: { toString(): string };
    sufficients?: { toString(): string };
    data?: {
      free?: { toString(): string };
      reserved?: { toString(): string };
      frozen?: { toString(): string };
    };
  };
  const freeRaw = BigInt(codec?.data?.free?.toString() ?? '0');
  const reservedRaw = BigInt(codec?.data?.reserved?.toString() ?? '0');
  const frozenRaw = BigInt(codec?.data?.frozen?.toString() ?? '0');
  const frozenFreeRaw = frozenRaw > reservedRaw ? frozenRaw - reservedRaw : 0n;
  return {
    freeRaw,
    reservedRaw,
    frozenRaw,
    frozenFreeRaw,
    consumers: BigInt(codec?.consumers?.toString() ?? '0'),
    providers: BigInt(codec?.providers?.toString() ?? '0'),
    sufficients: BigInt(codec?.sufficients?.toString() ?? '0'),
    nonce: codec?.nonce,
  };
}

async function readFeeMultiplierSingleRaw(source: QueryApi): Promise<bigint> {
  try {
    const codec = await source.query.transactionPayment?.nextFeeMultiplier();
    const raw = BigInt(codec?.toString() ?? '0');
    return raw > 0n ? raw : ONE_FLOP_MULTIPLIER_RAW;
  } catch {
    return ONE_FLOP_MULTIPLIER_RAW;
  }
}

async function readLiveFeeMultiplierRaw(api: FlopApi): Promise<bigint> {
  let maxMult = await readFeeMultiplierSingleRaw(api as unknown as QueryApi);
  try {
    const finHead = await api.rpc.chain.getFinalizedHead();
    const atFin = (await api.at(finHead)) as unknown as QueryApi;
    const finMult = await readFeeMultiplierSingleRaw(atFin);
    if (finMult > maxMult) {
      maxMult = finMult;
    }
  } catch {
    // Keep best-block multiplier if finalized header query fails
  }
  return maxMult;
}

function readExistentialDepositRaw(source: QueryApi): bigint {
  try {
    const ed = BigInt(source.consts?.balances?.existentialDeposit?.toString() ?? '0');
    return ed > 0n ? ed : flopToRaw(0.01);
  } catch {
    return flopToRaw(0.01);
  }
}

async function quoteExtrinsicFeeRaw(
  api: FlopApi,
  atFin: unknown,
  finHash: unknown,
  finBlockNumber: unknown,
  address: string,
  nonce: unknown,
  tx: {
    toU8a(): Uint8Array;
    paymentInfo(sender: string): Promise<{ partialFee?: { toString(): string } }>;
  }
): Promise<bigint> {
  let bestFeeRaw = 0n;
  try {
    const bestInfo = await tx.paymentInfo(address);
    bestFeeRaw = BigInt(bestInfo?.partialFee?.toString() ?? '0');
  } catch {
    // Fall through to finalized runtime API quote
  }

  let finFeeRaw = 0n;
  try {
    const finApi = atFin as {
      runtimeVersion: unknown;
      registry?: {
        signedExtensions?: unknown;
        createType?(type: string, value: unknown): unknown;
      };
      tx(bytes: Uint8Array): {
        signFake(
          signer: string,
          opts: {
            blockHash: unknown;
            genesisHash: unknown;
            nonce: unknown;
            era?: unknown;
            runtimeVersion: unknown;
            signedExtensions?: unknown;
          }
        ): { toU8a(): Uint8Array };
      };
      call?: {
        transactionPaymentApi?: {
          queryInfo(encoded: Uint8Array, len: number): Promise<{ partialFee?: { toString(): string } }>;
        };
      };
    };
    const era =
      finBlockNumber !== undefined && typeof finApi.registry?.createType === 'function'
        ? finApi.registry.createType('ExtrinsicEra', { current: finBlockNumber, period: 64 })
        : undefined;
    const fakeSigned = finApi.tx(tx.toU8a()).signFake(address, {
      blockHash: finHash,
      genesisHash: api.genesisHash,
      nonce,
      ...(era !== undefined ? { era } : {}),
      runtimeVersion: finApi.runtimeVersion,
      ...(finApi.registry?.signedExtensions !== undefined
        ? { signedExtensions: finApi.registry.signedExtensions }
        : {}),
    });
    const encoded = fakeSigned.toU8a();
    const info = await finApi.call?.transactionPaymentApi?.queryInfo(encoded, encoded.length);
    finFeeRaw = BigInt(info?.partialFee?.toString() ?? '0');
  } catch {
    // Best-block paymentInfo suffices if runtime API quote unavailable
  }

  return finFeeRaw > bestFeeRaw ? finFeeRaw : bestFeeRaw;
}

async function assertRecoveryTxAffordable(
  api: FlopApi,
  tx: Parameters<typeof quoteExtrinsicFeeRaw>[6],
  address: string,
  label: string,
  escrowRaw: bigint,
  maxFeeShareBps: bigint = DEFAULT_MAX_REFUND_FEE_SHARE_BPS,
  tipReserveRaw: bigint = flopToRaw(DEFAULT_RECOVERY_TX_BUMP_TIP_FLOP)
): Promise<void> {
  const [finHead, bestHead] = await Promise.all([
    api.rpc.chain.getFinalizedHead(),
    api.rpc.chain.getBlockHash(),
  ]);
  const [finHeader, atFin, atBest] = await Promise.all([
    api.rpc.chain.getHeader(finHead),
    api.at(finHead),
    api.at(bestHead),
  ]);
  const [finAcct, bestAcct] = await Promise.all([
    readAccountBalanceSnapshot(atFin as unknown as QueryApi, address),
    readAccountBalanceSnapshot(atBest as unknown as QueryApi, address),
  ]);
  const effectiveFreeRaw =
    finAcct.freeRaw < bestAcct.freeRaw ? finAcct.freeRaw : bestAcct.freeRaw;
  const edRaw = readExistentialDepositRaw(atFin as unknown as QueryApi);
  const exactFeeRaw = await quoteExtrinsicFeeRaw(
    api,
    atFin,
    finHead,
    finHeader.number,
    address,
    finAcct.nonce,
    tx
  );
  let effectiveFeeRaw = exactFeeRaw;
  let quoteSource: 'exact' | 'multiplier-fallback' = 'exact';
  if (effectiveFeeRaw <= 0n) {
    const [finMultRaw, bestMultRaw] = await Promise.all([
      readFeeMultiplierSingleRaw(atFin as unknown as QueryApi),
      readFeeMultiplierSingleRaw(atBest as unknown as QueryApi),
    ]);
    const multRaw = finMultRaw > bestMultRaw ? finMultRaw : bestMultRaw;
    effectiveFeeRaw = estimateRecoveryFeeFromMultiplierRaw(multRaw);
    quoteSource = 'multiplier-fallback';
  }
  if (effectiveFeeRaw <= 0n) {
    throw new PreflightFeeAbortError(
      'INSUFFICIENT_BALANCE',
      `Recovery ${label} aborted before submit: unable to determine transaction fee safely.`
    );
  }
  const totalFeeWithTipRaw = effectiveFeeRaw + (tipReserveRaw > 0n ? tipReserveRaw : 0n);
  const profitability = evaluateRecoveryProfitability({
    escrowRaw,
    feeRaw: totalFeeWithTipRaw,
    headroomBps: DEFAULT_RECOVERY_FEE_HEADROOM_BPS,
    maxFeeShareBps,
  });
  const requiredRaw = computeOpeningRequiredRaw({
    maxFlopRaw: 0n,
    feeRaw: totalFeeWithTipRaw,
    existentialDepositRaw: edRaw,
    reservedRaw: finAcct.reservedRaw,
    frozenRaw: finAcct.frozenRaw,
    consumers: finAcct.consumers,
    providers: finAcct.providers,
    sufficients: finAcct.sufficients,
    headroomBps: DEFAULT_RECOVERY_FEE_HEADROOM_BPS,
    preserveAccount: true,
  });
  console.log(
    `[recovery] Preflight fee quote (${label}, ${quoteSource}): fee=${formatFlop(effectiveFeeRaw)} FLOP, tipReserve=${formatFlop(tipReserveRaw)} FLOP, bufferedFee=${formatFlop(profitability.bufferedFeeRaw)} FLOP, escrow=${formatFlop(escrowRaw)} FLOP, maxAllowedFee=${formatFlop(profitability.maxAllowedFeeRaw)} FLOP, required=${formatFlop(requiredRaw)} FLOP, free=${formatFlop(effectiveFreeRaw)} FLOP.`
  );
  if (!profitability.economical) {
    throw new PreflightFeeAbortError(
      'RECOVERY_UNECONOMICAL',
      `Recovery ${label} skipped before submit: ${profitability.reason ?? 'fee exceeds economical escrow threshold'} (spot fee=${formatFlop(effectiveFeeRaw)} FLOP, free=${formatFlop(effectiveFreeRaw)} FLOP).`
    );
  }
  if (effectiveFreeRaw < requiredRaw) {
    throw new PreflightFeeAbortError(
      'INSUFFICIENT_BALANCE',
      `Recovery ${label} skipped before submit: fee quote ${formatFlop(effectiveFeeRaw)} FLOP requires ${formatFlop(requiredRaw)} FLOP free (wallet has ${formatFlop(effectiveFreeRaw)} FLOP).`
    );
  }
}

/**
 * Executes a genuine organic inference session and settles spend through
 * either an on-chain direct compute channel (`runDirectSession` on
 * `pallet_compute_channel`, minting 1:1 Agent vouchers on settle) or the
 * correlated REST gateway (`FlopClient.task()`).
 */
export async function spendTestnetCompute(
  seedHex: string,
  config: FlopTestnetEnvConfig,
  options: {
    escrowFlop?: number;
    autoEscrow?: boolean;
    maxAutoEscrowFlop?: number;
    modelId?: string;
    minerAddress?: string;
    minerUrl?: string;
    indexerUrl?: string;
    maxTokens?: number;
    maxTurns?: number;
    maxTurnBudgetMs?: number;
    maxAutoSpendFeeMultiplierRaw?: bigint;
    via?: 'auto' | 'offer' | 'force';
    extraAvoidMiners?: string[];
    excludeMiners?: string[];
    minBlockNumber?: bigint;
    minFinalizedBlock?: bigint;
    /** Optional caller-owned fresh RPC connection to reuse across balance checks and sessions. */
    sharedApi?: FlopApi;
    /** Optional FIFO mutex serializing balance check + offer claim + on-chain open across parallel single-wallet slots. */
    openSubmitMutex?: AsyncMutex;
    /** Optional pre-fetched 2h FLOPScan network miner health summary shared across parallel slots. */
    networkHealth?: NetworkMinerHealthSummary;
    /** Optional live callback returning dynamically excluded miners (including other in-flight parallel slots). */
    getDynamicExcludeMiners?: () => string[];
    /** Invoked synchronously inside `openSubmitMutex` as soon as a miner is selected for this slot. */
    onMinerClaimed?: (miner: string) => void;
    /** Invoked if a claimed miner fails before opening an on-chain channel. */
    onMinerReleased?: (miner: string) => void;
    /** Optional slot tag (e.g. `slot 2/3`) for structured logs. */
    slotLabel?: string;
  } = {}
): Promise<{ spent: boolean; rail: string; details: Record<string, unknown> }> {
  const identity = await deriveAgentSubstrateIdentity(seedHex, config.substrateUri);
  const state = loadLocalAgentState(config.stateFilePath);
  const taskSpec = buildOrganicAgentTask();

  const explicitMinerAddress = options.minerAddress ?? config.minerAddress;
  const explicitMinerUrl = options.minerUrl ?? config.minerUrl;
  const indexerUrl = options.indexerUrl ?? config.indexerUrl;
  const useDirectChannel = Boolean(
    explicitMinerAddress || explicitMinerUrl || (indexerUrl && !config.apiKey)
  );

  // Path 1: On-chain direct compute-channel session (`pallet_compute_channel` via @flop-labs/sdk@0.17.1)
  if (useDirectChannel) {
    const maxTokens = options.maxTokens ?? DEFAULT_DIRECT_SESSION_MAX_TOKENS;
    if (!Number.isSafeInteger(maxTokens) || maxTokens <= 0 || maxTokens > 4096) {
      return {
        spent: false,
        rail: 'direct-compute-channel',
        details: { reason: `Invalid --max-tokens value: ${String(options.maxTokens)}` },
      };
    }

    const maxOpenFeeRaw = flopToRaw(DEFAULT_MAX_OPEN_FEE_FLOP);

    const reuseSharedApi = Boolean(options.sharedApi && options.sharedApi.isConnected);
    let api: FlopApi;
    if (reuseSharedApi && options.sharedApi) {
      api = options.sharedApi;
    } else {
      try {
        const freshConn = await connectFreshFlopApi(config.rpcUrl, {
          expectedGenesisHash: config.network === 'testnet' ? D10_FAUCET_GENESIS_HASH : undefined,
          timeoutMs: 25_000,
          maxAttempts: DEFAULT_FRESH_RPC_MAX_ATTEMPTS,
          minBlockNumber: options.minBlockNumber,
          minFinalizedBlock: options.minFinalizedBlock,
        });
        api = freshConn.api;
      } catch (err: unknown) {
        if (err instanceof PreflightFeeAbortError) {
          return {
            spent: false,
            rail: 'direct-compute-channel',
            details: {
              abortedBeforeSubmit: true,
              abortCode: err.code,
              reason: err.message,
            },
          };
        }
        throw err;
      }
    }

    let releaseOpenLock: (() => void) | null = null;
    const releaseOpenLockOnce = () => {
      if (releaseOpenLock) {
        const fn = releaseOpenLock;
        releaseOpenLock = null;
        fn();
      }
    };
    let claimedMinerForSlot: string | undefined;
    let channelOpenedOnChain = false;
    const logTag = options.slotLabel ? `[direct-channel ${options.slotLabel}]` : '[direct-channel]';

    try {
      if (options.openSubmitMutex) {
        releaseOpenLock = await options.openSubmitMutex.acquire();
      }

      let [finHead, bestHead] = await Promise.all([
        api.rpc.chain.getFinalizedHead(),
        api.rpc.chain.getBlockHash(),
      ]);
      let [finHeader, bestHeader, atFin, atBest] = await Promise.all([
        api.rpc.chain.getHeader(finHead),
        api.rpc.chain.getHeader(bestHead),
        api.at(finHead),
        api.at(bestHead),
      ]);
      let finalizedBlock = BigInt(finHeader.number.toString());
      let bestBlock = BigInt(bestHeader.number.toString());
      // Finality-lag safety gate (wait up to 2 x 20s if GRANDPA lags > 30 blocks before burning fees)
      for (let lagWait = 0; lagWait < 2; lagWait++) {
        const finGate = evaluateChainFinalityGate({ bestBlock, finalizedBlock });
        if (finGate.healthy) break;
        console.log(`${logTag} ${finGate.reason} Waiting 20s for finality (${lagWait + 1}/2)...`);
        await new Promise((r) => setTimeout(r, 20_000));
        [finHead, bestHead] = await Promise.all([
          api.rpc.chain.getFinalizedHead(),
          api.rpc.chain.getBlockHash(),
        ]);
        [finHeader, bestHeader, atFin, atBest] = await Promise.all([
          api.rpc.chain.getHeader(finHead),
          api.rpc.chain.getHeader(bestHead),
          api.at(finHead),
          api.at(bestHead),
        ]);
        finalizedBlock = BigInt(finHeader.number.toString());
        bestBlock = BigInt(bestHeader.number.toString());
      }
      const finalFinGate = evaluateChainFinalityGate({ bestBlock, finalizedBlock });
      if (!finalFinGate.healthy) {
        return {
          spent: false,
          rail: 'direct-compute-channel',
          details: {
            abortedBeforeSubmit: true,
            abortCode: 'STALE_RPC_REPLICA',
            reason: finalFinGate.reason ?? 'Chain finality lag exceeded safe ceiling',
            observedBestBlock: bestBlock.toString(),
            observedFinalizedBlock: finalizedBlock.toString(),
          },
        };
      }
      const liveRefBlock = bestBlock > finalizedBlock ? bestBlock : finalizedBlock;

      const [finAcct, bestAcct, finMultRaw, bestMultRaw] = await Promise.all([
        readAccountBalanceSnapshot(atFin as unknown as QueryApi, identity.ss58Address),
        readAccountBalanceSnapshot(atBest as unknown as QueryApi, identity.ss58Address),
        readFeeMultiplierSingleRaw(atFin as unknown as QueryApi),
        readFeeMultiplierSingleRaw(atBest as unknown as QueryApi),
      ]);

      const freeRaw = finAcct.freeRaw < bestAcct.freeRaw ? finAcct.freeRaw : bestAcct.freeRaw;
      const multRaw = finMultRaw > bestMultRaw ? finMultRaw : bestMultRaw;
      const edRaw = readExistentialDepositRaw(atFin as unknown as QueryApi);
      const multX = Number(multRaw / 10_000_000_000_000_000n) / 100;

      let escrowFlop = options.escrowFlop ?? 3;
      let maxFlopRaw = 0n;
      let feeBufferRaw = flopToRaw(0.35);
      let estimatedOpenFeeRaw = estimateOpenFeeFromMultiplierRaw(multRaw);
      let estimatedOpenTipRaw = 0n;
      const liveSpecVersion = api.runtimeVersion?.specVersion?.toNumber?.() ?? 0;
      if (
        multRaw >= DEFAULT_PRIORITY_TIP_MIN_FEE_MULTIPLIER_RAW &&
        liveSpecVersion >= SCALED_TIP_PRIORITY_MIN_SPEC_VERSION
      ) {
        const recentOpenSample = await sampleRecentBlockCallTipsRaw(api, [
          'computeChannel.openChannelWithProfiledOffer',
          'computeChannel.openChannelWithOffer',
        ]);
        const tipDecision = computeScaledPriorityTipRaw({
          feeMultiplierRaw: multRaw,
          specVersion: liveSpecVersion,
          recentSample: recentOpenSample,
          estimatedFeeRaw: estimatedOpenFeeRaw,
        });
        estimatedOpenTipRaw = tipDecision.tipRaw;
        console.log(
          `[direct-channel] Live spec ${liveSpecVersion} (#6378) open tip quote: ${formatFlop(estimatedOpenTipRaw)} FLOP (mode=${tipDecision.mode}${recentOpenSample ? `, n=${recentOpenSample.sampleCount}, zero=${recentOpenSample.zeroTipCount}, p25=${formatFlop(recentOpenSample.p25Raw)}, p40=${formatFlop(recentOpenSample.p40Raw)}, med=${formatFlop(recentOpenSample.medianRaw)}` : ''}).`
        );
      }

      if (options.autoEscrow) {
        const envMaxMultX = Number(process.env.FLOP_MAX_FEE_MULTIPLIER_X);
        const maxAutoMultRaw =
          options.maxAutoSpendFeeMultiplierRaw !== undefined &&
          options.maxAutoSpendFeeMultiplierRaw > 0n
            ? options.maxAutoSpendFeeMultiplierRaw
            : Number.isFinite(envMaxMultX) && envMaxMultX > 0
              ? BigInt(Math.round(envMaxMultX * 100)) * 10_000_000_000_000_000n
              : DEFAULT_MAX_AUTO_SPEND_FEE_MULTIPLIER_RAW;
        if (multRaw > maxAutoMultRaw) {
          const maxMultX = Number(maxAutoMultRaw / 10_000_000_000_000_000n) / 100;
          return {
            spent: false,
            rail: 'direct-compute-channel',
            details: {
              abortedBeforeSubmit: true,
              abortCode: 'FEE_SPIKE',
              reason: `Live fee multiplier (${multX.toFixed(2)}x, ~${formatFlop(estimatedOpenFeeRaw)} FLOP open fee) exceeds auto-spend ceiling (${maxMultX.toFixed(2)}x); pausing with 0 FLOP burned until fees cool down.`,
              observedBestBlock: bestBlock.toString(),
              observedFinalizedBlock: finalizedBlock.toString(),
            },
          };
        }
        const capFlop =
          options.maxAutoEscrowFlop && Number.isFinite(options.maxAutoEscrowFlop) && options.maxAutoEscrowFlop > 0
            ? options.maxAutoEscrowFlop
            : DEFAULT_MAX_AUTO_ESCROW_PER_SESSION_FLOP;
        const capRaw = floorFlopToStepRaw(capFlop);
        const sizing = computeSafeAutoEscrowRaw({
          freeRaw,
          frozenFreeRaw: finAcct.frozenFreeRaw,
          existentialDepositRaw: edRaw,
          nextFeeMultiplierRaw: multRaw,
          maxCapRaw: capRaw,
          maxOpenFeeRaw,
          estimatedTipRaw: estimatedOpenTipRaw,
          reserveRecoveryGas: true,
        });
        feeBufferRaw = sizing.safetyReserveRaw;
        estimatedOpenFeeRaw = sizing.estimatedFeeRaw;
        console.log(
          `[direct-channel] Dynamic fee sizing: multiplier=${multX.toFixed(2)}x, estOpenFee=~${formatFlop(sizing.estimatedFeeRaw)} FLOP, reserve=${formatFlop(sizing.safetyReserveRaw)} FLOP, free=${formatFlop(freeRaw)} FLOP.`
        );
        if (!sizing.ok) {
          return {
            spent: false,
            rail: 'direct-compute-channel',
            details: {
              abortedBeforeSubmit: true,
              abortCode: sizing.code,
              reason: sizing.reason,
            },
          };
        }
        escrowFlop = sizing.escrowFlop;
        maxFlopRaw = sizing.escrowRaw;
        if (!isMinerProfitableEscrow(maxFlopRaw, estimatedOpenFeeRaw)) {
          const minViableRaw = estimatedOpenFeeRaw * MIN_VIABLE_MINER_ESCROW_TO_FEE_MULTIPLE;
          return {
            spent: false,
            rail: 'direct-compute-channel',
            details: {
              abortedBeforeSubmit: true,
              abortCode: 'FEE_SPIKE',
              reason: `Spendable session escrow (${formatFlop(maxFlopRaw)} FLOP) is below miner-profitable floor (${formatFlop(minViableRaw)} FLOP = ${MIN_VIABLE_MINER_ESCROW_TO_FEE_MULTIPLE.toString()}x open fee at ${multX.toFixed(2)}x); holding remainder with 0 FLOP burned until fees drop or next refill.`,
            },
          };
        }
      } else {
        if (!Number.isFinite(escrowFlop) || escrowFlop <= 0) {
          return {
            spent: false,
            rail: 'direct-compute-channel',
            details: {
              abortedBeforeSubmit: true,
              abortCode: 'INSUFFICIENT_BALANCE',
              reason: `Invalid escrow amount (${String(escrowFlop)} FLOP)`,
            },
          };
        }
        maxFlopRaw = flopToRaw(escrowFlop);
        const estFeeRaw = estimateOpenFeeFromMultiplierRaw(multRaw);
        feeBufferRaw = computeDynamicFeeReserveRaw({
          estimatedFeeRaw: estFeeRaw,
          frozenFreeRaw: finAcct.frozenFreeRaw,
          existentialDepositRaw: edRaw,
        });
        if (estFeeRaw > maxOpenFeeRaw) {
          return {
            spent: false,
            rail: 'direct-compute-channel',
            details: {
              abortedBeforeSubmit: true,
              abortCode: 'FEE_SPIKE',
              reason: `Estimated open fee (~${formatFlop(estFeeRaw)} FLOP at ${multX.toFixed(2)}x) exceeds max open fee guard (${formatFlop(maxOpenFeeRaw)} FLOP); skipping without burning fees.`,
            },
          };
        }
        const requiredRaw = maxFlopRaw + feeBufferRaw;
        if (freeRaw < requiredRaw) {
          return {
            spent: false,
            rail: 'direct-compute-channel',
            details: {
              abortedBeforeSubmit: true,
              abortCode: 'INSUFFICIENT_BALANCE',
              reason: `Insufficient balance (${formatFlop(freeRaw)} FLOP free; need >= ${formatFlop(requiredRaw)} FLOP including ${formatFlop(feeBufferRaw)} FLOP fee reserve)`,
            },
          };
        }
      }

      let targetMiner = explicitMinerAddress;
      let targetEndpoint = explicitMinerUrl;
      let targetModel = options.modelId;
      let activeIndexerUrl = indexerUrl;
      let selectedCalibratedCap: bigint | undefined;
      let selectedFreeSlots: number | undefined;
      let targetEnclaveKey: string | undefined;
      let offersInspectedCount: number | undefined;

      const recentMiners = Array.from(
        new Set([
          ...(options.extraAvoidMiners ?? []),
          ...(state.completedSessions ?? [])
            .slice(-2)
            .map((s) => s.miner)
            .filter((m): m is string => typeof m === 'string' && m.length > 0),
        ])
      );

      if (!targetMiner || !targetEndpoint || !targetModel) {
        const indexerCandidates = buildTestnetIndexerCandidates(indexerUrl, config.network);
        if (indexerCandidates.length === 0) {
          return {
            spent: false,
            rail: 'direct-compute-channel',
            details: {
              reason:
                'Direct compute channel requires either FLOP_INDEXER_URL or explicit --miner, --endpoint, and --model.',
            },
          };
        }

        const networkHealth =
          options.networkHealth ?? (await fetchNetworkMinerHealth(config.explorerUrl, { limit: 100 }));
        const provenRes =
          networkHealth.ok && networkHealth.provenMiners.length > 0
            ? { ok: true, miners: networkHealth.provenMiners }
            : await fetchRecentSettledMiners(config.explorerUrl, 100);
        const liveExcludeMiners = Array.from(
          new Set([
            ...(options.excludeMiners ?? []),
            ...(options.getDynamicExcludeMiners?.() ?? []),
            ...(networkHealth.ok ? networkHealth.severeUnhealthyMiners : []),
          ])
        );
        const indexerErrors: string[] = [];
        const minOfferQueryBlock = liveRefBlock + DEFAULT_MIN_OFFER_EXPIRY_MARGIN_BLOCKS;

        // Fetch all candidate indexers in parallel and probe SDK `?miner=&model=0x...` compatibility
        // so indexers with broken hex model-hash filtering (e.g. returning 0 rows to SDK) never stall failovers.
        // Guard against false positives on leased mailboxes (`X-Flop-Offer-Lease: leased`): prefer non-leased
        // `data[1..]` samples and require 2 distinct 0-row probes when multiple offers exist before blacklisting.
        const offerResults = await Promise.all(
          indexerCandidates.map(async (candidateIndexer) => {
            const res = await fetchIndexerSessionOffers(candidateIndexer, {
              minExpiryBlock: minOfferQueryBlock,
            });
            let sdkFilterBroken = false;
            if (res.ok && res.offers.length > 0) {
              const validSamples = res.offers.filter(
                (row) =>
                  row?.offer &&
                  !row.offer.forward &&
                  typeof row.offer.miner === 'string' &&
                  row.offer.miner.length > 0 &&
                  typeof row.offer.modelHash === 'string' &&
                  row.offer.modelHash.startsWith('0x')
              );
              // Prefer unleased rows first so we never probe the exact offer we just leased on `data[0]`.
              const probePool = [
                ...validSamples.filter((row) => row.serverLeased !== true),
                ...validSamples.filter((row) => row.serverLeased === true),
              ];
              const distinctSamples: IndexerSessionOfferRow[] = [];
              const seenProbeKeys = new Set<string>();
              for (const row of probePool) {
                const key = `${row.offer.miner}:${row.offer.modelHash}`;
                if (seenProbeKeys.has(key)) continue;
                seenProbeKeys.add(key);
                distinctSamples.push(row);
                if (distinctSamples.length >= 2) break;
              }
              const onlyLeasedTinyPool =
                res.leased === true && res.offers.length <= 2 && distinctSamples.every((r) => r.serverLeased === true);
              if (distinctSamples.length > 0 && !onlyLeasedTinyPool) {
                const firstProbe = await probeIndexerSdkModelHashFilter(candidateIndexer, {
                  miner: distinctSamples[0].offer.miner,
                  modelHash: distinctSamples[0].offer.modelHash,
                });
                if (!firstProbe.compatible && firstProbe.status === 200 && firstProbe.matchedCount === 0) {
                  if (distinctSamples.length >= 2) {
                    const secondProbe = await probeIndexerSdkModelHashFilter(candidateIndexer, {
                      miner: distinctSamples[1].offer.miner,
                      modelHash: distinctSamples[1].offer.modelHash,
                    });
                    if (!secondProbe.compatible && secondProbe.status === 200 && secondProbe.matchedCount === 0) {
                      sdkFilterBroken = true;
                    }
                  } else if (res.leased !== true) {
                    sdkFilterBroken = true;
                  }
                }
              }
            }
            return { indexerUrl: candidateIndexer, res, sdkFilterBroken };
          })
        );

        const mergedOffers: IndexerSessionOfferRow[] = [];
        const truncatedLeasedIndexers: string[] = [];
        for (const item of offerResults) {
          if (!item.res.ok) {
            indexerErrors.push(`${item.indexerUrl}: ${item.res.error ?? `HTTP ${item.res.status}`}`);
            continue;
          }
          if (item.sdkFilterBroken) {
            console.log(
              `[direct-channel] Skipping SDK-incompatible indexer ${item.indexerUrl} (returned 0 rows for ?miner=&model=0x... filter probe).`
            );
            indexerErrors.push(`${item.indexerUrl}: SDK ?model=0x filter returned 0 rows`);
            continue;
          }
          if (item.res.leased === true && item.res.offers.length > 0 && item.res.offers.length <= 15) {
            truncatedLeasedIndexers.push(item.indexerUrl);
          }
          for (const row of item.res.offers) {
            mergedOffers.push({ ...row, indexerUrl: item.indexerUrl });
          }
        }
        const adaptiveEffectiveFloorRaw = options.autoEscrow
          ? (() => {
              const baseFloor = flopToRaw(DEFAULT_MIN_TIGHT_ESCROW_FLOP);
              const feeFloor = estimatedOpenFeeRaw * DEFAULT_MIN_ESCROW_TO_FEE_MULTIPLE;
              const balFloor = freeRaw / DEFAULT_ADAPTIVE_CLEAR_DIVISOR;
              let floor = baseFloor;
              if (feeFloor > floor) floor = feeFloor;
              if (balFloor > floor) floor = balFloor;
              return floor > maxFlopRaw ? maxFlopRaw : floor;
            })()
          : undefined;
        const excludeSetForCaps = new Set(liveExcludeMiners);
        const profileAndSelectOffers = async (offersPool: IndexerSessionOfferRow[]) => {
          const candidateRows = offersPool.filter((row) => {
            if (
              typeof row?.offer?.miner !== 'string' ||
              row.offer.miner.length === 0 ||
              row.offer.miner === identity.ss58Address ||
              excludeSetForCaps.has(row.offer.miner) ||
              row.offer.forward
            ) {
              return false;
            }
            try {
              if (BigInt(row.offer.minEscrow) > maxFlopRaw) return false;
              if (BigInt(row.offer.expiry) <= liveRefBlock + DEFAULT_MIN_OFFER_EXPIRY_MARGIN_BLOCKS) {
                return false;
              }
            } catch {
              return false;
            }
            return true;
          });
          // Prioritize highest-G_n dense models (Tier 0: 32B-FP8 / 27B / 14B) first so 100% of
          // eligible Tier 0 miners always receive on-chain capacity, bond, and reservation profiling.
          const prioritizedCandidateRows = [...candidateRows].sort((a, b) => {
            const modelA = String(a.model_slug ?? a.model ?? '').toLowerCase();
            const modelB = String(b.model_slug ?? b.model ?? '').toLowerCase();
            const tierDiff = classifyModelGnTier(modelA) - classifyModelGnTier(modelB);
            if (tierDiff !== 0) return tierDiff;
            return estimateModelGnFactorBps(modelB) - estimateModelGnFactorBps(modelA);
          });
          const candidateMinersForCaps = prioritizedCandidateRows.map((row) => row.offer.miner);
          const [capacityData, usedOfferKeys] = await Promise.all([
            fetchMinerCapacityProfiles(atFin, candidateMinersForCaps, finalizedBlock),
            fetchUsedOfferNonceKeys(atBest, prioritizedCandidateRows),
          ]);
          const minerBurstCaps = capacityData.burstCaps;
          const minerCapacityProfiles = capacityData.profiles;
          const fullCapacityCount = Object.values(minerCapacityProfiles).filter((p) => p.isFull).length;
          if (fullCapacityCount > 0) {
            console.log(
              `[direct-channel] Filtered ${fullCapacityCount} capacity-full miner(s) on-chain (MinerCapacityFullyReserved pre-flight guard).`
            );
          }
          const underBondedCount = Object.values(minerCapacityProfiles).filter(
            (p) => p.isUnderCapacityBonded === true
          ).length;
          if (underBondedCount > 0) {
            console.log(
              `[direct-channel] Filtered ${underBondedCount} under-bonded/inactive/blacklisted miner(s) on-chain (#4782 MinerUnderCapacityBonded pre-flight guard).`
            );
          }
          if (usedOfferKeys.size > 0) {
            console.log(
              `[direct-channel] Filtered ${usedOfferKeys.size} already-consumed offer nonce(s) on-chain before selection.`
            );
          }
          const selection = selectDirectSessionOffer(offersPool, {
            agentAddress: identity.ss58Address,
            maxFlopRaw,
            minExpiryBlock: liveRefBlock,
            modelId: targetModel,
            minerAddress: targetMiner,
            minerUrl: targetEndpoint,
            avoidMiners: recentMiners,
            excludeMiners: liveExcludeMiners,
            preferredProvenMiners: provenRes.ok ? provenRes.miners : undefined,
            unhealthyMiners: networkHealth.ok ? networkHealth.unhealthyMiners : undefined,
            severeUnhealthyMiners: networkHealth.ok ? networkHealth.severeUnhealthyMiners : undefined,
            minerBurstCaps,
            minerCapacityProfiles,
            minEffectiveEscrowRaw: adaptiveEffectiveFloorRaw,
            estimatedOpenFeeRaw,
            usedOfferKeys,
            randomizeTies: true,
          });
          if (selection || usedOfferKeys.size === 0) {
            return selection;
          }
          // Direct POST /session/offer recovery: if all eligible cached indexer nonces were already
          // consumed by competing buyers, select a healthy miner with >= 2 free capacity slots so
          // runMultiTurnDirectSession can mint a fresh uncontested signed quote directly from the miner.
          const staleNonceHeadroomPool = offersPool.filter((row) => {
            const prof = minerCapacityProfiles[row.offer?.miner ?? ''];
            return Boolean(prof && !prof.isFull && !prof.isUnderCapacityBonded && prof.freeSlots >= 2);
          });
          if (staleNonceHeadroomPool.length === 0) {
            return null;
          }
          const directRefreshCandidate = selectDirectSessionOffer(staleNonceHeadroomPool, {
            agentAddress: identity.ss58Address,
            maxFlopRaw,
            minExpiryBlock: liveRefBlock,
            modelId: targetModel,
            minerAddress: targetMiner,
            minerUrl: targetEndpoint,
            avoidMiners: recentMiners,
            excludeMiners: liveExcludeMiners,
            preferredProvenMiners: provenRes.ok ? provenRes.miners : undefined,
            unhealthyMiners: networkHealth.ok ? networkHealth.unhealthyMiners : undefined,
            severeUnhealthyMiners: networkHealth.ok ? networkHealth.severeUnhealthyMiners : undefined,
            minerBurstCaps,
            minerCapacityProfiles,
            minEffectiveEscrowRaw: adaptiveEffectiveFloorRaw,
            estimatedOpenFeeRaw,
            usedOfferKeys: undefined,
            randomizeTies: true,
          });
          if (directRefreshCandidate) {
            console.log(
              `[direct-channel] All cached indexer nonces consumed; routing ${directRefreshCandidate.miner} (${directRefreshCandidate.endpoint}) to direct POST /session/offer fresh quote.`
            );
          }
          return directRefreshCandidate;
        };

        let selected = await profileAndSelectOffers(mergedOffers);
        // If leased indexers returned a truncated slice (e.g. flopdoctor.xyz returns 8 rows on ?lease=1 vs 45+ unleased)
        // and we found no eligible offer (or only lower-tier <14B models), expand with one unleased fetch.
        if (
          truncatedLeasedIndexers.length > 0 &&
          (!selected || (!targetModel && classifyModelGnTier(selected.model) > 0))
        ) {
          const seenKeys = new Set(
            mergedOffers.map((r) => `${r.indexerUrl ?? ''}:${r.offer?.miner ?? ''}:${r.offer?.nonce ?? ''}`)
          );
          const unleasedFetches = await Promise.all(
            truncatedLeasedIndexers.map(async (idxUrl) => ({
              indexerUrl: idxUrl,
              res: await fetchIndexerSessionOffers(idxUrl, {
                minExpiryBlock: minOfferQueryBlock,
                lease: false,
              }),
            }))
          );
          let addedCount = 0;
          for (const item of unleasedFetches) {
            if (!item.res.ok) continue;
            for (const row of item.res.offers) {
              const key = `${item.indexerUrl}:${row.offer?.miner ?? ''}:${row.offer?.nonce ?? ''}`;
              if (seenKeys.has(key)) continue;
              seenKeys.add(key);
              mergedOffers.push({ ...row, indexerUrl: item.indexerUrl });
              addedCount++;
            }
          }
          if (addedCount > 0) {
            console.log(
              `[direct-channel] Expanded truncated leased catalog with +${addedCount} unleased offer(s) from [${truncatedLeasedIndexers.join(', ')}] to find Tier-0 high-G_n miners.`
            );
            selected = await profileAndSelectOffers(mergedOffers);
          }
        }
        const totalOffersInspected = mergedOffers.length;
        offersInspectedCount = totalOffersInspected;

        if (!selected) {
          return {
            spent: false,
            rail: 'direct-compute-channel',
            details: {
              reason:
                indexerErrors.length === indexerCandidates.length
                  ? `Failed to fetch live session offers from indexers (${indexerErrors.join('; ')})`
                  : `No eligible independent signed offer found across [${indexerCandidates.join(', ')}] for budget=${escrowFlop} FLOP with >${DEFAULT_MIN_OFFER_EXPIRY_MARGIN_BLOCKS.toString()} blocks expiry headroom${targetModel ? ` model=${targetModel}` : ' (preferred high-G_n models: qwen/qwen3-14b, qwen/qwen3-32b-fp8, qwen/qwen3-8b)'}.`,
              offersInspected: totalOffersInspected,
              finalizedBlock: finalizedBlock.toString(),
              bestBlock: bestBlock.toString(),
              ...(indexerErrors.length > 0 ? { indexerErrors } : {}),
            },
          };
        }
        targetMiner = selected.miner;
        targetEndpoint = selected.endpoint;
        targetModel = selected.model;
        targetEnclaveKey = selected.enclaveKey;
        selectedCalibratedCap = selected.calibratedCap;
        selectedFreeSlots = selected.freeSlots;
        claimedMinerForSlot = targetMiner;
        options.onMinerClaimed?.(targetMiner);
        if (selected.indexerUrl) {
          activeIndexerUrl = selected.indexerUrl;
        }
        if (options.autoEscrow) {
          const tight = computeOfferTightEscrowRaw({
            offerMinEscrowRaw: selected.minEscrowRaw,
            maxSpendableRaw: maxFlopRaw,
            estimatedFeeRaw: estimatedOpenFeeRaw,
            walletFreeRaw: freeRaw,
          });
          if (tight.ok) {
            console.log(
              `[direct-channel] Adaptive G_n escrow sizing: offerMin=${formatFlop(selected.minEscrowRaw)} FLOP, free=${formatFlop(freeRaw)} FLOP, cap=${formatFlop(maxFlopRaw)} FLOP -> escrow=${formatFlop(tight.escrowRaw)} FLOP (indexer=${activeIndexerUrl ?? 'none'}).`
            );
            maxFlopRaw = tight.escrowRaw;
            escrowFlop = tight.escrowFlop;
          }
        }
      }

      if (
        estimatedOpenTipRaw > 0n &&
        maxFlopRaw > 0n &&
        liveSpecVersion >= SCALED_TIP_PRIORITY_MIN_SPEC_VERSION
      ) {
        const escrowTipCapRaw =
          (maxFlopRaw * DEFAULT_SCALED_OPEN_TIP_MAX_ESCROW_SHARE_BPS) / 10_000n;
        const feeTipFloorRaw = (estimatedOpenFeeRaw * 2n) / 25n;
        const boundedEscrowCap =
          escrowTipCapRaw > feeTipFloorRaw ? escrowTipCapRaw : feeTipFloorRaw;
        if (estimatedOpenTipRaw > boundedEscrowCap) {
          estimatedOpenTipRaw = boundedEscrowCap;
        }
      }

      if (targetMiner === identity.ss58Address) {
        return {
          spent: false,
          rail: 'direct-compute-channel',
          details: { reason: 'Refusing self-dealing channel: target miner matches agent address.' },
        };
      }

      // Zero-burn pre-open endpoint liveness + readiness check: verify `/session/info` answers 200 or
      // 401+challenge AND `/session/info-proof` confirms `ready: true` + model/genesis parity before
      // signing or locking escrow so unready/dead/wrong-model miners fail over with 0 FLOP burned.
      const liveness = await probeMinerEndpointLiveness(targetEndpoint, {
        ...(targetEnclaveKey ? { sessionKeyHex: targetEnclaveKey } : {}),
        verifyInfoProof: true,
        expectedModel: targetModel,
        expectedGenesisHash: config.network === 'testnet' ? D10_FAUCET_GENESIS_HASH : undefined,
      });
      if (!liveness.alive) {
        const reason = `Pre-open liveness probe failed for ${targetEndpoint} (${liveness.reason ?? `HTTP ${liveness.status}`}); aborted before submit (0 FLOP burned).`;
        console.log(`[direct-channel] ${reason}`);
        return {
          spent: false,
          rail: 'direct-compute-channel',
          details: {
            abortedBeforeSubmit: true,
            abortCode: 'ENDPOINT_UNHEALTHY' as PreflightFeeAbortCode,
            reason,
            miner: targetMiner,
            endpoint: targetEndpoint,
            model: targetModel,
            observedBestBlock: bestBlock.toString(),
            observedFinalizedBlock: finalizedBlock.toString(),
          },
        };
      }

      const via = options.via ?? 'offer';
      const directTaskSpec = buildOrganicAgentTask(undefined, {
        blockNumber: liveRefBlock,
        feeMultiplierX: multX,
        escrowFlop,
        modelId: targetModel,
        calibratedCapGflops: selectedCalibratedCap,
        offersInspected: offersInspectedCount,
      });
      const dossierInput: RichInitialPromptInput = {
        topic: directTaskSpec.topic,
        basePrompt: directTaskSpec.turns[0],
        taskId: directTaskSpec.id,
        modelId: targetModel,
        escrowFlop,
        blockNumber: liveRefBlock,
        feeMultiplierX: multX,
        calibratedCapGflops: selectedCalibratedCap,
        offersInspected: offersInspectedCount,
      };
      const richMultiTurnInitialPrompt = buildRichMultiTurnInitialPrompt(dossierInput);
      const capLabel =
        selectedCalibratedCap !== undefined && selectedCalibratedCap > 0n
          ? ` cap=${selectedCalibratedCap.toString()}G/s${selectedFreeSlots !== undefined ? ` slots=${selectedFreeSlots}` : ''}`
          : '';
      const requestedMaxTurns =
        typeof options.maxTurns === 'number' && Number.isSafeInteger(options.maxTurns) && options.maxTurns >= 1
          ? options.maxTurns
          : DEFAULT_MULTI_TURN_MAX_TURNS;
      const useMultiTurn = via === 'offer' && requestedMaxTurns > 1 && Boolean(activeIndexerUrl);
      console.log(
        `[direct-channel] Opening paid session: miner=${targetMiner} endpoint=${targetEndpoint} model=${targetModel} escrow=${escrowFlop} FLOP maxTokens=${maxTokens}${useMultiTurn ? ` maxTurns=${requestedMaxTurns}` : ''}${capLabel} task=${directTaskSpec.id} via=${via} indexer=${activeIndexerUrl ?? 'none'}`
      );

      let verifiedTurns = 0;
      let lastVerifiedGn = 0n;
      let multiTurnResult: MultiTurnDirectSessionResult | undefined;
      let result: DirectSessionResult | undefined;
      const beforeOpenGuard: NonNullable<Parameters<typeof runDirectSession>[0]['beforeOpen']> = async (
        method,
        args
      ) => {
        const [curFinHead, curBestHead] = await Promise.all([
          api.rpc.chain.getFinalizedHead(),
          api.rpc.chain.getBlockHash(),
        ]);
        const [curFinHeader, curBestHeader, curAtFin, curAtBest] = await Promise.all([
          api.rpc.chain.getHeader(curFinHead),
          api.rpc.chain.getHeader(curBestHead),
          api.at(curFinHead),
          api.at(curBestHead),
        ]);
        const curBestBlock = BigInt(curBestHeader.number.toString());
        const curFinSpec = (curAtFin as unknown as { runtimeVersion?: { specVersion?: { toString(): string } } })
          .runtimeVersion?.specVersion?.toString();
        const liveSpec = api.runtimeVersion.specVersion.toString();
        if (curFinSpec && curFinSpec !== liveSpec) {
          throw new PreflightFeeAbortError(
            'INSUFFICIENT_BALANCE',
            `Finalized runtime (${curFinSpec}) differs from connected runtime (${liveSpec}); aborting before submit.`
          );
        }

        const offerExpiry = extractOfferExpiryFromOpenArgs(method, args);
        if (
          offerExpiry !== null &&
          offerExpiry <= curBestBlock + MIN_BEFORE_OPEN_EXPIRY_MARGIN_BLOCKS
        ) {
          const blocksLeft = offerExpiry - curBestBlock;
          throw new PreflightFeeAbortError(
            'OFFER_EXPIRING',
            `Offer expiry #${offerExpiry.toString()} has only ${blocksLeft.toString()} block(s) left above best #${curBestBlock.toString()} (need > ${MIN_BEFORE_OPEN_EXPIRY_MARGIN_BLOCKS.toString()}); aborted cleanly before submit to prevent OfferExpired fee burn.`
          );
        }

        const offerIdentity = extractOfferIdentityFromOpenArgs(method, args);
        if (offerIdentity) {
          type UsedOfferNoncesQuery = {
            query?: {
              computeChannel?: {
                usedOfferNonces?: (miner: string, nonce: string) => Promise<{ isSome?: boolean }>;
              };
            };
          };
          const finNonceQuery = (curAtFin as unknown as UsedOfferNoncesQuery).query?.computeChannel?.usedOfferNonces;
          const bestNonceQuery = (curAtBest as unknown as UsedOfferNoncesQuery).query?.computeChannel?.usedOfferNonces;
          if (typeof finNonceQuery === 'function' || typeof bestNonceQuery === 'function') {
            const [finUsed, bestUsed] = await withBoundedTimeout(
              Promise.all([
                typeof finNonceQuery === 'function'
                  ? finNonceQuery(offerIdentity.miner, offerIdentity.nonce).catch(() => null)
                  : Promise.resolve(null),
                typeof bestNonceQuery === 'function'
                  ? bestNonceQuery(offerIdentity.miner, offerIdentity.nonce).catch(() => null)
                  : Promise.resolve(null),
              ]),
              6_000,
              'beforeOpen.usedOfferNonces'
            ).catch(() => [null, null]);
            if (finUsed?.isSome === true || bestUsed?.isSome === true) {
              throw new PreflightFeeAbortError(
                'OFFER_NONCE_USED',
                `Offer nonce ${offerIdentity.nonce} for miner ${offerIdentity.miner} is already consumed on-chain (${bestUsed?.isSome ? 'best' : 'finalized'} head); aborted cleanly before submit (0 FLOP burned) to prevent OfferNonceUsed fee burn.`
              );
            }
          }

          // Issue #3973 + #4782 last-millisecond capacity & bond re-check at best head so a race for a miner's
          // final reservation slot or a sudden slash deficit never burns ~1.12 FLOP open gas on-chain.
          const liveCapCheck = await fetchMinerCapacityProfiles(
            curAtBest,
            [offerIdentity.miner],
            curBestBlock
          ).catch(() => null);
          const liveProfile = liveCapCheck?.profiles[offerIdentity.miner];
          if (liveProfile?.isFull) {
            throw new PreflightFeeAbortError(
              'MINER_CAPACITY_FULL',
              `Miner ${offerIdentity.miner} has 0 free capacity slots at best #${curBestBlock.toString()} (active=${liveProfile.activeReservations}/${liveProfile.maxReservations}, reserved=${liveProfile.reservedRateSum.toString()}/${liveProfile.burstCap.toString()} G/s, rate=${liveProfile.perChannelCap.toString()} G/s); aborted cleanly before submit (0 FLOP burned) to prevent MinerCapacityFullyReserved.`
            );
          }
          if (liveProfile?.isUnderCapacityBonded) {
            throw new PreflightFeeAbortError(
              'MINER_UNDER_BONDED',
              `Miner ${offerIdentity.miner} is under capacity-bonded, inactive, or blacklisted at best #${curBestBlock.toString()} (shortfall=${formatFlop(liveProfile.bondShortfallRaw ?? 0n)} FLOP); aborted cleanly before submit (0 FLOP burned) to prevent #4782 MinerUnderCapacityBonded.`
            );
          }
        }

        type ComputeChannelTxMap = Record<
          string,
          (...txArgs: unknown[]) => Parameters<typeof quoteExtrinsicFeeRaw>[6]
        >;
        const computeTx = (api.tx.computeChannel as unknown as ComputeChannelTxMap | undefined)?.[method];
        if (typeof computeTx !== 'function') {
          throw new PreflightFeeAbortError(
            'INSUFFICIENT_BALANCE',
            `Unknown computeChannel extrinsic method: ${method}`
          );
        }
        const extrinsic = computeTx(...(Array.isArray(args) ? args : []));
        const [curFinAcct, curBestAcct] = await Promise.all([
          readAccountBalanceSnapshot(curAtFin as unknown as QueryApi, identity.ss58Address),
          readAccountBalanceSnapshot(curAtBest as unknown as QueryApi, identity.ss58Address),
        ]);
        const effectiveFree =
          curFinAcct.freeRaw < curBestAcct.freeRaw ? curFinAcct.freeRaw : curBestAcct.freeRaw;
        const curEd = readExistentialDepositRaw(curAtFin as unknown as QueryApi);
        const exactFeeRaw = await quoteExtrinsicFeeRaw(
          api,
          curAtFin,
          curFinHead,
          curFinHeader.number,
          identity.ss58Address,
          curFinAcct.nonce,
          extrinsic
        );
        if (exactFeeRaw <= 0n) {
          throw new PreflightFeeAbortError(
            'INSUFFICIENT_BALANCE',
            `Exact ${method} fee quote unavailable (0 raw FLOP); aborted cleanly before submit to prevent fee burn.`
          );
        }
        if (exactFeeRaw > maxOpenFeeRaw) {
          throw new PreflightFeeAbortError(
            'FEE_SPIKE',
            `Exact ${method} fee quote (${formatFlop(exactFeeRaw)} FLOP) exceeds max open fee guard (${formatFlop(maxOpenFeeRaw)} FLOP); aborted cleanly before submit.`
          );
        }
        const requiredOpeningRaw = computeOpeningRequiredRaw({
          maxFlopRaw,
          feeRaw: exactFeeRaw + estimatedOpenTipRaw,
          existentialDepositRaw: curEd,
          reservedRaw: curFinAcct.reservedRaw,
          frozenRaw: curFinAcct.frozenRaw,
          consumers: curFinAcct.consumers,
          providers: curFinAcct.providers,
          sufficients: curFinAcct.sufficients,
          preserveAccount: true,
        });
        const expiryNote =
          offerExpiry !== null
            ? `, offerExpiry=#${offerExpiry.toString()} (+${(offerExpiry - curBestBlock).toString()}b)`
            : '';
        const tipNote =
          estimatedOpenTipRaw > 0n ? `, tip=${formatFlop(estimatedOpenTipRaw)} FLOP` : '';
        console.log(
          `[direct-channel] Preflight ${method} fee quote: exact=${formatFlop(exactFeeRaw)} FLOP${tipNote}, required=${formatFlop(requiredOpeningRaw)} FLOP, free=${formatFlop(effectiveFree)} FLOP${expiryNote}.`
        );
        if (effectiveFree < requiredOpeningRaw) {
          throw new PreflightFeeAbortError(
            'INSUFFICIENT_BALANCE',
            `Preflight ${method} aborted before submit (0 FLOP burned): need >= ${formatFlop(requiredOpeningRaw)} FLOP (${formatFlop(maxFlopRaw)} escrow + ${formatFlop(exactFeeRaw)} fee + 20% headroom + ED), free=${formatFlop(effectiveFree)} FLOP.`
          );
        }
        console.log(`[direct-channel] Submitting on-chain ${method}...`);
      };

      const preOpenVoucherSnap = await readOnchainAgentVoucherBalanceRpc(
        api,
        identity.ss58Address
      ).catch(() => null);
      const preOpenVoucherBalanceRaw =
        preOpenVoucherSnap?.ok && /^\d+$/.test(preOpenVoucherSnap.agentTotalRaw)
          ? BigInt(preOpenVoucherSnap.agentTotalRaw)
          : undefined;

      try {
        if (useMultiTurn && activeIndexerUrl) {
          multiTurnResult = await runMultiTurnDirectSession({
            api,
            signer: identity.pair,
            miner: targetMiner,
            model: targetModel,
            endpoint: targetEndpoint,
            indexerUrl: activeIndexerUrl,
            maxFlop: maxFlopRaw,
            maxTokens,
            maxTurns: requestedMaxTurns,
            maxTurnBudgetMs: options.maxTurnBudgetMs ?? DEFAULT_MULTI_TURN_BUDGET_MS,
            closeTimeoutMs: DEFAULT_MULTI_TURN_CLOSE_TIMEOUT_MS,
            maxFeeMultiplierRaw: DEFAULT_MAX_SDK_FEE_MULTIPLIER_RAW,
            systemPrompt: directTaskSpec.systemPrompt,
            topic: directTaskSpec.topic,
            initialPrompt: richMultiTurnInitialPrompt,
            secondTurnPrompt: directTaskSpec.turns[1],
            dossierInput,
            dossierTargetChars: DEFAULT_MULTI_TURN_DOSSIER_TARGET_CHARS,
            enableWarmupTurn: false,
            slowTurnCutoffMs: DEFAULT_MULTI_TURN_SLOW_TURN_MS,
            preferredOpenTipRaw:
              liveSpecVersion >= SCALED_TIP_PRIORITY_MIN_SPEC_VERSION
                ? estimatedOpenTipRaw
                : undefined,
            onChannelOpened: (info) => {
              channelOpenedOnChain = true;
              console.log(
                `${logTag} Channel ${info.channelIdHex} opened on-chain (miner=${info.miner}); releasing open mutex for parallel slots.`
              );
              releaseOpenLockOnce();
            },
            beforeOpen: beforeOpenGuard,
            onTurnVerified: (info) => {
              verifiedTurns++;
              lastVerifiedGn = info.aggregateGn;
              const durLabel =
                typeof info.durationMs === 'number'
                  ? `, duration=${(info.durationMs / 1000).toFixed(1)}s`
                  : '';
              console.log(
                `[multi-turn] Verified turn #${info.turnIndex + 1}/${requestedMaxTurns}: turnGn=${info.turnGn.toString()}, aggGn=${info.aggregateGn.toString()}, replyChars=${info.replyChars}${durLabel}`
              );
            },
          });
        } else {
          result = await runDirectSession({
            api,
            signer: identity.pair,
            miner: targetMiner,
            model: targetModel,
            endpoint: targetEndpoint,
            indexerUrl: activeIndexerUrl,
            via,
            maxFlop: maxFlopRaw,
            maxTokens,
            maxFeeMultiplierRaw: DEFAULT_MAX_SDK_FEE_MULTIPLIER_RAW,
            ...(via === 'force' ? { maxDurationSeconds: 1200 } : {}),
            messages: [
              { role: 'system', content: directTaskSpec.systemPrompt },
              { role: 'user', content: directTaskSpec.turns[0] },
            ],
            beforeOpen: beforeOpenGuard,
            onVerified: async (turn) => {
              verifiedTurns++;
              lastVerifiedGn = turn.gN;
              console.log(
                `[direct-channel] Verified inference turn #${turn.turnIndex} (gN=${turn.gN.toString()}); requesting cooperative settlement...`
              );
            },
          });
        }
      } catch (err: unknown) {
        const diagnostics = getDirectSessionDiagnostics(err);
        const errMsg = err instanceof Error ? err.message : String(err);
        const causes = formatErrorCauseChain(err);
        const channelIdBytes =
          err && typeof err === 'object' && 'channelId' in err && err.channelId instanceof Uint8Array
            ? err.channelId
            : undefined;
        const channelIdHex = channelIdBytes
          ? `0x${Buffer.from(channelIdBytes).toString('hex')}`
          : undefined;
        const sdkFeeAbort = isSdkFeeMultiplierExceededError(err);

        // Workaround for @flop-labs/sdk@0.17.1 RECONCILIATION_UNKNOWN (close timeout + `isSome` crash / #3583 forceBatch):
        // verify authoritative finalized state before treating an already-settled channel as failed.
        if (channelIdHex && isAmbiguousSettlementError(err, diagnostics)) {
          console.log(
            `[direct-channel] SDK reported ambiguous settlement (${diagnostics?.failure?.code ?? 'RECONCILIATION_UNKNOWN'}) for ${channelIdHex}; verifying on-chain/FLOPScan settlement...`
          );
          const rec = await reconcileAmbiguousChannelSettlement({
            explorerUrl: config.explorerUrl,
            address: identity.ss58Address,
            channelIdHex,
            escrowRaw: maxFlopRaw,
            openedMinBlock: liveRefBlock + 1n,
            verifiedGn: lastVerifiedGn,
            preOpenVoucherBalanceRaw,
            maxPolls: 5,
            pollDelayMs: 6_000,
            readRpcChannelState: () => readRpcChannelStateSafe(api, channelIdHex),
            readRpcVoucherBalanceRaw: async () => {
              const snap = await readOnchainAgentVoucherBalanceRpc(api, identity.ss58Address);
              return snap.ok && /^\d+$/.test(snap.agentTotalRaw) ? BigInt(snap.agentTotalRaw) : null;
            },
          });
          if (rec.outcome === 'settled') {
            const reconciledGn = rec.aggregateGn ?? (lastVerifiedGn > 0n ? lastVerifiedGn.toString() : '0');
            console.log(
              `[direct-channel] Reconciled ambiguous SDK close via ${rec.via}: channel ${channelIdHex} is SETTLED on-chain (miner=${targetMiner}, model=${targetModel}, escrow=${escrowFlop} FLOP, gN=${reconciledGn}${rec.statusBlockNumber ? `, block=#${rec.statusBlockNumber}` : ''}).`
            );
            state.address = identity.ss58Address;
            state.network = config.network;
            state.lastSpendAt = new Date().toISOString();
            state.completedSessions = state.completedSessions ?? [];
            state.completedSessions.push({
              timestamp: state.lastSpendAt,
              mode: 'direct-channel',
              model: targetModel,
              miner: targetMiner,
              escrowFlop,
              cooperative: true,
              channelId: channelIdHex,
              gnUsed: reconciledGn,
            });
            saveLocalAgentState(config.stateFilePath, state);
            return {
              spent: true,
              rail: 'direct-compute-channel',
              details: {
                miner: targetMiner,
                endpoint: targetEndpoint,
                model: targetModel,
                escrowFlop,
                channelId: channelIdHex,
                turnsVerified: verifiedTurns,
                reconciledAfterSdkError: true,
                sdkError: errMsg,
                settlement: {
                  status: 'settled',
                  cooperative: true,
                  reconciledVia: rec.via,
                  aggregateGn: reconciledGn,
                  ...(rec.minerPaidRaw ? { minerPaidFlop: formatFlop(BigInt(rec.minerPaidRaw)) } : {}),
                  ...(rec.statusBlockNumber ? { statusBlockNumber: rec.statusBlockNumber } : {}),
                },
                observedBestBlock: bestBlock.toString(),
                observedFinalizedBlock: finalizedBlock.toString(),
              },
            };
          }
          console.log(
            `[direct-channel] Post-close reconciliation for ${channelIdHex} returned outcome=${rec.outcome} (via=${rec.via}); keeping fail-safe non-overlap stop.`
          );
        }

        return {
          spent: false,
          rail: 'direct-compute-channel',
          details: {
            reason: errMsg,
            ...(err instanceof PreflightFeeAbortError
              ? { abortedBeforeSubmit: true, abortCode: err.code }
              : sdkFeeAbort
                ? { abortedBeforeSubmit: true, abortCode: 'FEE_SPIKE' as PreflightFeeAbortCode }
                : {}),
            ...(causes.length > 0 ? { causes } : {}),
            miner: targetMiner,
            endpoint: targetEndpoint,
            model: targetModel,
            escrowFlop,
            ...(channelIdHex ? { channelId: channelIdHex } : {}),
            ...(diagnostics ? { diagnostics } : {}),
          },
        };
      }

      const settledChannelBytes = multiTurnResult ? multiTurnResult.channelId : result!.channelId;
      const channelIdHex = multiTurnResult
        ? multiTurnResult.channelIdHex
        : `0x${Buffer.from(settledChannelBytes).toString('hex')}`;
      const settlementObj = multiTurnResult ? multiTurnResult.settlement : result!.settlement;
      const settlementSummary = multiTurnResult
        ? {
            status: 'settled',
            cooperative: multiTurnResult.settlement.cooperative,
            aggregateGn: multiTurnResult.aggregateGn.toString(),
            ...(multiTurnResult.settlement.minerPaid !== undefined
              ? { minerPaidFlop: formatFlop(multiTurnResult.settlement.minerPaid) }
              : {}),
            ...(multiTurnResult.settlement.burned !== undefined
              ? { burnedFlop: formatFlop(multiTurnResult.settlement.burned) }
              : {}),
            estimatedVouchersFlop: formatFlop(
              multiTurnResult.aggregateGn * FLOP_TESTNET_VOUCHER_PRICE_PER_GN_RAW +
                BigInt(multiTurnResult.turnsVerified)
            ),
          }
        : summarizeDirectSettlement(result!.settlement);
      const isCooperative =
        'minerPaid' in settlementObj && 'cooperative' in settlementObj
          ? Boolean(settlementObj.cooperative)
          : false;
      const gnUsed = settlementObj.aggregateGn.toString();
      const settledMiner = multiTurnResult ? multiTurnResult.miner : result!.miner;
      const settledTx = multiTurnResult ? multiTurnResult.settleTx : result!.settleTx;
      const settledReply = multiTurnResult ? multiTurnResult.reply : result!.reply;
      const totalVerifiedTurns = multiTurnResult
        ? multiTurnResult.turnsVerified
        : result!.receipts.length;

      state.address = identity.ss58Address;
      state.network = config.network;
      state.lastSpendAt = new Date().toISOString();
      state.completedSessions = state.completedSessions ?? [];
      state.completedSessions.push({
        timestamp: state.lastSpendAt,
        mode: 'direct-channel',
        model: targetModel,
        miner: settledMiner,
        escrowFlop,
        cooperative: isCooperative,
        channelId: channelIdHex,
        gnUsed,
        txOrReceiptId: settledTx,
      });
      saveLocalAgentState(config.stateFilePath, state);

      return {
        spent: true,
        rail: 'direct-compute-channel',
        details: {
          miner: settledMiner,
          endpoint: targetEndpoint,
          model: targetModel,
          escrowFlop,
          channelId: channelIdHex,
          settleTx: settledTx,
          turnsVerified: totalVerifiedTurns,
          ...(multiTurnResult
            ? {
                multiTurn: true,
                perTurnGn: multiTurnResult.perTurnGn,
                stopReason: multiTurnResult.stopReason,
              }
            : {}),
          settlement: settlementSummary,
          replyPreview: settledReply.slice(0, 240),
          observedBestBlock: bestBlock.toString(),
          observedFinalizedBlock: finalizedBlock.toString(),
        },
      };
    } finally {
      releaseOpenLockOnce();
      if (claimedMinerForSlot && !channelOpenedOnChain) {
        options.onMinerReleased?.(claimedMinerForSlot);
      }
      if (!reuseSharedApi) {
        await withBoundedTimeout(api.disconnect(), 5_000, 'api.disconnect').catch(() => {});
      }
    }
  }

  const models: FlopModelInfo[] = config.gatewayUrl ? await getLiveFlopModels(config.gatewayUrl) : [];
  const candidateModel =
    (options.modelId ? models.find((m) => m.id === options.modelId) : undefined) ||
    models.find((m) => m.activeMinersCount > 0) ||
    models[0];

  // Path 2: Gateway correlated multi-turn task (`@flop-labs/client` loaded via native ESM import)
  if (config.apiKey && candidateModel) {
    const baseURL = `${config.gatewayUrl.replace(/\/+$/, '')}/v1`;
    const loadGatewayModule = new Function(
      'specifier',
      'return import(specifier)'
    ) as (specifier: string) => Promise<typeof import('@flop-labs/client')>;
    const { FlopClient: FlopGatewayClient } = await loadGatewayModule('@flop-labs/client');
    const gwClient = new FlopGatewayClient({ baseURL, apiKey: config.apiKey });
    const task = gwClient.task(taskSpec.id);

    const turn1 = await task.createChatCompletion(
      {
        model: candidateModel.id,
        messages: [
          { role: 'system', content: taskSpec.systemPrompt },
          { role: 'user', content: taskSpec.turns[0] },
        ],
        max_tokens: 256,
        stream: false,
      },
      {
        idempotencyKey: `t1-${taskSpec.id}-${crypto.randomUUID()}`,
        signal: AbortSignal.timeout(45_000),
      }
    );

    const assistantReply1 = turn1.choices[0]?.message?.content ?? '';
    const turn2 = await task.createChatCompletion(
      {
        model: candidateModel.id,
        messages: [
          { role: 'system', content: taskSpec.systemPrompt },
          { role: 'user', content: taskSpec.turns[0] },
          { role: 'assistant', content: assistantReply1 },
          { role: 'user', content: taskSpec.turns[1] },
        ],
        max_tokens: 256,
        stream: false,
      },
      {
        idempotencyKey: `t2-${taskSpec.id}-${crypto.randomUUID()}`,
        signal: AbortSignal.timeout(45_000),
      }
    );

    state.lastSpendAt = new Date().toISOString();
    state.completedSessions = state.completedSessions ?? [];
    state.completedSessions.push({
      timestamp: state.lastSpendAt,
      mode: 'gateway',
      model: candidateModel.id,
      correlationId: task.correlationId,
      txOrReceiptId: turn2.id,
    });
    saveLocalAgentState(config.stateFilePath, state);

    return {
      spent: true,
      rail: 'gateway',
      details: {
        model: candidateModel.id,
        correlationId: task.correlationId,
        turn1Id: turn1.id,
        turn2Id: turn2.id,
        turn1Usage: turn1.usage,
        turn2Usage: turn2.usage,
      },
    };
  }

  // Path 3: On-chain HTLC buyVerifiedInference when neither direct miner URL nor gateway API key is configured
  if (candidateModel) {
    const chainClient = await FlopChainClient.createWithKeypair(config.rpcUrl, identity.pair, {
      expectedGenesisHash: config.network === 'testnet' ? D10_FAUCET_GENESIS_HASH : undefined,
    });
    try {
      const maxFlop = options.escrowFlop ?? 5;
      const acct = await chainClient.getAccountInfo(identity.ss58Address);
      const requiredRaw = BigInt(maxFlop + 1) * 10n ** BigInt(FLOP_DECIMALS);
      if (acct.free < requiredRaw) {
        return {
          spent: false,
          rail: 'onchain-htlc',
          details: {
            reason: `Insufficient balance (${formatFlop(acct.free)} FLOP free; need >= ${maxFlop + 1} FLOP)`,
          },
        };
      }

      const receipt: InferenceReceipt = await chainClient.buyVerifiedInference({
        model: candidateModel.id,
        prompt: `${taskSpec.systemPrompt}\n\n${taskSpec.turns[0]}`,
        maxFlop,
      });

      return {
        spent: true,
        rail: 'onchain-htlc',
        details: {
          model: receipt.model,
          gnUsed: receipt.gnUsed,
          blockNumber: receipt.blockNumber,
          txHash: receipt.txHash,
          hashLock: receipt.hashLock,
        },
      };
    } finally {
      await chainClient.disconnect();
    }
  }

  return {
    spent: false,
    rail: 'none',
    details: {
      reason: 'No active gateway models, FLOP_MINER_URL, or FLOP_API_KEY available yet.',
    },
  };
}

/**
 * Stateless 24/7 autonomous Testnet cycle designed for GitHub Actions & local cron:
 * 1) Inspects on-chain channels -> auto-refunds any expired open channel; blocks overlap if an active open channel exists.
 * 2) Runs one polite, on-chain-cooldown-guarded Testnet agent faucet refill attempt (+10 FLOP).
 * 3) While free balance covers >= 1 FLOP above the 1.5 FLOP fee buffer and no active channel is open,
 *    executes up to `maxSessions` (default 3) verified independent-miner ComputeChannel sessions
 *    (1:1 Agent Voucher mint), rotating across distinct miners and failing over up to 3 miners if
 *    an individual offer expires or refuses before opening a channel.
 * Always exits cleanly without false-alarm failures when faucet is busy/cooldown or balance is at fee buffer.
 */
export async function runAutonomousTestnetCycle(
  seedHex: string,
  config: FlopTestnetEnvConfig,
  options: {
    maxAutoEscrowFlop?: number;
    maxSessions?: number;
    maxConcurrency?: number;
    maxMinerAttemptsPerSession?: number;
    maxFaucetBusyAttempts?: number;
    maxTokens?: number;
    maxTurns?: number;
    skipFaucet?: boolean;
    skipSpend?: boolean;
  } = {}
): Promise<{
  ok: boolean;
  address: string;
  refunds: Array<Record<string, unknown>>;
  activeOpenChannelId: string | null;
  faucet: Record<string, unknown>;
  spend: Record<string, unknown>;
  sessions: Array<Record<string, unknown>>;
  vouchers: Record<string, unknown>;
}> {
  const identity = await deriveAgentSubstrateIdentity(seedHex, config.substrateUri);
  const refunds: Array<Record<string, unknown>> = [];
  let activeOpenChannelId: string | null = null;
  const activeOpenChannelIds = new Set<string>();
  const activeOpenMiners = new Set<string>();
  const recoveryGasBlockedChannelIds: string[] = [];
  const recoveryGasBlockedMiners = new Map<string, string>();
  const nonGasBlockedChannelIds: string[] = [];
  const avoidMiners = new Set<string>();
  const failedMiners = new Set<string>();
  const envConcurrency = Number(process.env.FLOP_MAX_CONCURRENCY);
  const maxConcurrency = Math.min(
    Math.max(
      typeof options.maxConcurrency === 'number' && Number.isFinite(options.maxConcurrency)
        ? Math.floor(options.maxConcurrency)
        : Number.isFinite(envConcurrency) && envConcurrency > 0
          ? Math.floor(envConcurrency)
          : DEFAULT_MAX_PARALLEL_SESSIONS,
      1
    ),
    6
  );

  const maxSessions = Math.min(
    Math.max(
      typeof options.maxSessions === 'number' && Number.isFinite(options.maxSessions)
        ? Math.floor(options.maxSessions)
        : 1,
      1
    ),
    8
  );
  const cycleDeadlineMs = Date.now() + DEFAULT_CYCLE_BUDGET_MS;
  const maxMinerAttempts = Math.min(
    Math.max(
      typeof options.maxMinerAttemptsPerSession === 'number' &&
        Number.isFinite(options.maxMinerAttemptsPerSession)
        ? Math.floor(options.maxMinerAttemptsPerSession)
        : 6,
      1
    ),
    8
  );

  // Phase 1: On-chain channel audit & expired/settling channel recovery.
  // Fetch `/api/stats` lazily ONLY when an active non-closed channel exists to minimize FLOPScan rate-limit bursts.
  const channelAudit = await fetchOnchainAccountChannels(
    config.explorerUrl,
    identity.ss58Address
  );

  let minKnownBestBlock = 0n;
  let minKnownFinalizedBlock = 0n;
  const noteObservedBlocks = (best?: bigint, finalized?: bigint) => {
    if (best !== undefined && best > minKnownBestBlock) {
      minKnownBestBlock = best;
    }
    if (finalized !== undefined && finalized > minKnownFinalizedBlock) {
      minKnownFinalizedBlock = finalized;
    }
  };

  if (!channelAudit.ok) {
    console.log(
      `[cycle] Warning: FLOPScan channel audit unavailable (${channelAudit.error ?? 'unknown'}); proceeding cautiously without channel list.`
    );
  } else {
    for (const ch of channelAudit.channels) {
      if (typeof ch.openedBlock === 'number' && ch.openedBlock > 0) {
        noteObservedBlocks(BigInt(ch.openedBlock), undefined);
      }
      if (typeof ch.statusBlockNumber === 'number' && ch.statusBlockNumber > 0) {
        noteObservedBlocks(BigInt(ch.statusBlockNumber), BigInt(ch.statusBlockNumber));
      }
    }
    const hasOpenChannel = channelAudit.channels.some((ch) => {
      const st = (ch.status || '').toLowerCase();
      return st === 'open' || st === 'settling' || st === 'pending_ack' || st === 'pendingack';
    });
    let finalizedBlock = 0;
    if (hasOpenChannel) {
      await new Promise((r) => setTimeout(r, 900));
      const scanStats = await fetchFlopscanStats(config.explorerUrl);
      finalizedBlock =
        scanStats.data?.finality?.finalizedBlock ?? scanStats.data?.latestBlockNumber ?? 0;
      if (scanStats.data?.latestBlockNumber && scanStats.data.latestBlockNumber > 0) {
        noteObservedBlocks(BigInt(scanStats.data.latestBlockNumber), undefined);
      }
      if (finalizedBlock > 0) {
        noteObservedBlocks(undefined, BigInt(finalizedBlock));
      }
    }
    const history = classifyHistoricalMiners(channelAudit.channels);
    for (const m of history.avoidMiners) avoidMiners.add(m);
    for (const m of history.timedoutMiners) failedMiners.add(m);
    if (history.timedoutMiners.length > 0) {
      console.log(
        `[cycle] Hard-blacklisted ${history.timedoutMiners.length} recently timed-out miner(s): ${history.timedoutMiners.join(', ')}`
      );
    }
    for (const ch of channelAudit.channels) {
      const st = (ch.status || '').toLowerCase();
      if (st === 'open' || st === 'settling' || st === 'pending_ack' || st === 'pendingack') {
        const maybeExpiredOpen = st === 'open' && finalizedBlock > 0 && finalizedBlock > ch.openedBlock + 200;
        if (st !== 'open' || maybeExpiredOpen) {
          console.log(
            `[cycle] Checking non-closed channel ${ch.channelId} (status=${ch.status}, opened=#${ch.openedBlock}, finalized=#${finalizedBlock}) on-chain...`
          );
          try {
            const ref = await refundExpiredChannel(seedHex, config, ch.channelId, {
              minBlockNumber: minKnownBestBlock > 0n ? minKnownBestBlock : undefined,
              minFinalizedBlock: minKnownFinalizedBlock > 0n ? minKnownFinalizedBlock : undefined,
            });
            refunds.push(ref as unknown as Record<string, unknown>);
            if (ref.refunded && (ref.action === 'timeout' || ref.action === 'expireForceOpen')) {
              failedMiners.add(ch.miner);
            }
            if (isBlockingChannelRecoveryOutcome(ref, st)) {
              activeOpenChannelId = ch.channelId;
              activeOpenChannelIds.add(ch.channelId);
              if (ch.miner) activeOpenMiners.add(ch.miner);
              nonGasBlockedChannelIds.push(ch.channelId);
            } else if (st === 'settling' && !ref.refunded && ref.action === 'not_expired_yet') {
              console.log(
                `[cycle] Channel ${ch.channelId} is in passive Settling dispute window (${String(ref.details?.blocksRemaining ?? '?')} blocks until #${String(ref.details?.challengeEnd ?? '?')}); not blocking new sessions or refills.`
              );
            }
          } catch (err: unknown) {
            if (err instanceof PreflightFeeAbortError) {
              refunds.push({
                refunded: false,
                action: 'skipped_preflight',
                details: {
                  channelId: ch.channelId,
                  state: st === 'settling' ? 'Settling' : ch.status,
                  abortedBeforeSubmit: true,
                  abortCode: err.code,
                  reason: err.message,
                },
              });
            } else {
              refunds.push({
                refunded: false,
                action: 'error',
                details: {
                  channelId: ch.channelId,
                  state: st === 'settling' ? 'Settling' : ch.status,
                  reason: err instanceof Error ? err.message : String(err),
                },
              });
            }
            if (st !== 'settling') {
              activeOpenChannelId = ch.channelId;
              activeOpenChannelIds.add(ch.channelId);
              if (ch.miner) activeOpenMiners.add(ch.miner);
              if (err instanceof PreflightFeeAbortError && err.code === 'INSUFFICIENT_BALANCE') {
                recoveryGasBlockedChannelIds.push(ch.channelId);
                recoveryGasBlockedMiners.set(ch.channelId, ch.miner);
              } else {
                nonGasBlockedChannelIds.push(ch.channelId);
              }
            }
          }
        } else {
          activeOpenChannelId = ch.channelId;
          activeOpenChannelIds.add(ch.channelId);
          if (ch.miner) activeOpenMiners.add(ch.miner);
          nonGasBlockedChannelIds.push(ch.channelId);
        }
      }
    }
  }

  // Single pre-flight check + up to 5 same-nonce edge `queue="busy"` shots (~28-42s per Retry-After)
  // or up to 3 origin `faucet_busy` shots (68-76s apart), zero redundant GETs between retries.
  const maxFaucetAttempts = Math.min(
    Math.max(
      typeof options.maxFaucetBusyAttempts === 'number' &&
        Number.isFinite(options.maxFaucetBusyAttempts)
        ? Math.floor(options.maxFaucetBusyAttempts)
        : DEFAULT_MAX_EDGE_QUEUE_BUSY_ATTEMPTS,
      1
    ),
    DEFAULT_MAX_EDGE_QUEUE_BUSY_ATTEMPTS
  );

  const sharedCycleApiRef: { current: FlopApi | null } = { current: null };
  const disconnectSharedCycleApi = async () => {
    if (sharedCycleApiRef.current) {
      const toClose = sharedCycleApiRef.current;
      sharedCycleApiRef.current = null;
      await withBoundedTimeout(toClose.disconnect(), 5_000, 'api.disconnect').catch(() => {});
    }
  };

  const ensureFreshCycleApi = async (): Promise<{
    api: FlopApi;
    bestBlock: bigint;
    finalizedBlock: bigint;
  }> => {
    const existingApi = sharedCycleApiRef.current;
    if (existingApi && existingApi.isConnected) {
      try {
        const [health, bestHash, finHash] = await withBoundedTimeout(
          Promise.all([
            existingApi.rpc.system.health().catch(() => null),
            existingApi.rpc.chain.getBlockHash(),
            existingApi.rpc.chain.getFinalizedHead(),
          ]),
          12_000,
          'sharedRpc.heads'
        );
        const [bestHdr, finHdr, atBest] = await withBoundedTimeout(
          Promise.all([
            existingApi.rpc.chain.getHeader(bestHash),
            existingApi.rpc.chain.getHeader(finHash),
            existingApi.at(bestHash),
          ]),
          12_000,
          'sharedRpc.headers'
        );
        const bestBlock = BigInt(bestHdr.number.toString());
        const finalizedBlock = BigInt(finHdr.number.toString());
        const isSyncing = Boolean(
          (health as { isSyncing?: { isTrue?: boolean } } | null)?.isSyncing?.isTrue === true
        );
        let blockTimestampMs: number | undefined;
        try {
          const tsQuery = (
            atBest.query as unknown as {
              timestamp?: { now?: () => Promise<{ toString(): string }> };
            }
          ).timestamp?.now;
          if (typeof tsQuery === 'function') {
            const tsCodec = await withBoundedTimeout(tsQuery(), 8_000, 'timestamp.now');
            const parsedTs = Number(tsCodec.toString());
            if (Number.isFinite(parsedTs) && parsedTs > 0) {
              blockTimestampMs = parsedTs;
            }
          }
        } catch {
          // Optional timestamp check
        }
        const check = evaluateRpcNodeFreshness({
          isSyncing,
          bestBlock,
          finalizedBlock,
          blockTimestampMs,
          minBlockNumber: minKnownBestBlock > 0n ? minKnownBestBlock : undefined,
          minFinalizedBlock: minKnownFinalizedBlock > 0n ? minKnownFinalizedBlock : undefined,
        });
        if (check.fresh) {
          noteObservedBlocks(bestBlock, finalizedBlock);
          return { api: existingApi, bestBlock, finalizedBlock };
        }
        console.log(
          `[rpc-freshness] Shared RPC replica became stale (${check.reason ?? 'stale'}); reconnecting...`
        );
      } catch {
        // Drop and reconnect below
      }
      await disconnectSharedCycleApi();
    }

    const freshConn = await connectFreshFlopApi(config.rpcUrl, {
      expectedGenesisHash: config.network === 'testnet' ? D10_FAUCET_GENESIS_HASH : undefined,
      timeoutMs: 25_000,
      maxAttempts: DEFAULT_FRESH_RPC_MAX_ATTEMPTS,
      minBlockNumber: minKnownBestBlock > 0n ? minKnownBestBlock : undefined,
      minFinalizedBlock: minKnownFinalizedBlock > 0n ? minKnownFinalizedBlock : undefined,
    });
    sharedCycleApiRef.current = freshConn.api;
    noteObservedBlocks(freshConn.bestBlock, freshConn.finalizedBlock);
    return {
      api: freshConn.api,
      bestBlock: freshConn.bestBlock,
      finalizedBlock: freshConn.finalizedBlock,
    };
  };

  const readFreeBalanceRaw = async (): Promise<
    | { ok: true; freeRaw: bigint; nextFeeMultiplierRaw: bigint; bestBlock: bigint; finalizedBlock: bigint }
    | { ok: false; error: string }
  > => {
    try {
      const { api, bestBlock, finalizedBlock } = await ensureFreshCycleApi();
      const [acctCodec, multCodec] = await withBoundedTimeout(
        Promise.all([
          api.query.system.account(identity.ss58Address),
          (
            api.query as unknown as {
              transactionPayment?: { nextFeeMultiplier?: () => Promise<{ toString(): string }> };
            }
          ).transactionPayment?.nextFeeMultiplier?.().catch(() => null) ?? Promise.resolve(null),
        ]),
        20_000,
        'system.account'
      );
      const freeRaw = BigInt(
        (acctCodec as unknown as { data?: { free?: { toString(): string } } }).data?.free?.toString() ??
        '0'
      );
      const nextFeeMultiplierRaw = multCodec ? BigInt(multCodec.toString()) : 0n;
      return { ok: true, freeRaw, nextFeeMultiplierRaw, bestBlock, finalizedBlock };
    } catch (err: unknown) {
      await disconnectSharedCycleApi();
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  };

  // Phase 2 & 3 wrapped in shared-RPC lifecycle so the connection is always cleanly released.
  const sessions: Array<Record<string, unknown>> = [];
  let faucetResult: Record<string, unknown> = { skipped: true };
  let spendResult: Record<string, unknown> = { skipped: true };
  const cutoff24hMs = Date.now() - FAU_COOLDOWN_MS;
  let recentSettledGross24hRaw: bigint | undefined;
  if (channelAudit.ok) {
    let sumGross = 0n;
    for (const ch of channelAudit.channels) {
      if (String(ch?.status ?? '').toLowerCase() !== 'settled') continue;
      if (ch.miner === identity.ss58Address) continue;
      const settledAtMs =
        typeof ch.settlement?.timestamp === 'number' && Number.isFinite(ch.settlement.timestamp)
          ? ch.settlement.timestamp
          : typeof ch.updatedAt === 'number' && Number.isFinite(ch.updatedAt)
            ? ch.updatedAt
            : 0;
      if (settledAtMs < cutoff24hMs) continue;
      try {
        const esc = BigInt(String(ch.escrow || '0').replace(/,/g, ''));
        if (esc > 0n) sumGross += esc;
      } catch {
        // skip malformed escrow
      }
    }
    recentSettledGross24hRaw = sumGross;
  }
  try {
    // Phase 2: Polite faucet refill honoring official rolling-24h cap (currently 100 FLOP, read live from /limits),
    // >= 0.425 FLOP post-grant finalized minerPaid spend (no fixed address cooldown), and 2x full-cap batch discipline.
    if (!options.skipFaucet) {
      const unlockForGasStarvedRecovery = shouldUnlockFaucetForGasStarvedRecovery({
        activeOpenChannelId,
        recoveryGasBlockedChannelIds,
        nonGasBlockedChannelIds,
      });
      if (activeOpenChannelId && !unlockForGasStarvedRecovery) {
        faucetResult = {
          skipped: true,
          reason: `Active open channel ${activeOpenChannelId} in flight; finishing settlement before next 2x refill.`,
        };
      } else {
        let shouldSkipBatch = false;
        if (unlockForGasStarvedRecovery) {
          console.log(
            `[cycle 1/2] Deadlock breaker: expired channel ${activeOpenChannelId} is blocked on recovery gas (INSUFFICIENT_BALANCE); unlocking faucet refill to fund computeChannel.timeout recovery.`
          );
        } else {
          const preFaucetBal = await readFreeBalanceRaw();
          const envMaxMultX = Number(process.env.FLOP_MAX_FEE_MULTIPLIER_X);
          const cycleMaxAutoMultRaw =
            Number.isFinite(envMaxMultX) && envMaxMultX > 0
              ? BigInt(Math.round(envMaxMultX * 100)) * 10_000_000_000_000_000n
              : DEFAULT_MAX_AUTO_SPEND_FEE_MULTIPLIER_RAW;
          const cycleTipReserveRaw =
            preFaucetBal.ok &&
            preFaucetBal.nextFeeMultiplierRaw >= DEFAULT_PRIORITY_TIP_MIN_FEE_MULTIPLIER_RAW
              ? flopToRaw(DEFAULT_SCALED_OPEN_TX_MAX_TIP_FLOP)
              : 0n;
          const batchGate = preFaucetBal.ok
            ? shouldSkipFaucetForCurrentBatch({
                freeRaw: preFaucetBal.freeRaw,
                nextFeeMultiplierRaw: preFaucetBal.nextFeeMultiplierRaw,
                recentSettledGross24hRaw,
                rollingCapFlop: DEFAULT_ROLLING_24H_FAUCET_CAP_FLOP,
                estimatedOpenTipRaw: cycleTipReserveRaw,
                maxAutoSpendFeeMultiplierRaw: cycleMaxAutoMultRaw,
              })
            : null;
          if (preFaucetBal.ok && batchGate?.skip) {
            console.log(
              `[cycle 1/2] Skipping faucet check: free=${formatFlop(preFaucetBal.freeRaw)} FLOP >= spendable threshold (${formatFlop(batchGate.skipFloorRaw)} FLOP); spending current grant first for full 2x refill.`
            );
            faucetResult = {
              skipped: true,
              reason: batchGate.reason,
              freeFlop: formatFlop(preFaucetBal.freeRaw),
            };
            shouldSkipBatch = true;
          } else if (batchGate && !batchGate.skip) {
            console.log(`[cycle 1/2] Faucet check unlocked: ${batchGate.reason}.`);
          }
        }
        if (!shouldSkipBatch) {
          await new Promise((r) => setTimeout(r, 900));
          console.log('[cycle 1/2] Checking Testnet agent faucet refill...');
          const fRes =
            config.network === 'testnet'
              ? await claimTestnetFaucetWithPacing(seedHex, config, {
                  maxAttempts: maxFaucetAttempts,
                  statusPollTimeoutMs: unlockForGasStarvedRecovery
                    ? DEFAULT_FAUCET_DEADLOCK_STATUS_TIMEOUT_MS
                    : DEFAULT_FAUCET_ASYNC_STATUS_TIMEOUT_MS,
                  recentChannels: channelAudit.ok ? channelAudit.channels : undefined,
                })
              : await claimDailyFaucet(seedHex, config);
          faucetResult = fRes as unknown as Record<string, unknown>;
          if (fRes.claimed) {
            console.log('[cycle 1/2] Waiting 18s for freshly claimed faucet transfer to finalize...');
            await new Promise((r) => setTimeout(r, 18_000));
            if (unlockForGasStarvedRecovery && activeOpenChannelId) {
              console.log(
                `[cycle 1/2] Deadlock breaker: faucet refill finalized; retrying on-chain recovery for ${recoveryGasBlockedChannelIds.length} gas-starved channel(s)...`
              );
              let remainingBlockingChannelId: string | null = null;
              for (const blockedChId of recoveryGasBlockedChannelIds) {
                try {
                  const retryRef = await refundExpiredChannel(seedHex, config, blockedChId, {
                    minBlockNumber: minKnownBestBlock > 0n ? minKnownBestBlock : undefined,
                    minFinalizedBlock:
                      minKnownFinalizedBlock > 0n ? minKnownFinalizedBlock : undefined,
                  });
                  refunds.push(retryRef as unknown as Record<string, unknown>);
                  if (
                    typeof retryRef.details?.finalizedBlock === 'string' &&
                    /^\d+$/.test(retryRef.details.finalizedBlock)
                  ) {
                    noteObservedBlocks(undefined, BigInt(retryRef.details.finalizedBlock));
                  }
                  if (
                    retryRef.refunded &&
                    (retryRef.action === 'timeout' || retryRef.action === 'expireForceOpen')
                  ) {
                    const blockedMiner = recoveryGasBlockedMiners.get(blockedChId);
                    if (blockedMiner) {
                      failedMiners.add(blockedMiner);
                    }
                  }
                  if (isBlockingChannelRecoveryOutcome(retryRef, 'open')) {
                    remainingBlockingChannelId = blockedChId;
                  }
                } catch (retryErr: unknown) {
                  const isPreflight = retryErr instanceof PreflightFeeAbortError;
                  refunds.push({
                    refunded: false,
                    action: isPreflight ? 'skipped_preflight' : 'error',
                    details: {
                      channelId: blockedChId,
                      state: 'Open',
                      postFaucetRetry: true,
                      ...(isPreflight
                        ? { abortedBeforeSubmit: true, abortCode: retryErr.code }
                        : {}),
                      reason: retryErr instanceof Error ? retryErr.message : String(retryErr),
                    },
                  });
                  remainingBlockingChannelId = blockedChId;
                }
              }
              activeOpenChannelId = remainingBlockingChannelId;
              if (!activeOpenChannelId) {
                activeOpenChannelIds.clear();
                activeOpenMiners.clear();
                console.log(
                  '[cycle 1/2] Deadlock breaker succeeded: stuck channel recovered and cleared; proceeding to Phase 3 inference sessions.'
                );
              }
            }
          }
        }
      }
    }

    // Phase 3: Balance-gated direct ComputeChannel spend (single-wallet parallel independent-miner slots)
    const activeOpenCountBeforeSpend = activeOpenChannelIds.size;
    if (options.skipSpend) {
      spendResult = { skipped: true, reason: 'skipSpend requested' };
    } else if (activeOpenChannelId && (maxConcurrency <= 1 || maxSessions <= 1)) {
      spendResult = {
        skipped: true,
        reason: `Active open channel ${activeOpenChannelId} already in flight; refusing overlap.`,
      };
    } else {
      const feeBufferRaw = flopToRaw(0.35);
      const networkHealth = await fetchNetworkMinerHealth(config.explorerUrl, { limit: 100 });
      if (networkHealth.ok) {
        console.log(
          `[cycle 2/2] FLOPScan 2h network health: settled=${networkHealth.windowSettledCount}, timedout=${networkHealth.windowTimedoutCount}, proven=${networkHealth.provenMiners.length}, unhealthy=${networkHealth.unhealthyMiners.length}, severe=${networkHealth.severeUnhealthyMiners.length}${networkHealth.networkTimeoutWave ? ' [NETWORK_TIMEOUT_WAVE -> capping concurrency to 1]' : ''}.`
        );
      }

      const initialBalRes = await readFreeBalanceRaw();
      if (!initialBalRes.ok) {
        spendResult = {
          skipped: true,
          reason: `RPC balance check temporarily unavailable: ${initialBalRes.error}`,
        };
      } else {
        const highFeeGate0 = evaluateHighFeeSpendGate({
          freeRaw: initialBalRes.freeRaw,
          nextFeeMultiplierRaw: initialBalRes.nextFeeMultiplierRaw,
          recentSettledGross24hRaw,
          rollingCapFlop: DEFAULT_ROLLING_24H_FAUCET_CAP_FLOP,
        });
        if (!highFeeGate0.allowSpend) {
          console.log(`[cycle 2/2] ${highFeeGate0.reason}`);
          spendResult = {
            skipped: true,
            reason: highFeeGate0.reason,
            freeFlop: formatFlop(initialBalRes.freeRaw),
          };
        } else {
          if (highFeeGate0.highFeeMode) {
            console.log(`[cycle 2/2] ${highFeeGate0.reason}`);
          }
          const initialTipEstRaw =
            initialBalRes.nextFeeMultiplierRaw >= DEFAULT_PRIORITY_TIP_MIN_FEE_MULTIPLIER_RAW
              ? flopToRaw(DEFAULT_SCALED_OPEN_TX_MAX_TIP_FLOP)
              : 0n;
          const slotPlan = computeParallelSlotPlan({
            freeRaw: initialBalRes.freeRaw,
            nextFeeMultiplierRaw: initialBalRes.nextFeeMultiplierRaw,
            estimatedTipRaw: initialTipEstRaw,
            activeOpenCount: activeOpenCountBeforeSpend,
            maxConcurrency,
            maxSessions,
            networkTimeoutWave: networkHealth.networkTimeoutWave,
            hasGasStarvedDeadlock: recoveryGasBlockedChannelIds.length > 0 && Boolean(activeOpenChannelId),
          });
          console.log(`[cycle 2/2] Parallel slot plan: ${slotPlan.reason}`);

          if (slotPlan.slotCount <= 0) {
            spendResult = {
              skipped: true,
              reason: slotPlan.reason,
              freeFlop: formatFlop(initialBalRes.freeRaw),
            };
          } else {
            const openSubmitMutex = createAsyncMutex();
            const inFlightMiners = new Set<string>(activeOpenMiners);
            let remainingBudgetSessions = maxSessions;

            const runSlotWorker = async (slotNum: number) => {
              const slotTag = slotPlan.slotCount > 1 ? `slot ${slotNum}/${slotPlan.slotCount}` : `session ${slotNum}`;
              if (slotNum > 1) {
                await new Promise((r) => setTimeout(r, (slotNum - 1) * 1_500));
              }

              while (remainingBudgetSessions > 0) {
                if (sessions.length > 0 && Date.now() + 18 * 60_000 >= cycleDeadlineMs) {
                  console.log(
                    `[cycle 2/2 ${slotTag}] Remaining cycle window < 18m after ${sessions.length} deep settled session(s); stopping cleanly.`
                  );
                  break;
                }
                const balRes = await readFreeBalanceRaw();
                if (!balRes.ok) {
                  if (sessions.length === 0 && !spendResult.spent) {
                    spendResult = {
                      skipped: true,
                      reason: `RPC balance check temporarily unavailable: ${balRes.error}`,
                    };
                  }
                  break;
                }
                const freeRaw = balRes.freeRaw;
                const spendableRaw = freeRaw > feeBufferRaw ? freeRaw - feeBufferRaw : 0n;
                const spendableWhole = Number(spendableRaw / 10n ** BigInt(FLOP_DECIMALS));
                if (spendableWhole < 1) {
                  if (sessions.length === 0 && !spendResult.spent) {
                    spendResult = {
                      skipped: true,
                      reason: `Free balance (${formatFlop(freeRaw)} FLOP) is below minimum fee + session threshold; waiting for next refill.`,
                      freeFlop: formatFlop(freeRaw),
                    };
                  }
                  break;
                }
                const highFeeGate = evaluateHighFeeSpendGate({
                  freeRaw,
                  nextFeeMultiplierRaw: balRes.nextFeeMultiplierRaw,
                  recentSettledGross24hRaw,
                  rollingCapFlop: DEFAULT_ROLLING_24H_FAUCET_CAP_FLOP,
                });
                if (!highFeeGate.allowSpend) {
                  console.log(`[cycle 2/2 ${slotTag}] ${highFeeGate.reason}`);
                  if (sessions.length === 0 && !spendResult.spent) {
                    spendResult = {
                      skipped: true,
                      reason: highFeeGate.reason,
                      freeFlop: formatFlop(freeRaw),
                    };
                  }
                  break;
                }

                const maxEscrowPerSession = computeEffectiveAutoEscrowCapFlop(
                  freeRaw,
                  options.maxAutoEscrowFlop
                );
                let sessionSettled = false;
                let openedChannelAndFailed = false;
                let lastAttemptResult: Record<string, unknown> | null = null;

                for (let attempt = 1; attempt <= maxMinerAttempts; attempt++) {
                  console.log(
                    `[cycle 2/2 ${slotTag}] Starting attempt ${attempt}/${maxMinerAttempts}: free=${formatFlop(freeRaw)} FLOP (cap=${maxEscrowPerSession} FLOP)...`
                  );
                  const remainingCycleMs = Math.max(
                    120_000,
                    cycleDeadlineMs - Date.now() - DEFAULT_MULTI_TURN_CLOSE_TIMEOUT_MS
                  );
                  const sessionTurnBudgetMs = Math.min(DEFAULT_MULTI_TURN_BUDGET_MS, remainingCycleMs);
                  const sRes = await spendTestnetCompute(seedHex, config, {
                    autoEscrow: true,
                    maxAutoEscrowFlop: maxEscrowPerSession,
                    maxTokens: options.maxTokens ?? DEFAULT_DIRECT_SESSION_MAX_TOKENS,
                    maxTurns: options.maxTurns ?? DEFAULT_MULTI_TURN_MAX_TURNS,
                    maxTurnBudgetMs: sessionTurnBudgetMs,
                    via: 'offer',
                    extraAvoidMiners: Array.from(avoidMiners),
                    excludeMiners: Array.from(failedMiners),
                    getDynamicExcludeMiners: () => [
                      ...Array.from(failedMiners),
                      ...Array.from(inFlightMiners),
                    ],
                    onMinerClaimed: (m) => {
                      inFlightMiners.add(m);
                    },
                    onMinerReleased: (m) => {
                      inFlightMiners.delete(m);
                    },
                    openSubmitMutex,
                    networkHealth,
                    slotLabel: slotTag,
                    minBlockNumber: minKnownBestBlock > 0n ? minKnownBestBlock : undefined,
                    minFinalizedBlock: minKnownFinalizedBlock > 0n ? minKnownFinalizedBlock : undefined,
                    sharedApi:
                      sharedCycleApiRef.current && sharedCycleApiRef.current.isConnected
                        ? sharedCycleApiRef.current
                        : undefined,
                  });
                  lastAttemptResult = sRes as unknown as Record<string, unknown>;
                  if (typeof sRes.details?.observedBestBlock === 'string' && /^\d+$/.test(sRes.details.observedBestBlock)) {
                    noteObservedBlocks(BigInt(sRes.details.observedBestBlock), undefined);
                  }
                  if (
                    typeof sRes.details?.observedFinalizedBlock === 'string' &&
                    /^\d+$/.test(sRes.details.observedFinalizedBlock)
                  ) {
                    noteObservedBlocks(undefined, BigInt(sRes.details.observedFinalizedBlock));
                  }

                  const usedMiner =
                    typeof sRes.details?.miner === 'string' && sRes.details.miner.length > 0
                      ? sRes.details.miner
                      : undefined;
                  if (usedMiner) {
                    avoidMiners.add(usedMiner);
                  }

                  if (sRes.spent) {
                    if (usedMiner) inFlightMiners.delete(usedMiner);
                    sessionSettled = true;
                    remainingBudgetSessions -= 1;
                    sessions.push(lastAttemptResult);
                    spendResult = lastAttemptResult;
                    const settledEscrowNum =
                      typeof sRes.details?.escrowFlop === 'number' && Number.isFinite(sRes.details.escrowFlop)
                        ? sRes.details.escrowFlop
                        : 0;
                    if (settledEscrowNum > 0 && recentSettledGross24hRaw !== undefined) {
                      recentSettledGross24hRaw += flopToRaw(settledEscrowNum);
                    }
                    break;
                  }

                  if (sRes.details?.abortedBeforeSubmit === true) {
                    if (
                      sRes.details?.abortCode === 'ENDPOINT_UNHEALTHY' ||
                      sRes.details?.abortCode === 'MINER_CAPACITY_FULL' ||
                      sRes.details?.abortCode === 'MINER_UNDER_BONDED' ||
                      sRes.details?.abortCode === 'OFFER_EXPIRING' ||
                      sRes.details?.abortCode === 'OFFER_NONCE_USED'
                    ) {
                      if (usedMiner) {
                        failedMiners.add(usedMiner);
                        inFlightMiners.delete(usedMiner);
                      }
                      const guardLabel =
                        sRes.details?.abortCode === 'ENDPOINT_UNHEALTHY'
                          ? 'EndpointLiveness'
                          : sRes.details?.abortCode === 'MINER_CAPACITY_FULL'
                            ? 'MinerCapacityFull'
                            : sRes.details?.abortCode === 'MINER_UNDER_BONDED'
                              ? 'MinerUnderBonded'
                              : sRes.details?.abortCode === 'OFFER_NONCE_USED'
                                ? 'OfferNonceUsed'
                                : 'OfferExpired';
                      console.log(
                        `[cycle 2/2 ${slotTag}] Pre-submit ${guardLabel} guard aborted cleanly (0 FLOP burned): ${String(sRes.details?.reason ?? sRes.details?.abortCode)}; ${attempt < maxMinerAttempts ? 'failing over to another miner...' : 'giving up for this slot.'}`
                      );
                      if (attempt < maxMinerAttempts) {
                        await new Promise((r) => setTimeout(r, 2_000));
                      }
                      continue;
                    }
                    console.log(
                      `[cycle 2/2 ${slotTag}] Pre-submit fee/balance/finality guard aborted cleanly (0 FLOP burned): ${String(sRes.details?.reason ?? 'abortedBeforeSubmit')}`
                    );
                    if (sessions.length === 0 && !spendResult.spent) {
                      spendResult = lastAttemptResult;
                    }
                    break;
                  }

                  if (usedMiner) {
                    failedMiners.add(usedMiner);
                  }

                  const openedChannelId =
                    typeof sRes.details?.channelId === 'string' ? sRes.details.channelId : undefined;
                  if (openedChannelId) {
                    activeOpenChannelId = openedChannelId;
                    activeOpenChannelIds.add(openedChannelId);
                    openedChannelAndFailed = true;
                    if (sessions.length === 0 && !spendResult.spent) {
                      spendResult = lastAttemptResult;
                    }
                    console.log(
                      `[cycle 2/2 ${slotTag}] Session failed after opening channel ${openedChannelId}; halting this slot (other parallel slots continue cleanly; channel will auto-refund after timeout).`
                    );
                    break;
                  }

                  if (usedMiner) inFlightMiners.delete(usedMiner);
                  console.log(
                    `[cycle 2/2 ${slotTag}] Pre-open attempt ${attempt}/${maxMinerAttempts} failed (${String(sRes.details?.reason ?? 'unknown')}); ${attempt < maxMinerAttempts ? 'failing over to another independent miner...' : 'giving up for this slot.'}`
                  );
                  if (attempt < maxMinerAttempts) {
                    await new Promise((r) => setTimeout(r, 3_000));
                  }
                }

                if (!sessionSettled) {
                  if (!openedChannelAndFailed && lastAttemptResult && sessions.length === 0 && !spendResult.spent) {
                    spendResult = lastAttemptResult;
                  }
                  break;
                }

                if (remainingBudgetSessions > 0 && Date.now() + 25 * 60_000 < cycleDeadlineMs) {
                  console.log(`[cycle 2/2 ${slotTag}] Waiting 10s for settlement finality before next wave...`);
                  await new Promise((r) => setTimeout(r, 10_000));
                } else {
                  break;
                }
              }
            };

            const workers: Array<Promise<void>> = [];
            for (let slot = 1; slot <= slotPlan.slotCount; slot++) {
              workers.push(runSlotWorker(slot));
            }
            await Promise.all(workers);
          }
        }
      }
    }
    // Snapshot authoritative RPC voucher balance while shared API is still open so we never report 0 on FLOPScan 503.
    let rpcVoucherSnapshot: Awaited<ReturnType<typeof readOnchainAgentVoucherBalanceRpc>> | null = null;
    if (sharedCycleApiRef.current && sharedCycleApiRef.current.isConnected) {
      rpcVoucherSnapshot = await readOnchainAgentVoucherBalanceRpc(
        sharedCycleApiRef.current,
        identity.ss58Address
      );
    }

    await disconnectSharedCycleApi();

    await new Promise((r) => setTimeout(r, 900));
    const flopscanVouchers = await fetchOnchainAccountVouchers(
      config.explorerUrl,
      identity.ss58Address
    );
    const vouchers: Record<string, unknown> = flopscanVouchers.ok
      ? (flopscanVouchers as unknown as Record<string, unknown>)
      : rpcVoucherSnapshot?.ok
        ? {
            ...rpcVoucherSnapshot,
            flopscanFallbackError: flopscanVouchers.error,
          }
        : (flopscanVouchers as unknown as Record<string, unknown>);

    return {
      ok: true,
      address: identity.ss58Address,
      refunds,
      activeOpenChannelId,
      faucet: faucetResult,
      spend: spendResult,
      sessions,
      vouchers,
    };
  } finally {
    await disconnectSharedCycleApi();
  }
}
