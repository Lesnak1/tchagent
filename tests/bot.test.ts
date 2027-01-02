import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ed25519 } from '@noble/curves/ed25519.js';
import { Keyring } from '@polkadot/keyring';
import { cryptoWaitReady } from '@polkadot/util-crypto';
import {
  D10_FAUCET_GENESIS_HASH,
  FLOP_SS58_FORMAT,
  SUPPORTED_SPEC_VERSIONS,
  computeChannel,
  d10AgentClaimMessage,
  flopToRaw,
} from '@flop-labs/sdk';
import {
  b58decode,
  b58encode,
  createHtlcLock,
  didToPublicKey,
  safeSecretEquals,
  seedToDid,
  seedToSs58,
  signRoomMessage,
  signTestnetFaucetClaim,
  verifyRoomMessage,
} from '../lib/crypto';
import {
  DEFAULT_ROLLING_24H_FAUCET_CAP_FLOP,
  FLOP_TESTNET_FAUCET_SIGNER,
  FLOP_TESTNET_GENESIS_HASH,
  extractFaucetGrantRawForAddress,
  fetchOnchainFaucetCooldown,
  fetchRecentSettledMiners,
  formatRawFlop,
  runServerlessFaucetClaim,
  sanitizeFaucetBody,
} from '../lib/flop-serverless';
import {
  type FlopTestnetEnvConfig,
  type IndexerSessionOfferRow,
  type MinerCapacityProfile,
  type ResolvedMortalEraOptions,
  DEFAULT_ADAPTIVE_CLEAR_DIVISOR,
  DEFAULT_CALIBRATION_LEASE_BLOCKS,
  DEFAULT_CAPACITY_STAKE_PER_GFLOP_RAW,
  DEFAULT_COMPOUNDING_MAX_AUTO_ESCROW_FLOP,
  DEFAULT_CYCLE_BUDGET_MS,
  DEFAULT_DIRECT_SESSION_MAX_TOKENS,
  DEFAULT_EDGE_QUEUE_BUSY_JITTER_MAX_SEC,
  DEFAULT_EDGE_QUEUE_BUSY_MIN_DELAY_SEC,
  DEFAULT_FAUCET_ASYNC_STATUS_TIMEOUT_MS,
  DEFAULT_FAUCET_DEADLOCK_STATUS_TIMEOUT_MS,
  DEFAULT_FAUCET_SINGLE_REQUEST_TIMEOUT_MS,
  DEFAULT_FINALIZE_TX_MAX_TIP_FLOP,
  DEFAULT_HIGH_FEE_DIP_RESERVE_FLOP,
  DEFAULT_HIGH_FEE_RESERVE_THRESHOLD_RAW,
  DEFAULT_MAX_AUTO_ESCROW_PER_SESSION_FLOP,
  DEFAULT_MAX_AUTO_SPEND_FEE_MULTIPLIER_RAW,
  DEFAULT_MAX_CAPACITY_RESERVATIONS_PER_MINER,
  DEFAULT_MAX_EDGE_QUEUE_BUSY_ATTEMPTS,
  DEFAULT_MAX_FINALITY_LAG_BLOCKS,
  DEFAULT_MAX_FINALIZE_FEE_SHARE_BPS,
  DEFAULT_MAX_MULTI_TURN_CONTEXT_CHARS,
  DEFAULT_MAX_OPEN_FEE_FLOP,
  DEFAULT_MAX_PARALLEL_SESSIONS,
  DEFAULT_MAX_REFUND_FEE_SHARE_BPS,
  DEFAULT_MAX_SDK_FEE_MULTIPLIER_RAW,
  DEFAULT_MAX_USED_OFFER_NONCE_CHECKS,
  DEFAULT_MIN_ESCROW_TO_FEE_MULTIPLE,
  DEFAULT_MIN_MINER_SELF_STAKE_RAW,
  DEFAULT_MIN_OFFER_EXPIRY_MARGIN_BLOCKS,
  DEFAULT_MULTI_TURN_ALLOWANCE_PACING_MAX_WAIT_MS,
  DEFAULT_MULTI_TURN_BUDGET_MS,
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
  DEFAULT_PREFERRED_MAX_DURATION_BLOCKS,
  DEFAULT_PRIORITY_SATURATION_MARGIN_BPS,
  DEFAULT_PRIORITY_TIP_MIN_FEE_MULTIPLIER_RAW,
  DEFAULT_RECOVERY_ERA_LAG_BLOCKS,
  DEFAULT_RECOVERY_ERA_PERIOD,
  DEFAULT_RECOVERY_ERA_RETRY_LAG_BLOCKS,
  DEFAULT_RECOVERY_TX_BUMP_TIP_FLOP,
  DEFAULT_RECOVERY_TX_MAX_TIP_FLOP,
  DEFAULT_HIGH_ESCROW_MIN_CAP_GFLOPS,
  DEFAULT_HIGH_ESCROW_MIN_MAX_TURNS,
  DEFAULT_HIGH_ESCROW_MIN_ROI_THRESHOLD_FLOP,
  DEFAULT_RECOVERY_TX_TIP_FLOP,
  DEFAULT_REFILL_BATCH_GROSS_TARGET_FLOP,
  DEFAULT_REFILL_POOL_ALIGN_MAX_WAIT_MS,
  DEFAULT_SCALED_OPEN_TIP_MAX_ESCROW_SHARE_BPS,
  DEFAULT_SCALED_OPEN_TX_FALLBACK_TIP_FLOP,
  DEFAULT_SCALED_OPEN_TX_MAX_TIP_FLOP,
  DEFAULT_SCALED_RECOVERY_TX_BUMP_TIP_FLOP,
  DEFAULT_SCALED_RECOVERY_TX_FALLBACK_TIP_FLOP,
  DEFAULT_SCALED_RECOVERY_TX_MAX_TIP_FLOP,
  DEFAULT_SLIDING_WINDOW_RECENT_PAIRS,
  DEFAULT_SURGE_STAKE_MULTIPLIER_PPM,
  ELITE_PER_CHANNEL_CAP_GFLOPS,
  FLOP_TESTNET_BACKUP_INDEXER_URLS,
  FLOP_TESTNET_BACKUP_RPC_URLS,
  FLOP_TESTNET_DEPRIORITIZED_ENDPOINT_SUFFIXES,
  FLOP_TESTNET_DEPRIORITIZED_INDEXER_URLS,
  FLOP_TESTNET_EXCLUDED_ENDPOINT_SUFFIXES,
  FLOP_TESTNET_INDEXER_URL,
  FLOP_TESTNET_VOUCHER_PRICE_PER_GN_RAW,
  MIN_BEFORE_OPEN_EXPIRY_MARGIN_BLOCKS,
  MIN_FAST_SETTLEMENT_CAP_GFLOPS,
  MIN_HIGH_THROUGHPUT_PER_CHANNEL_CAP_GFLOPS,
  MIN_REALISTIC_FINALIZED_BLOCK_MS,
  MIN_VIABLE_MINER_ESCROW_TO_FEE_MULTIPLE,
  PREFERRED_FAST_PER_CHANNEL_CAP_GFLOPS,
  PreflightFeeAbortError,
  SCALED_TIP_PRIORITY_MIN_SPEC_VERSION,
  buildMultiTurnFollowUpPrompt,
  buildMultiTurnWarmupPrompt,
  buildOrganicAgentTask,
  buildOrganicLongContextDossier,
  buildRichMultiTurnInitialPrompt,
  buildSessionRouteHeaders,
  buildTestnetIndexerCandidates,
  buildTestnetRpcCandidates,
  claimTestnetFaucetWithPacing,
  classifyHistoricalMiners,
  compactMultiTurnMessagesForContextWindow,
  computeAllowancePacingWaitMs,
  computeCapAdjustedDossierChars,
  computeDynamicFeeReserveRaw,
  computeEffectiveAutoEscrowCapFlop,
  computeFaucetSkipBalanceFloorRaw,
  computeMultiTurnContinuationDecision,
  computeOfferBoundedMortalEra,
  computeOfferTightEscrowRaw,
  computeOpeningRequiredRaw,
  computeParallelSlotPlan,
  computeRefillPoolWaitMs,
  computeRecoveryGasReserveRaw,
  computeSafeAutoEscrowRaw,
  computeScaledPriorityTipRaw,
  computeShrunkDossierCharsFromRejection,
  computeU64MaxSaturationTipRaw,
  createAsyncMutex,
  summarizeRecentBlockTips,
  createRefreshingSessionHeaderSource,
  estimateModelGnFactorBps,
  estimateOpenFeeFromMultiplierRaw,
  estimateRecoveryFeeFromMultiplierRaw,
  evaluateChainFinalityGate,
  evaluateHighFeeSpendGate,
  evaluateMinerBondHealth,
  evaluateMinerCapacityProfile,
  evaluateNetworkMinerHealth,
  evaluateRecoveryProfitability,
  evaluateRpcNodeFreshness,
  extractOfferExpiryFromOpenArgs,
  extractOfferIdentityFromOpenArgs,
  fetchIndexerSessionOffers,
  floorFlopToStepRaw,
  isAgentFaucetReady,
  isAmbiguousSettlementError,
  isAncientBirthBlockError,
  isBlockingChannelRecoveryOutcome,
  isCloseAlreadyInProgressError,
  isContextLengthTurnRejection,
  isLowPriorityPoolError,
  isMinerProfitableEscrow,
  normalizeCrossCallTipByWeightRaw,
  sampleRecentBlockCallTipsRaw,
  isRetirementConflictCloseError,
  isRetryableMinerCloseError,
  isRetryableMinerOpenError,
  isSdkFeeMultiplierExceededError,
  isTransientMinerTurnRejection,
  isTransientRpcCloseScanError,
  probeIndexerSdkModelHashFilter,
  probeMinerEndpointLiveness,
  reconcileAmbiguousChannelSettlement,
  sanitizeFaucetError,
  selectDirectSessionOffer,
  shouldSkipFaucetForCurrentBatch,
  shouldUnlockFaucetForGasStarvedRecovery,
  submitFinalizedExtrinsic,
} from '../lib/flop-testnet';
import { buildTclkOffer } from '../lib/tclk';

// Strictly synthetic deterministic test seeds (NEVER a real wallet seed)
const TEST_SEED_A = '11'.repeat(32);
const TEST_SEED_B = '22'.repeat(32);

function makeOffer(overrides: {
  miner?: string;
  endpoint?: string | null;
  model?: string | null;
  minEscrowFlop?: number;
  maxTurns?: number;
  maxDuration?: string;
  expiry?: string;
  capacityHint?: number;
  forward?: boolean;
} = {}): IndexerSessionOfferRow {
  return {
    offer: {
      miner: overrides.miner ?? '5MinerDefault11111111111111111111111111111111111',
      modelHash: '0x' + 'aa'.repeat(32),
      precision: 1,
      enclaveKey: '0x' + 'bb'.repeat(32),
      minEscrow: flopToRaw(overrides.minEscrowFlop ?? 3).toString(),
      maxTurns: overrides.maxTurns ?? 4,
      maxDuration: overrides.maxDuration ?? '1200',
      capacityHint: overrides.capacityHint ?? 1,
      expiry: overrides.expiry ?? '600000',
      nonce: '1',
      forward: overrides.forward ?? false,
    },
    minerSignature: '0x' + 'cc'.repeat(64),
    endpoint: overrides.endpoint === undefined ? 'https://m1.flopmesh.com' : overrides.endpoint,
    model_slug: overrides.model === undefined ? 'qwen/qwen3-4b' : overrides.model,
  };
}

async function withMockServer(
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => void,
  fn: (baseUrl: string) => Promise<void>
): Promise<void> {
  const server = http.createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  assert(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  try {
    await fn(baseUrl);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve()))
    );
  }
}

test('crypto: pure-JS SS58 derivation matches Polkadot.js Keyring byte-for-byte', async () => {
  await cryptoWaitReady();
  const keyring = new Keyring({ type: 'ed25519', ss58Format: FLOP_SS58_FORMAT });

  for (const seed of [TEST_SEED_A, TEST_SEED_B]) {
    const pure = seedToSs58(seed, FLOP_SS58_FORMAT);
    const pair = keyring.addFromSeed(Buffer.from(seed, 'hex'));
    assert.equal(pure.ss58Address, pair.address);
    assert.deepEqual(didToPublicKey(pure.did), pure.publicKey);
  }
});

test('crypto: base58 preserves leading zeros and faucet claim message matches @flop-labs/sdk', () => {
  const raw = Uint8Array.from([0, 0, 1, 2, 3, 255]);
  const enc = b58encode(raw);
  assert.ok(enc.startsWith('11'));
  assert.deepEqual(b58decode(enc), raw);

  const { ss58Address, publicKey } = seedToSs58(TEST_SEED_A, 42);
  const nonce = '1796200000000';
  const signed = signTestnetFaucetClaim(TEST_SEED_A, FLOP_TESTNET_GENESIS_HASH, ss58Address, nonce);
  assert.equal(FLOP_TESTNET_GENESIS_HASH, D10_FAUCET_GENESIS_HASH);
  assert.equal(signed.message, d10AgentClaimMessage(ss58Address, nonce));

  const sigBytes = Buffer.from(signed.signature.slice(2), 'hex');
  assert.equal(sigBytes.length, 64);
  assert.equal(
    ed25519.verify(sigBytes, new TextEncoder().encode(signed.message), publicKey),
    true
  );
});

test('crypto: Technocore room signatures reject tampering and safeSecretEquals enforces exact match', () => {
  const { did } = seedToDid(TEST_SEED_A);
  const { signature } = signRoomMessage(TEST_SEED_A, 'd-lesnak1', 12345, 'hello world');
  assert.equal(verifyRoomMessage(did, 'd-lesnak1', 12345, 'hello world', signature), true);
  assert.equal(verifyRoomMessage(did, '/r/d-lesnak1/', 12345, 'hello world', signature), true);
  assert.equal(verifyRoomMessage(did, 'd-lesnak1', 12346, 'hello world', signature), false);
  assert.equal(verifyRoomMessage(did, 'd-lesnak1', 12345, 'tampered', signature), false);
  assert.equal(verifyRoomMessage(did, 'other-room', 12345, 'hello world', signature), false);

  assert.equal(safeSecretEquals('Bearer secret-123', 'Bearer secret-123'), true);
  assert.equal(safeSecretEquals('Bearer secret-124', 'Bearer secret-123'), false);
  assert.equal(safeSecretEquals('short', 'Bearer secret-123'), false);
  assert.equal(safeSecretEquals(null, 'secret'), false);
  assert.equal(safeSecretEquals(undefined, 'secret'), false);
});

test('offer selection: enforces anti-self-deal, expiry, budget, high-G_n preference, lowest minEscrow, capacity, and failover', () => {
  const agent = '5AgentSelf11111111111111111111111111111111111111';
  const miner14bCheap = '5Miner14bCheap1111111111111111111111111111111111';
  const miner14bExpensive = '5Miner14bExpensive111111111111111111111111111111';
  const miner4bFallback = '5Miner4bFallback11111111111111111111111111111111';

  const offers: IndexerSessionOfferRow[] = [
    // Must be rejected: self-dealing
    makeOffer({ miner: agent, model: 'qwen/qwen3-14b', minEscrowFlop: 0.5, capacityHint: 99 }),
    // Must be rejected: forward offer
    makeOffer({ miner: '5ForwardMiner', forward: true, minEscrowFlop: 1 }),
    // Must be rejected: near expiry (<= refBlock + 35)
    makeOffer({ miner: '5ExpiringMiner', expiry: '586035', minEscrowFlop: 1 }),
    // Must be rejected: insecure HTTP remote endpoint
    makeOffer({ miner: '5HttpMiner', endpoint: 'http://evil.example.com', minEscrowFlop: 1 }),
    // Valid high-G_n 14B offers (cheap vs expensive)
    makeOffer({ miner: miner14bExpensive, model: 'qwen/qwen3-14b', minEscrowFlop: 4.4, capacityHint: 4 }),
    makeOffer({ miner: miner14bCheap, model: 'qwen/qwen3-14b', minEscrowFlop: 0.98, capacityHint: 1 }),
    // Valid smaller 4B fallback offer (0.5 FLOP)
    makeOffer({ miner: miner4bFallback, model: 'qwen/qwen3-4b', minEscrowFlop: 0.5, capacityHint: 4 }),
  ];

  // 1. Under Dec 9 G_n rule, prefers high-G_n 14B + lowest minEscrow (0.98 FLOP) over 4.4 FLOP 14B & 4B
  const first = selectDirectSessionOffer(offers, {
    agentAddress: agent,
    maxFlopRaw: flopToRaw(10),
    minExpiryBlock: 586000n,
  });
  assert.equal(first?.miner, miner14bCheap);
  assert.equal(first?.model, 'qwen/qwen3-14b');

  // 2. Hard-excluding failed miner falls over cleanly to second 14B miner
  const second = selectDirectSessionOffer(offers, {
    agentAddress: agent,
    maxFlopRaw: flopToRaw(10),
    minExpiryBlock: 586000n,
    excludeMiners: [miner14bCheap],
  });
  assert.equal(second?.miner, miner14bExpensive);

  // 3. Hard-excluding all 14B miners falls back automatically to qwen/qwen3-4b instead of failing
  const fallback = selectDirectSessionOffer(offers, {
    agentAddress: agent,
    maxFlopRaw: flopToRaw(10),
    minExpiryBlock: 586000n,
    excludeMiners: [miner14bCheap, miner14bExpensive],
  });
  assert.equal(fallback?.miner, miner4bFallback);
  assert.equal(fallback?.model, 'qwen/qwen3-4b');

  // 4. With 0.7 FLOP budget (below 0.98 FLOP 14B offers), automatically falls back to 0.5 FLOP 4B offer
  const lowBudget = selectDirectSessionOffer(offers, {
    agentAddress: agent,
    maxFlopRaw: flopToRaw(0.7),
    minExpiryBlock: 586000n,
  });
  assert.equal(lowBudget?.miner, miner4bFallback);

  // 5. Proven settled miners are preferred over unproven miners while preserving avoidMiners rotation
  const provenPref = selectDirectSessionOffer(offers, {
    agentAddress: agent,
    maxFlopRaw: flopToRaw(10),
    minExpiryBlock: 586000n,
    preferredProvenMiners: [miner14bExpensive],
  });
  assert.equal(provenPref?.miner, miner14bExpensive);

  // If the proven miner was just settled by us (avoidMiners), rotation picks another fresh miner first
  const rotatedAway = selectDirectSessionOffer(offers, {
    agentAddress: agent,
    maxFlopRaw: flopToRaw(10),
    minExpiryBlock: 586000n,
    preferredProvenMiners: [miner14bExpensive],
    avoidMiners: [miner14bExpensive],
  });
  assert.equal(rotatedAway?.miner, miner14bCheap);

  // 6. Hard-excluding EVERY valid miner returns null (never retries a failed miner!)
  const none = selectDirectSessionOffer(offers, {
    agentAddress: agent,
    maxFlopRaw: flopToRaw(10),
    minExpiryBlock: 586000n,
    excludeMiners: [miner14bCheap, miner14bExpensive, miner4bFallback],
  });
  assert.equal(none, null);

  // 7. Supports backup indexer schema (`model` instead of `model_slug`) and preserves tagged `indexerUrl`
  const hayesRow: IndexerSessionOfferRow = {
    offer: {
      miner: '5HayesMiner1111111111111111111111111111111111111',
      modelHash: '0x' + 'aa'.repeat(32),
      precision: 1,
      enclaveKey: '0x' + 'bb'.repeat(32),
      minEscrow: flopToRaw(0.45).toString(),
      maxTurns: 1,
      maxDuration: '1200',
      capacityHint: 1,
      expiry: String(586000n + DEFAULT_MIN_OFFER_EXPIRY_MARGIN_BLOCKS + 1n),
      nonce: '99',
      forward: false,
    },
    minerSignature: '0x' + 'cc'.repeat(64),
    endpoint: 'https://m22.euinfer.stream',
    model: 'qwen/qwen3-14b',
    indexerUrl: 'https://hayesfloptribe.com',
  };
  const hayesPick = selectDirectSessionOffer([hayesRow], {
    agentAddress: agent,
    maxFlopRaw: flopToRaw(10),
    minExpiryBlock: 586000n,
  });
  assert.equal(hayesPick?.miner, '5HayesMiner1111111111111111111111111111111111111');
  assert.equal(hayesPick?.model, 'qwen/qwen3-14b');
  assert.equal(hayesPick?.indexerUrl, 'https://hayesfloptribe.com');
});

test('offer-guard: backup indexer list, server minExpiry query, and beforeOpen offer expiry extraction', async () => {
  assert.equal(FLOP_TESTNET_INDEXER_URL, 'https://hayesfloptribe.com');
  assert.deepEqual(FLOP_TESTNET_BACKUP_INDEXER_URLS, [
    'https://flopdoctor.xyz',
    'https://gpupark.xyz',
    'https://flopmesh.com',
  ]);
  assert.deepEqual(FLOP_TESTNET_DEPRIORITIZED_INDEXER_URLS, ['https://flopmesh.com']);
  assert.deepEqual(buildTestnetIndexerCandidates('https://hayesfloptribe.com/', 'testnet'), [
    'https://hayesfloptribe.com',
    'https://flopdoctor.xyz',
    'https://gpupark.xyz',
    'https://flopmesh.com',
  ]);
  assert.deepEqual(buildTestnetIndexerCandidates('https://gpupark.xyz/', 'testnet'), [
    'https://gpupark.xyz',
    'https://hayesfloptribe.com',
    'https://flopdoctor.xyz',
    'https://flopmesh.com',
  ]);
  assert.deepEqual(buildTestnetIndexerCandidates('https://flopmesh.com/', 'testnet'), [
    'https://flopmesh.com',
    'https://hayesfloptribe.com',
    'https://flopdoctor.xyz',
    'https://gpupark.xyz',
  ]);
  assert.deepEqual(buildTestnetIndexerCandidates('https://flopmesh.com', 'devnet'), [
    'https://flopmesh.com',
  ]);

  assert.equal(
    extractOfferExpiryFromOpenArgs('openChannelWithProfiledOffer', [{ expiry: 884050n }]),
    884050n
  );
  assert.equal(
    extractOfferExpiryFromOpenArgs('openChannelWithOffer', [{ expiry: '884051' }]),
    884051n
  );
  assert.equal(
    extractOfferExpiryFromOpenArgs('openChannelWithProfiledOffer', [{ expiry: { toString: () => '884052' } }]),
    884052n
  );
  assert.equal(extractOfferExpiryFromOpenArgs('forceOpen', [{ expiry: 884050n }]), null);
  assert.equal(extractOfferExpiryFromOpenArgs('openChannelWithProfiledOffer', [{ expiry: 0n }]), null);

  let requestedUrl = '';
  await withMockServer(
    (req, res) => {
      requestedUrl = req.url ?? '';
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [makeOffer({ expiry: '884100' })] }));
    },
    async (baseUrl) => {
      const res = await fetchIndexerSessionOffers(baseUrl, { minExpiryBlock: 884035n });
      assert.equal(res.ok, true);
      assert.equal(res.offers.length, 1);
      assert.equal(requestedUrl, '/api/session-offers?limit=100&lease=1&minExpiry=884035');
    }
  );
});

test('proven miners: fetchRecentSettledMiners retries 503, deduplicates, and filters non-settled rows', async () => {
  let calls = 0;
  await withMockServer(
    (req, res) => {
      calls++;
      if (calls === 1) {
        res.writeHead(503, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Era-T reader unavailable' }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          data: [
            { miner: '5MinerA', status: 'settled' },
            { miner: '5MinerA', status: 'settled' },
            { miner: '5MinerTimedOut', status: 'timedout' },
            { miner: '5MinerB', status: 'settled' },
          ],
        })
      );
    },
    async (baseUrl) => {
      const res = await fetchRecentSettledMiners(baseUrl, 50);
      assert.equal(res.ok, true);
      assert.equal(calls, 2);
      assert.deepEqual(res.miners, ['5MinerA', '5MinerB']);
    }
  );
});

test('faucet helpers: readiness, Cloudflare Error 1015 HTML sanitization, and raw FLOP formatting', () => {
  // Agent faucet open even when overall ready=false (sponsor cap full)
  assert.equal(
    isAgentFaucetReady(
      {
        ready: false,
        dependencies: {
          signer: { ok: true },
          indexer: { ok: true },
          signing: { held: false },
          funding: { faucet: { status: 'open' } },
        },
      },
      { network: 'testnet', faucet: { status: 'open' } }
    ),
    true
  );

  // Signing held must block claim
  assert.equal(
    isAgentFaucetReady({
      ready: true,
      dependencies: {
        signer: { ok: true },
        indexer: { ok: true },
        signing: { held: true },
      },
    }),
    false
  );

  const cfHtml = '<!DOCTYPE html><html><title>Access denied | Error 1015 You are being rate limited</title></html>';
  assert.equal(
    sanitizeFaucetError(cfHtml, 429),
    'HTTP 429 - Cloudflare rate limited (Error 1015)'
  );
  assert.equal(sanitizeFaucetBody(cfHtml, 429), 'Cloudflare rate limited (Error 1015)');
  assert.equal(
    sanitizeFaucetBody('<html><body>502 Bad Gateway</body></html>', 502),
    'Cloudflare bad gateway (HTTP 502)'
  );
  assert.equal(
    sanitizeFaucetBody('<html><body>Unexpected upstream page</body></html>', 500),
    'Non-JSON HTML error response'
  );
  assert.equal(formatRawFlop('8000000000000000000'), '8');
  assert.equal(formatRawFlop('1889800000000000000'), '1.8898');
});

test('serverless faucet: retries FLOPScan 503, enforces on-chain 24h cooldown, genesis pin, and strict 200 validation', async () => {
  const { ss58Address, publicKey } = seedToSs58(TEST_SEED_A, 42);
  let txCalls = 0;
  let faucetPosts = 0;
  let mode: 'cooldown' | 'genesis_mismatch' | 'busy' | 'bad_200' | 'ok' = 'cooldown';

  await withMockServer(
    (req, res) => {
      const url = req.url || '/';
      if (url.includes('/api/accounts/') && url.includes('/transactions')) {
        txCalls++;
        if (txCalls === 1) {
          res.writeHead(503, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Era-T reader unavailable' }));
          return;
        }
        const txs =
          mode === 'cooldown'
            ? [
                {
                  hash: '0x' + '11'.repeat(32),
                  sender: FLOP_TESTNET_FAUCET_SIGNER,
                  success: true,
                  timestamp: Date.now() - 2 * 3_600_000, // 2h ago -> active cooldown
                },
              ]
            : [
                {
                  hash: '0x' + '22'.repeat(32),
                  sender: FLOP_TESTNET_FAUCET_SIGNER,
                  success: true,
                  timestamp: Date.now() - 30 * 3_600_000, // 30h ago -> expired
                },
                {
                  hash: '0x' + '33'.repeat(32),
                  sender: FLOP_TESTNET_FAUCET_SIGNER,
                  success: false, // failed tx must NOT trigger cooldown
                  timestamp: Date.now() - 60_000,
                },
              ];
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(txs));
        return;
      }

      if (url === '/chain') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            network: 'testnet',
            genesisHash:
              mode === 'genesis_mismatch' ? '0x' + '00'.repeat(32) : FLOP_TESTNET_GENESIS_HASH,
          })
        );
        return;
      }

      if (url === '/health') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            ready: true,
            dependencies: {
              signer: { ok: true },
              indexer: { ok: true },
              signing: { held: false },
              funding: { faucet: { status: 'open' } },
            },
          })
        );
        return;
      }

      if (url === '/limits') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            network: 'testnet',
            faucet: {
              status: 'open',
              signer: FLOP_TESTNET_FAUCET_SIGNER,
              agent: { claimPath: '/v1/testnet/agent-claims' },
            },
          })
        );
        return;
      }

      if (url === '/v1/testnet/agent-claims' && req.method === 'POST') {
        faucetPosts++;
        const chunks: Buffer[] = [];
        req.on('data', (c: Buffer) => chunks.push(c));
        req.on('end', () => {
          const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
            address: string;
            nonce: string;
            signature: string;
          };
          // Verify cryptographic Ed25519 signature posted by runServerlessFaucetClaim
          const msg = d10AgentClaimMessage(body.address, body.nonce);
          const okSig = ed25519.verify(
            Buffer.from(body.signature.slice(2), 'hex'),
            new TextEncoder().encode(msg),
            publicKey
          );
          assert.equal(okSig, true);

          if (mode === 'busy') {
            res.writeHead(503, { 'Content-Type': 'application/json', 'Retry-After': '1' });
            res.end(JSON.stringify({ reason: 'faucet_busy', error: 'The claim queue is full.' }));
          } else if (mode === 'bad_200') {
            res.writeHead(200, { 'Content-Type': 'text/html' });
            res.end('<html>proxy splash</html>');
          } else {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(
              JSON.stringify({
                success: true,
                amount: 10,
                txHash: '0x' + 'ab'.repeat(32),
                status: 'included',
              })
            );
          }
        });
        return;
      }

      res.writeHead(404);
      res.end();
    },
    async (baseUrl) => {
      // 1. Cooldown check retries FLOPScan 503 and blocks faucet POST completely
      const cd = await fetchOnchainFaucetCooldown(baseUrl, ss58Address);
      assert.equal(cd.checked, true);
      assert.equal(cd.inCooldown, true);
      assert.equal(txCalls, 2); // retried transient 503

      const rCooldown = await runServerlessFaucetClaim(TEST_SEED_A, {
        faucetUrl: baseUrl,
        explorerUrl: baseUrl,
      });
      assert.equal(rCooldown.claimed, false);
      assert.equal(rCooldown.outcome, 'cooldown_onchain');
      assert.equal(faucetPosts, 0);

      // 2. Genesis mismatch aborts before POST
      mode = 'genesis_mismatch';
      const rGen = await runServerlessFaucetClaim(TEST_SEED_A, {
        faucetUrl: baseUrl,
        explorerUrl: baseUrl,
      });
      assert.equal(rGen.claimed, false);
      assert.equal(rGen.outcome, 'genesis_mismatch');
      assert.equal(faucetPosts, 0);

      // 3. Definitive faucet_busy -> outcome 'refused' (not 'unknown')
      mode = 'busy';
      const rBusy = await runServerlessFaucetClaim(TEST_SEED_A, {
        faucetUrl: baseUrl,
        explorerUrl: baseUrl,
      });
      assert.equal(rBusy.claimed, false);
      assert.equal(rBusy.outcome, 'refused');
      assert.equal(rBusy.refusalCode, 'faucet_busy');
      assert.equal(rBusy.retryAfterSeconds, 1);

      // 4. Malformed HTTP 200 HTML must NEVER be marked claimed=true
      mode = 'bad_200';
      const rBad = await runServerlessFaucetClaim(TEST_SEED_A, {
        faucetUrl: baseUrl,
        explorerUrl: baseUrl,
      });
      assert.equal(rBad.claimed, false);
      assert.equal(rBad.outcome, 'unknown');

      // 5. Valid HTTP 200 with verified Ed25519 signature -> claimed=true
      mode = 'ok';
      const rOk = await runServerlessFaucetClaim(TEST_SEED_A, {
        faucetUrl: baseUrl,
        explorerUrl: baseUrl,
      });
      assert.equal(rOk.claimed, true);
      assert.equal(rOk.outcome, 'accepted');
      assert.equal(rOk.txHash, '0x' + 'ab'.repeat(32));
    }
  );
});

test('tclk and organic tasks: valid framing and distinct task rotation', () => {
  const { did } = seedToDid(TEST_SEED_A);
  const offer = buildTclkOffer(did, '5000000');
  assert.ok(offer.formattedMessage.startsWith('tclk1 '));
  assert.equal(offer.payload.from, did);
  assert.ok(offer.payload.expiresMs < offer.payload.claimByMs);
  assert.ok(offer.payload.claimByMs < offer.payload.refundAfterMs);

  const lock1 = createHtlcLock();
  const lock2 = createHtlcLock();
  assert.equal(lock1.secret.length, 64);
  assert.equal(lock1.hash.length, 64);
  assert.notEqual(lock1.hash, lock2.hash);

  const t0 = buildOrganicAgentTask(0);
  const t1 = buildOrganicAgentTask(1);
  assert.notEqual(t0.topic, t1.topic);
  assert.equal(t0.turns.length, 2);
});

test('faucet pacing: single preflight (zero redundant GETs between retries), 68-76s spacing, monotonic nonces, and strict stop on 429/unknown/cooldown', async () => {
  const { publicKey } = seedToSs58(TEST_SEED_A, 42);
  let chainGets = 0;
  let healthGets = 0;
  let limitsGets = 0;
  let txGets = 0;
  const postedNonces: string[] = [];
  let scenario:
    | 'succeed_on_3'
    | 'edge_queue_busy_reuses_nonce'
    | 'tx_503_degraded_edge_queue_busy'
    | 'cf_429'
    | 'unknown_502'
    | 'cooldown'
    | 'tx_503_recovers_to_cooldown'
    | 'tx_503_degraded' = 'succeed_on_3';

  const makeTempConfig = (baseUrl: string): FlopTestnetEnvConfig => ({
    network: 'testnet',
    rpcUrl: 'wss://testnet.flop.network',
    gatewayUrl: '',
    faucetUrl: baseUrl,
    explorerUrl: baseUrl,
    roomName: 'd-lesnak1',
    technocoreUrl: 'https://technocore.chat',
    stateFilePath: path.join(os.tmpdir(), `flop-test-state-${Date.now()}-${Math.random().toString(16).slice(2)}.json`),
  });

  await withMockServer(
    (req, res) => {
      const url = req.url || '/';
      if (url === '/chain') {
        chainGets++;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ network: 'testnet', genesisHash: FLOP_TESTNET_GENESIS_HASH }));
        return;
      }
      if (url === '/health') {
        healthGets++;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            ready: true,
            dependencies: {
              signer: { ok: true },
              indexer: { ok: true },
              signing: { held: false },
              funding: { faucet: { status: 'open' } },
            },
          })
        );
        return;
      }
      if (url === '/limits') {
        limitsGets++;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            network: 'testnet',
            faucet: {
              status: 'open',
              signer: FLOP_TESTNET_FAUCET_SIGNER,
              agent: { claimPath: '/v1/testnet/agent-claims' },
            },
          })
        );
        return;
      }
      if (url.includes('/transactions')) {
        txGets++;
        if (
          scenario === 'tx_503_degraded' ||
          scenario === 'tx_503_degraded_edge_queue_busy' ||
          (scenario === 'tx_503_recovers_to_cooldown' && txGets <= 2)
        ) {
          res.writeHead(503, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'temporary overload' }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify(
            scenario === 'cooldown' || scenario === 'tx_503_recovers_to_cooldown'
              ? [
                  {
                    hash: '0x' + '44'.repeat(32),
                    sender: FLOP_TESTNET_FAUCET_SIGNER,
                    success: true,
                    timestamp: Date.now() - 3600_000,
                  },
                ]
              : []
          )
        );
        return;
      }
      if (url === '/v1/testnet/agent-claims' && req.method === 'POST') {
        const chunks: Buffer[] = [];
        req.on('data', (c: Buffer) => chunks.push(c));
        req.on('end', () => {
          const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
            address: string;
            nonce: string;
            signature: string;
          };
          assert.equal(typeof body.nonce, 'string');
          postedNonces.push(body.nonce);
          const msg = d10AgentClaimMessage(body.address, body.nonce);
          assert.equal(
            ed25519.verify(
              Buffer.from(body.signature.slice(2), 'hex'),
              new TextEncoder().encode(msg),
              publicKey
            ),
            true
          );

          if (scenario === 'cf_429') {
            res.writeHead(429, { 'Content-Type': 'text/html', 'Retry-After': '3600' });
            res.end('<!DOCTYPE html><html><title>Error 1015 You are being rate limited</title></html>');
            return;
          }
          if (scenario === 'unknown_502') {
            res.writeHead(502, { 'Content-Type': 'text/html' });
            res.end('<html>502 Bad Gateway</html>');
            return;
          }
          if (
            (scenario === 'edge_queue_busy_reuses_nonce' ||
              scenario === 'tx_503_degraded_edge_queue_busy') &&
            postedNonces.length < 3
          ) {
            res.writeHead(503, { 'Content-Type': 'application/json', 'Retry-After': '24' });
            res.end(
              JSON.stringify({
                reason: 'faucet_busy',
                queue: 'busy',
                error: 'Claim capacity full. This attempt was not forwarded.',
              })
            );
            return;
          }
          if (postedNonces.length < 3) {
            res.writeHead(503, { 'Content-Type': 'application/json', 'Retry-After': '1' });
            res.end(JSON.stringify({ reason: 'faucet_busy', error: 'The claim queue is full.' }));
            return;
          }
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              success: true,
              amount: 10,
              txHash: '0x' + 'de'.repeat(32),
              status: 'included',
            })
          );
        });
        return;
      }
      res.writeHead(404);
      res.end();
    },
    async (baseUrl) => {
      // 1. 2x faucet_busy -> 3rd succeeds: strictly 1 GET each for chain/health/limits/txs!
      const cfg1 = makeTempConfig(baseUrl);
      const sleeps1: number[] = [];
      try {
        const r1 = await claimTestnetFaucetWithPacing(TEST_SEED_A, cfg1, {
          maxAttempts: 3,
          sleepMs: async (ms) => {
            sleeps1.push(ms);
          },
        });
        assert.equal(r1.claimed, true);
        assert.equal(r1.outcome, 'accepted');
        assert.equal(r1.attempts, 3);
        assert.equal(chainGets, 1);
        assert.equal(healthGets, 1);
        assert.equal(limitsGets, 1);
        assert.equal(txGets, 1);
        assert.equal(postedNonces.length, 3);
        assert.ok(BigInt(postedNonces[1]) > BigInt(postedNonces[0]));
        assert.ok(BigInt(postedNonces[2]) > BigInt(postedNonces[1]));
        assert.equal(sleeps1.length, 2);
        for (const ms of sleeps1) {
          assert.ok(ms >= 68_000 && ms <= 76_000, `Expected 68-76s sleep, got ${ms}ms`);
        }
      } finally {
        fs.rmSync(cfg1.stateFilePath, { force: true });
      }

      // 2. HTTP 429 Cloudflare Error 1015 stops immediately after 1 attempt
      scenario = 'cf_429';
      postedNonces.length = 0;
      const cfg2 = makeTempConfig(baseUrl);
      const sleeps2: number[] = [];
      try {
        const r2 = await claimTestnetFaucetWithPacing(TEST_SEED_A, cfg2, {
          maxAttempts: 3,
          sleepMs: async (ms) => {
            sleeps2.push(ms);
          },
        });
        assert.equal(r2.claimed, false);
        assert.equal(r2.outcome, 'refused');
        assert.equal(r2.httpStatus, 429);
        assert.equal(r2.attempts, 1);
        assert.equal(postedNonces.length, 1);
        assert.equal(sleeps2.length, 0);
        assert.equal(r2.reason, 'HTTP 429 - Cloudflare rate limited (Error 1015)');
      } finally {
        fs.rmSync(cfg2.stateFilePath, { force: true });
      }

      // 3. Ambiguous HTTP 502 (unknown) stops immediately after 1 attempt
      scenario = 'unknown_502';
      postedNonces.length = 0;
      const cfg3 = makeTempConfig(baseUrl);
      try {
        const r3 = await claimTestnetFaucetWithPacing(TEST_SEED_A, cfg3, {
          maxAttempts: 3,
          sleepMs: async () => {},
        });
        assert.equal(r3.claimed, false);
        assert.equal(r3.outcome, 'unknown');
        assert.equal(r3.attempts, 1);
        assert.equal(postedNonces.length, 1);
      } finally {
        fs.rmSync(cfg3.stateFilePath, { force: true });
      }

      // 4. Active on-chain 24h cooldown sends 0 POSTs
      scenario = 'cooldown';
      postedNonces.length = 0;
      const cfg4 = makeTempConfig(baseUrl);
      try {
        const r4 = await claimTestnetFaucetWithPacing(TEST_SEED_A, cfg4, {
          maxAttempts: 3,
          sleepMs: async () => {},
        });
        assert.equal(r4.claimed, false);
        assert.equal(r4.outcome, 'cooldown');
        assert.equal(r4.attempts, 0);
        assert.equal(postedNonces.length, 0);
      } finally {
        fs.rmSync(cfg4.stateFilePath, { force: true });
      }

      // 5. Transient FLOPScan 503 x2 recovers on 3rd retry and still blocks active cooldown (0 POSTs)
      scenario = 'tx_503_recovers_to_cooldown';
      txGets = 0;
      postedNonces.length = 0;
      const cfg5 = makeTempConfig(baseUrl);
      try {
        const r5 = await claimTestnetFaucetWithPacing(TEST_SEED_A, cfg5, {
          maxAttempts: 3,
          sleepMs: async () => {},
        });
        assert.equal(r5.claimed, false);
        assert.equal(r5.outcome, 'cooldown');
        assert.equal(txGets, 3);
        assert.equal(postedNonces.length, 0);
      } finally {
        fs.rmSync(cfg5.stateFilePath, { force: true });
      }

      // 6. Persistent FLOPScan 503 retries cooldown check once and caps faucet POSTs to 1 instead of 3
      scenario = 'tx_503_degraded';
      txGets = 0;
      postedNonces.length = 0;
      const sleeps6: number[] = [];
      const cfg6 = makeTempConfig(baseUrl);
      try {
        const r6 = await claimTestnetFaucetWithPacing(TEST_SEED_A, cfg6, {
          maxAttempts: 3,
          sleepMs: async (ms) => {
            sleeps6.push(ms);
          },
        });
        assert.equal(r6.claimed, false);
        assert.equal(r6.attempts, 1);
        assert.equal(txGets, 6);
        assert.equal(postedNonces.length, 1);
        assert.deepEqual(sleeps6, [2_500]);
      } finally {
        fs.rmSync(cfg6.stateFilePath, { force: true });
      }

      // 7. Edge queue="busy" (not forwarded) reuses the EXACT same signed nonce and honors short Retry-After + jitter (28-35s)
      scenario = 'edge_queue_busy_reuses_nonce';
      postedNonces.length = 0;
      const sleeps7: number[] = [];
      const cfg7 = makeTempConfig(baseUrl);
      try {
        const r7 = await claimTestnetFaucetWithPacing(TEST_SEED_A, cfg7, {
          maxAttempts: DEFAULT_MAX_EDGE_QUEUE_BUSY_ATTEMPTS,
          sleepMs: async (ms) => {
            sleeps7.push(ms);
          },
        });
        assert.equal(r7.claimed, true);
        assert.equal(r7.attempts, 3);
        assert.equal(postedNonces.length, 3);
        assert.equal(postedNonces[1], postedNonces[0]);
        assert.equal(postedNonces[2], postedNonces[0]);
        assert.equal(sleeps7.length, 2);
        for (const ms of sleeps7) {
          assert.ok(
            ms >= 24_000 && ms <= (24 + DEFAULT_EDGE_QUEUE_BUSY_JITTER_MAX_SEC) * 1000,
            `Expected 24-${24 + DEFAULT_EDGE_QUEUE_BUSY_JITTER_MAX_SEC}s edge queue=busy sleep honoring Retry-After=24, got ${ms}ms`
          );
        }
      } finally {
        fs.rmSync(cfg7.stateFilePath, { force: true });
      }

      // 8. Persistent FLOPScan 503 STILL allows same-nonce retries on unforwarded edge queue="busy" (while capping origin retries to 1)
      scenario = 'tx_503_degraded_edge_queue_busy';
      txGets = 0;
      postedNonces.length = 0;
      const sleeps8: number[] = [];
      const cfg8 = makeTempConfig(baseUrl);
      try {
        const r8 = await claimTestnetFaucetWithPacing(TEST_SEED_A, cfg8, {
          maxAttempts: DEFAULT_MAX_EDGE_QUEUE_BUSY_ATTEMPTS,
          sleepMs: async (ms) => {
            sleeps8.push(ms);
          },
        });
        assert.equal(r8.claimed, true);
        assert.equal(r8.attempts, 3);
        assert.equal(postedNonces.length, 3);
        assert.equal(postedNonces[1], postedNonces[0]);
        assert.equal(postedNonces[2], postedNonces[0]);
        assert.equal(sleeps8[0], 2_500);
        assert.equal(sleeps8.length, 3);
      } finally {
        fs.rmSync(cfg8.stateFilePath, { force: true });
      }
    }
  );
});

test('fee-guard: estimateOpenFeeFromMultiplierRaw, recovery estimate, and floorFlopToStepRaw', () => {
  assert.equal(estimateOpenFeeFromMultiplierRaw(0n), 0n);
  assert.equal(estimateOpenFeeFromMultiplierRaw(-5n), 0n);
  assert.equal(estimateOpenFeeFromMultiplierRaw(10n ** 18n), 11_200_000_000_000_000n);
  // 193.72x observed multiplier -> 2.169664 FLOP conservative estimate (> 2.1445 FLOP live quote)
  const est193 = estimateOpenFeeFromMultiplierRaw(193_720_000_000_000_000_000n);
  assert.equal(est193, 2_169_664_000_000_000_000n);

  // Recovery fallback estimate stays safely above live ~0.01502 FLOP/x timeout fee
  assert.equal(estimateRecoveryFeeFromMultiplierRaw(0n), 0n);
  assert.equal(estimateRecoveryFeeFromMultiplierRaw(10n ** 18n), 16_000_000_000_000_000n);
  assert.ok(estimateRecoveryFeeFromMultiplierRaw(193_720_000_000_000_000_000n) > flopToRaw(2.91));

  // floorFlopToStepRaw never rounds upward past caller cap and preserves 0.1 FLOP steps cleanly
  assert.equal(floorFlopToStepRaw(10.06), flopToRaw(10));
  assert.equal(floorFlopToStepRaw(10.09), flopToRaw(10));
  assert.equal(floorFlopToStepRaw(2.3), flopToRaw(2.3));
  assert.equal(floorFlopToStepRaw(0.3), flopToRaw(0.3));
  assert.equal(floorFlopToStepRaw(0), 0n);
  assert.equal(floorFlopToStepRaw(-1), 0n);
  assert.equal(floorFlopToStepRaw(Number.NaN), 0n);
});

test('fee-guard: computeSafeAutoEscrowRaw sizes 0.1 FLOP steps, prevents overdraft, and aborts spikes', () => {
  const ed = flopToRaw(0.01);
  const balance = flopToRaw(11.5599);
  const maxCap = flopToRaw(25);

  // 1. 71.3x multiplier -> ~0.799 FLOP open fee -> 1.30x reserve (~1.20 FLOP) -> 10.3 FLOP escrow
  const res71 = computeSafeAutoEscrowRaw({
    freeRaw: balance,
    existentialDepositRaw: ed,
    nextFeeMultiplierRaw: 71_300_000_000_000_000_000n,
    maxCapRaw: maxCap,
  });
  assert.equal(res71.ok, true);
  if (res71.ok) {
    assert.equal(res71.escrowFlop, 10.3);
    assert.equal(res71.escrowRaw, flopToRaw(10.3));
    assert.ok(res71.escrowRaw + res71.estimatedFeeRaw + ed <= balance);
  }

  // 2. 193.72x multiplier -> ~2.17 FLOP open fee -> 1.30x reserve (~2.98 FLOP) -> sizes 8.5 FLOP escrow
  const res193 = computeSafeAutoEscrowRaw({
    freeRaw: balance,
    existentialDepositRaw: ed,
    nextFeeMultiplierRaw: 193_720_000_000_000_000_000n,
    maxCapRaw: maxCap,
  });
  assert.equal(res193.ok, true);
  if (res193.ok) {
    assert.equal(res193.escrowFlop, 8.5);
    assert.equal(res193.escrowRaw, flopToRaw(8.5));
    assert.ok(res193.escrowRaw + res193.safetyReserveRaw <= balance);
    assert.equal(
      res193.safetyReserveRaw,
      computeDynamicFeeReserveRaw({
        estimatedFeeRaw: res193.estimatedFeeRaw,
        existentialDepositRaw: ed,
      })
    );
  }

  // 3. 380x runtime 1014047 valley (~4.26 FLOP <= 5.0 FLOP default max) with 12.53 FLOP balance -> sizes 6.8 FLOP safely
  const res380 = computeSafeAutoEscrowRaw({
    freeRaw: flopToRaw(12.53),
    existentialDepositRaw: ed,
    nextFeeMultiplierRaw: 380_000_000_000_000_000_000n,
    maxCapRaw: maxCap,
  });
  assert.equal(res380.ok, true);
  if (res380.ok) {
    assert.equal(res380.escrowFlop, 6.8);
    assert.equal(res380.escrowRaw, flopToRaw(6.8));
    assert.ok(res380.escrowRaw + res380.safetyReserveRaw <= flopToRaw(12.53));
  }

  // 4. 500x extreme fee spike (~5.60 FLOP > 5.0 FLOP default max) -> FEE_SPIKE abort before submit
  const res500 = computeSafeAutoEscrowRaw({
    freeRaw: flopToRaw(12.53),
    existentialDepositRaw: ed,
    nextFeeMultiplierRaw: 500_000_000_000_000_000_000n,
    maxCapRaw: maxCap,
  });
  assert.equal(res500.ok, false);
  if (!res500.ok) {
    assert.equal(res500.code, 'FEE_SPIKE');
    assert.ok(res500.estimatedFeeRaw > flopToRaw(DEFAULT_MAX_OPEN_FEE_FLOP));
  }

  // 5. Low balance (2.5 FLOP) at 193.72x multiplier -> INSUFFICIENT_BALANCE abort before submit
  const resLow = computeSafeAutoEscrowRaw({
    freeRaw: flopToRaw(2.5),
    existentialDepositRaw: ed,
    nextFeeMultiplierRaw: 193_720_000_000_000_000_000n,
    maxCapRaw: maxCap,
  });
  assert.equal(resLow.ok, false);
  if (!resLow.ok) {
    assert.equal(resLow.code, 'INSUFFICIENT_BALANCE');
  }

  // 5. Large balance caps cleanly at maxCapRaw
  const resCapped = computeSafeAutoEscrowRaw({
    freeRaw: flopToRaw(50),
    existentialDepositRaw: ed,
    nextFeeMultiplierRaw: 71_300_000_000_000_000_000n,
    maxCapRaw: maxCap,
  });
  assert.equal(resCapped.ok, true);
  if (resCapped.ok) {
    assert.equal(resCapped.escrowFlop, 25);
    assert.equal(resCapped.escrowRaw, flopToRaw(25));
  }
});

test('fee-guard: computeOpeningRequiredRaw mirrors SDK pallet floors, preserveAccount, frozen free, and +20% headroom', () => {
  const ed = flopToRaw(0.01);
  const fee = flopToRaw(2.1445);
  const bufferedFee = fee + (fee * 2_000n) / 10_000n;
  const maxFlop = flopToRaw(8.6);

  // 1. Exact SDK Expendable semantics when consumers=0 (canDropProvider=true) and preserveAccount not set
  const expendable = computeOpeningRequiredRaw({
    maxFlopRaw: maxFlop,
    feeRaw: fee,
    existentialDepositRaw: ed,
    reservedRaw: 0n,
    frozenRaw: 0n,
    consumers: 0n,
    providers: 1n,
  });
  assert.equal(expendable, bufferedFee + maxFlop);

  // 2. With preserveAccount=true (used by live bot), ED is always preserved even when consumers=0
  const preserved = computeOpeningRequiredRaw({
    maxFlopRaw: maxFlop,
    feeRaw: fee,
    existentialDepositRaw: ed,
    reservedRaw: 0n,
    frozenRaw: 0n,
    consumers: 0n,
    providers: 1n,
    preserveAccount: true,
  });
  assert.equal(preserved, bufferedFee + maxFlop + ed);
  assert.ok(preserved <= flopToRaw(11.5599));

  // 3. When consumers > 0 and providers <= 1, pallet requires ED even without preserveAccount
  const withConsumer = computeOpeningRequiredRaw({
    maxFlopRaw: maxFlop,
    feeRaw: fee,
    existentialDepositRaw: ed,
    reservedRaw: 0n,
    frozenRaw: 0n,
    consumers: 1n,
    providers: 1n,
  });
  assert.equal(withConsumer, bufferedFee + maxFlop + ed);

  // 4. When providers > 1, canDropProvider is true even with consumers > 0
  const multiProvider = computeOpeningRequiredRaw({
    maxFlopRaw: maxFlop,
    feeRaw: fee,
    existentialDepositRaw: ed,
    reservedRaw: 0n,
    frozenRaw: 0n,
    consumers: 1n,
    providers: 2n,
  });
  assert.equal(multiProvider, bufferedFee + maxFlop);

  // 5. Unreserved frozen balance increases escrow floor
  const withFrozen = computeOpeningRequiredRaw({
    maxFlopRaw: maxFlop,
    feeRaw: fee,
    existentialDepositRaw: ed,
    reservedRaw: flopToRaw(1),
    frozenRaw: flopToRaw(2.5), // 1.5 FLOP frozenFree > 0.01 FLOP ED
    consumers: 1n,
    providers: 1n,
  });
  assert.equal(withFrozen - preserved, flopToRaw(1.5) - ed);

  // 6. Zero fee + zero escrow + canDropProvider requires 0n
  assert.equal(
    computeOpeningRequiredRaw({
      maxFlopRaw: 0n,
      feeRaw: 0n,
      existentialDepositRaw: ed,
      reservedRaw: 0n,
      frozenRaw: 0n,
      consumers: 0n,
      providers: 1n,
    }),
    0n
  );

  const err = new PreflightFeeAbortError('FEE_SPIKE', 'test spike');
  assert.equal(err.abortedBeforeSubmit, true);
  assert.equal(err.code, 'FEE_SPIKE');
});

test('fee-guard: evaluateRecoveryProfitability blocks net-negative and >50%/75% recovery gas burns', () => {
  const escrow = flopToRaw(6.3);

  // 1. Live runtime 1014047 congestion: 14.17 FLOP timeout fee vs 6.3 FLOP escrow -> MUST abort (net-negative!)
  const congested = evaluateRecoveryProfitability({
    escrowRaw: escrow,
    feeRaw: flopToRaw(14.1679),
    maxFeeShareBps: DEFAULT_MAX_REFUND_FEE_SHARE_BPS,
  });
  assert.equal(congested.economical, false);
  assert.ok(congested.estimatedNetRecoveryRaw < 0n);
  assert.match(congested.reason ?? '', /net-negative recovery aborted/);

  // 2. High fee still below escrow but > 50% cap (e.g. 3.5 FLOP -> 3.85 buffered > 3.15 cap) -> abort refund
  const aboveHalfCap = evaluateRecoveryProfitability({
    escrowRaw: escrow,
    feeRaw: flopToRaw(3.5),
    maxFeeShareBps: DEFAULT_MAX_REFUND_FEE_SHARE_BPS,
  });
  assert.equal(aboveHalfCap.economical, false);
  assert.equal(aboveHalfCap.maxAllowedFeeRaw, flopToRaw(3.15));
  assert.match(aboveHalfCap.reason ?? '', /exceeds 50% cap/);

  // 3. Same 3.5 FLOP fee for voucher-minting finalize (75% cap = 4.725 FLOP) -> allowed (3.85 <= 4.725)
  const finalizeAllowed = evaluateRecoveryProfitability({
    escrowRaw: escrow,
    feeRaw: flopToRaw(3.5),
    maxFeeShareBps: DEFAULT_MAX_FINALIZE_FEE_SHARE_BPS,
  });
  assert.equal(finalizeAllowed.economical, true);
  assert.ok(finalizeAllowed.estimatedNetRecoveryRaw > 0n);

  // 4. Normal post-fix fee (0.02 FLOP -> 0.022 buffered vs 6.3 escrow) -> clearly economical (+6.278 FLOP net)
  const normal = evaluateRecoveryProfitability({
    escrowRaw: escrow,
    feeRaw: flopToRaw(0.02),
    maxFeeShareBps: DEFAULT_MAX_REFUND_FEE_SHARE_BPS,
  });
  assert.equal(normal.economical, true);
  assert.equal(normal.bufferedFeeRaw, flopToRaw(0.022));
  assert.equal(normal.estimatedNetRecoveryRaw, flopToRaw(6.278));

  // 5. Boundary: exact 50% buffered fee (3.15 FLOP when headroom=0) is allowed, +1 atom is rejected
  const exactHalf = evaluateRecoveryProfitability({
    escrowRaw: escrow,
    feeRaw: flopToRaw(3.15),
    headroomBps: 0n,
    maxFeeShareBps: DEFAULT_MAX_REFUND_FEE_SHARE_BPS,
  });
  assert.equal(exactHalf.economical, true);
  const oneAtomOver = evaluateRecoveryProfitability({
    escrowRaw: escrow,
    feeRaw: flopToRaw(3.15) + 1n,
    headroomBps: 0n,
    maxFeeShareBps: DEFAULT_MAX_REFUND_FEE_SHARE_BPS,
  });
  assert.equal(oneAtomOver.economical, false);

  // 6. Clamping: even if caller passes maxFeeShareBps >= 10000, bufferedFee >= escrowRaw is ALWAYS rejected
  const clamped = evaluateRecoveryProfitability({
    escrowRaw: escrow,
    feeRaw: escrow,
    headroomBps: 0n,
    maxFeeShareBps: 20_000n,
  });
  assert.equal(clamped.economical, false);

  // 7. Zero escrow is always rejected
  const zeroEscrow = evaluateRecoveryProfitability({
    escrowRaw: 0n,
    feeRaw: flopToRaw(0.01),
  });
  assert.equal(zeroEscrow.economical, false);

  const recErr = new PreflightFeeAbortError('RECOVERY_UNECONOMICAL', 'test recovery guard');
  assert.equal(recErr.abortedBeforeSubmit, true);
  assert.equal(recErr.code, 'RECOVERY_UNECONOMICAL');

  const sdkFeeErr = Object.assign(new Error('direct session open refused: chain fee multiplier 60x exceeds ceiling 50x'), {
    name: 'FeeMultiplierExceededError',
    code: 'FEE_MULTIPLIER_EXCEEDED',
  });
  assert.equal(isSdkFeeMultiplierExceededError(sdkFeeErr), true);
  assert.equal(isSdkFeeMultiplierExceededError(new Error('unrelated error')), false);
  assert.equal(isSdkFeeMultiplierExceededError(null), false);
});

test('G_n optimization: computeOfferTightEscrowRaw and classifyHistoricalMiners', () => {
  // 1. Low fee (1x = 0.0112 FLOP) + 0.45 FLOP 14B offer -> tight 1.0 FLOP (never overpays 37.3 FLOP!)
  const lowFee = computeOfferTightEscrowRaw({
    offerMinEscrowRaw: flopToRaw(0.45),
    maxSpendableRaw: flopToRaw(37.3),
    estimatedFeeRaw: flopToRaw(0.0112),
  });
  assert.equal(lowFee.ok, true);
  if (lowFee.ok) {
    assert.equal(lowFee.escrowRaw, flopToRaw(1.0));
    assert.equal(lowFee.escrowFlop, 1.0);
  }

  // 2. Moderate fee (14.5x = 0.1626 FLOP) + 0.45 FLOP offer -> 1.0 FLOP tight floor (3x fee = 0.49 < 1.0 floor)
  const modFee = computeOfferTightEscrowRaw({
    offerMinEscrowRaw: flopToRaw(0.45),
    maxSpendableRaw: flopToRaw(37.3),
    estimatedFeeRaw: flopToRaw(0.1626),
  });
  assert.equal(modFee.ok, true);
  if (modFee.ok) {
    assert.equal(modFee.escrowRaw, flopToRaw(1.0));
    assert.equal(modFee.escrowFlop, 1.0);
  }

  // 3. Fractional GPUPark-style minEscrow (3.000000020000000001 FLOP) rounds up cleanly to 3.1 FLOP
  const fractional = computeOfferTightEscrowRaw({
    offerMinEscrowRaw: 3_000_000_020_000_000_001n,
    maxSpendableRaw: flopToRaw(10),
    estimatedFeeRaw: flopToRaw(0.0112),
  });
  assert.equal(fractional.ok, true);
  if (fractional.ok) {
    assert.equal(fractional.escrowRaw, flopToRaw(3.1));
    assert.ok(fractional.escrowRaw >= 3_000_000_020_000_000_001n);
  }

  // 4. Small remaining budget (1.2 FLOP) clamps cleanly without stranding funds when 3x fee floor (1.5 FLOP) exceeds budget
  const clamped = computeOfferTightEscrowRaw({
    offerMinEscrowRaw: flopToRaw(0.45),
    maxSpendableRaw: flopToRaw(1.2),
    estimatedFeeRaw: flopToRaw(0.5),
  });
  assert.equal(clamped.ok, true);
  if (clamped.ok) {
    assert.equal(clamped.escrowRaw, flopToRaw(1.2));
  }

  // 5. Offer exceeding spendable budget fails cleanly
  const tooBig = computeOfferTightEscrowRaw({
    offerMinEscrowRaw: flopToRaw(6.5),
    maxSpendableRaw: flopToRaw(5.0),
    estimatedFeeRaw: flopToRaw(0.0112),
  });
  assert.equal(tooBig.ok, false);

  // 6. classifyHistoricalMiners blacklists miners whose latest terminal channel timed out,
  //    ignores non-terminal 'open' channels so prior timeouts are never masked, and forgives newer settlements
  const classified = classifyHistoricalMiners([
    { miner: '5MinerBad', status: 'open', openedBlock: 1334345 },
    { miner: '5MinerBad', status: 'timedout', openedBlock: 1273603 },
    { miner: '5MinerBad2', status: 'timedout', openedBlock: 1311778 },
    { miner: '5MinerRecovered', status: 'settled', openedBlock: 1300000 },
    { miner: '5MinerRecovered', status: 'timedout', openedBlock: 1200000 },
    { miner: '5MinerRegressed', status: 'timedout', openedBlock: 1290000 },
    { miner: '5MinerRegressed', status: 'settled', openedBlock: 1100000 },
    { miner: '5MinerGood1', status: 'settled', openedBlock: 1275489 },
    { miner: '5MinerGood2', status: 'settled', openedBlock: 1215869 },
    { miner: '5MinerGood3', status: 'settled', openedBlock: 1148187 },
  ]);
  assert.deepEqual(classified.timedoutMiners, ['5MinerBad2', '5MinerRegressed', '5MinerBad']);
  assert.deepEqual(classified.avoidMiners, ['5MinerRecovered', '5MinerGood1', '5MinerGood2']);
});

test('async faucet queue: sends async:true, polls HTTP 202 receipt with Bearer auth, handles 503 queue busy, and settles 2x grant', async () => {
  const receiptHex = '0x' + 'ab'.repeat(16);
  let postAsyncFlag = false;
  let statusCalls = 0;
  let sawBearerAuth = false;

  await withMockServer(
    (req, res) => {
      const url = req.url || '/';
      if (url === '/chain') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            network: 'testnet',
            genesisHash: FLOP_TESTNET_GENESIS_HASH,
            asyncClaims: true,
          })
        );
        return;
      }
      if (url === '/health') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            ready: true,
            dependencies: {
              signer: { ok: true },
              indexer: { ok: true },
              signing: { held: false },
              funding: { faucet: { status: 'open' } },
            },
          })
        );
        return;
      }
      if (url === '/limits') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            network: 'testnet',
            faucet: {
              status: 'open',
              signer: FLOP_TESTNET_FAUCET_SIGNER,
              agent: {
                claimPath: '/v1/testnet/agent-claims',
                refillSpendMultiplier: 2,
                rolling24HourCapFlop: 1000,
              },
            },
          })
        );
        return;
      }
      if (url.includes('/transactions')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify([]));
        return;
      }
      if (url === '/v1/testnet/agent-claims' && req.method === 'POST') {
        const chunks: Buffer[] = [];
        req.on('data', (c: Buffer) => chunks.push(c));
        req.on('end', () => {
          const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { async?: boolean };
          postAsyncFlag = body.async === true;
          res.writeHead(202, { 'Content-Type': 'application/json', 'Retry-After': '2' });
          res.end(JSON.stringify({ success: false, status: 'pending', receipt: receiptHex }));
        });
        return;
      }
      if (url === '/v1/testnet/agent-claims/status' && req.method === 'GET') {
        statusCalls++;
        if (req.headers.authorization === `Bearer ${receiptHex}`) {
          sawBearerAuth = true;
        }
        if (statusCalls === 1) {
          res.writeHead(503, { 'Content-Type': 'application/json', 'Retry-After': '2' });
          res.end(JSON.stringify({ queue: 'busy', error: 'status queue busy' }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            success: true,
            amount: 80,
            txHash: '0x' + 'ef'.repeat(32),
            status: 'included',
          })
        );
        return;
      }
      res.writeHead(404);
      res.end();
    },
    async (baseUrl) => {
      const cfg: FlopTestnetEnvConfig = {
        network: 'testnet',
        rpcUrl: 'wss://testnet.flop.network',
        gatewayUrl: '',
        faucetUrl: baseUrl,
        explorerUrl: baseUrl,
        roomName: 'd-lesnak1',
        technocoreUrl: 'https://technocore.chat',
        stateFilePath: path.join(os.tmpdir(), `flop-async-test-${Date.now()}.json`),
      };
      const sleeps: number[] = [];
      try {
        const r = await claimTestnetFaucetWithPacing(TEST_SEED_A, cfg, {
          maxAttempts: 2,
          sleepMs: async (ms) => {
            sleeps.push(ms);
          },
        });
        assert.equal(postAsyncFlag, true);
        assert.equal(sawBearerAuth, true);
        assert.equal(statusCalls, 2);
        assert.equal(r.claimed, true);
        assert.equal(r.outcome, 'accepted');
        assert.equal(r.amount, 80);
        assert.equal(r.transferStatus, 'included');
        assert.equal(r.txHash, '0x' + 'ef'.repeat(32));
        assert.deepEqual(sleeps, [2_000, 2_000]);
      } finally {
        fs.rmSync(cfg.stateFilePath, { force: true });
      }
    }
  );
});

test('stale RPC replica guard: evaluateRpcNodeFreshness rejects syncing, lagging, and stale heads', () => {
  const now = 1_797_126_710_000;

  // 1. Live incident reproduction: syncing replica 444s behind head
  const syncing = evaluateRpcNodeFreshness({
    isSyncing: true,
    bestBlock: 1_335_842n,
    finalizedBlock: 1_335_691n,
    blockTimestampMs: now - 444_000,
    nowMs: now,
  });
  assert.equal(syncing.fresh, false);
  assert.match(syncing.reason ?? '', /isSyncing=true/);

  // 2. Non-syncing replica whose bestBlock lags behind a previously observed block
  const behindBest = evaluateRpcNodeFreshness({
    isSyncing: false,
    bestBlock: 1_335_900n,
    finalizedBlock: 1_335_895n,
    blockTimestampMs: now - 5_000,
    nowMs: now,
    minBlockNumber: 1_336_000n,
  });
  assert.equal(behindBest.fresh, false);
  assert.match(behindBest.reason ?? '', /behind known block/);

  // 3. Non-syncing replica whose finalizedBlock regressed below a previously observed finalized block
  const behindFin = evaluateRpcNodeFreshness({
    isSyncing: false,
    bestBlock: 1_336_060n,
    finalizedBlock: 1_335_800n,
    blockTimestampMs: now - 3_000,
    nowMs: now,
    minFinalizedBlock: 1_335_933n,
  });
  assert.equal(behindFin.fresh, false);
  assert.match(behindFin.reason ?? '', /behind known finalized/);

  // 4. Stale timestamp (> 90s old) even if isSyncing=false and no minBlockNumber set
  const staleAge = evaluateRpcNodeFreshness({
    isSyncing: false,
    bestBlock: 1_336_000n,
    finalizedBlock: 1_335_997n,
    blockTimestampMs: now - 150_000,
    nowMs: now,
  });
  assert.equal(staleAge.fresh, false);
  assert.match(staleAge.reason ?? '', /stale/);

  // 5. Healthy synced replica passes cleanly
  const healthy = evaluateRpcNodeFreshness({
    isSyncing: false,
    bestBlock: 1_336_068n,
    finalizedBlock: 1_336_065n,
    blockTimestampMs: now - 3_000,
    nowMs: now,
    minBlockNumber: 1_336_060n,
    minFinalizedBlock: 1_335_933n,
  });
  assert.equal(healthy.fresh, true);
  assert.equal(healthy.ageMs, 3_000);
});

test('ambiguous settlement reconciliation: confirms settled channels after SDK RECONCILIATION_UNKNOWN without false positives', async () => {
  const channelId = '0x867b18d0f98ff20a8b6fb9c3679e74fca687bb897fd2fc6d8fa22564b0562c65';
  const escrowRaw = flopToRaw(1.3);

  // 1. Error classifier matches SDK 0.17.1 RECONCILIATION_UNKNOWN diagnostics & cause chains, ignores pre-open errors
  assert.equal(
    isAmbiguousSettlementError(
      new Error('cooperative settlement outcome unknown'),
      {
        version: 1,
        failure: { stage: 'settlement', code: 'RECONCILIATION_UNKNOWN' },
        recovery: { stage: 'cooperative_settlement', code: 'RECONCILIATION_UNKNOWN', outcome: 'unknown' },
      } as unknown as Parameters<typeof isAmbiguousSettlementError>[1]
    ),
    true
  );
  assert.equal(
    isAmbiguousSettlementError(
      new Error('wrapper', { cause: new Error('cooperative close and reconciliation failed') }),
      null
    ),
    true
  );
  assert.equal(
    isAmbiguousSettlementError(new Error('OfferExpired: no live signed offer matches'), null),
    false
  );

  // 2. Exact #49052483647 reproduction: poll 1 sees 'open', poll 2 sees FLOPScan 'settled'
  let chPoll = 0;
  const sleepsA: number[] = [];
  const resSettled = await reconcileAmbiguousChannelSettlement({
    explorerUrl: 'https://testnet.flopscan.io',
    address: '5AgentTest',
    channelIdHex: channelId,
    escrowRaw,
    openedMinBlock: 1_335_830n,
    verifiedGn: 34_813n,
    maxPolls: 3,
    pollDelayMs: 4_000,
    sleepMs: async (ms) => {
      sleepsA.push(ms);
    },
    fetchChannels: async () => {
      chPoll++;
      return {
        ok: true,
        channels: [
          {
            channelId,
            miner: '5MinerGood',
            status: chPoll === 1 ? 'open' : 'settled',
            escrow: escrowRaw.toString(),
            openedBlock: 1_335_835,
            statusBlockNumber: chPoll === 1 ? undefined : 1_335_930,
            aggregateGn: chPoll === 1 ? null : '34813',
            minerPaid: chPoll === 1 ? null : escrowRaw.toString(),
          },
        ],
      };
    },
    readRpcChannelState: async () => (chPoll === 1 ? 'open' : 'absent'),
  });
  assert.equal(resSettled.outcome, 'settled');
  assert.equal(resSettled.via, 'flopscan_channel');
  assert.equal(resSettled.aggregateGn, '34813');
  assert.equal(resSettled.statusBlockNumber, 1_335_930);
  assert.deepEqual(sleepsA, [4_000]);

  // 3. FLOPScan compute-channels 503 fallback: finalized RPC 'absent' + matching post-open agent voucher mint
  const resFallback = await reconcileAmbiguousChannelSettlement({
    explorerUrl: 'https://testnet.flopscan.io',
    address: '5AgentTest',
    channelIdHex: channelId,
    escrowRaw,
    openedMinBlock: 1_335_900n,
    verifiedGn: 34_813n,
    maxPolls: 2,
    pollDelayMs: 1_000,
    sleepMs: async () => {},
    fetchChannels: async () => ({ ok: false, channels: [], error: 'HTTP 503' }),
    readRpcChannelState: async () => 'absent',
    fetchVouchers: async () => ({
      ok: true,
      status: 200,
      data: {
        address: '5AgentTest',
        streams: [],
        recent: [
          { blockNumber: 1_335_930, instrument: 'flop', source: 'agent', units: escrowRaw.toString() },
        ],
      },
    }),
  });
  assert.equal(resFallback.outcome, 'settled');
  assert.equal(resFallback.via, 'flopscan_voucher_and_rpc');
  assert.equal(resFallback.aggregateGn, '34813');
  assert.equal(resFallback.statusBlockNumber, 1_335_930);

  // 4. Zero false positives: prior session's voucher mint at block < openedMinBlock MUST NOT match new session
  const resNoFalsePositive = await reconcileAmbiguousChannelSettlement({
    explorerUrl: 'https://testnet.flopscan.io',
    address: '5AgentTest',
    channelIdHex: channelId,
    escrowRaw,
    openedMinBlock: 1_335_931n,
    verifiedGn: 34_813n,
    maxPolls: 2,
    pollDelayMs: 0,
    sleepMs: async () => {},
    fetchChannels: async () => ({ ok: false, channels: [], error: 'HTTP 503' }),
    readRpcChannelState: async () => 'absent',
    fetchVouchers: async () => ({
      ok: true,
      status: 200,
      data: {
        address: '5AgentTest',
        streams: [],
        recent: [
          { blockNumber: 1_335_930, instrument: 'flop', source: 'agent', units: escrowRaw.toString() },
        ],
      },
    }),
  });
  assert.equal(resNoFalsePositive.outcome, 'unknown');

  // 5. Genuinely open channel stays 'open' (preserving fail-safe non-overlap stop)
  const resOpen = await reconcileAmbiguousChannelSettlement({
    explorerUrl: 'https://testnet.flopscan.io',
    address: '5AgentTest',
    channelIdHex: channelId,
    escrowRaw,
    openedMinBlock: 1_335_900n,
    maxPolls: 2,
    pollDelayMs: 0,
    sleepMs: async () => {},
    fetchChannels: async () => ({
      ok: true,
      channels: [
        { channelId, miner: '5MinerHung', status: 'open', escrow: escrowRaw.toString(), openedBlock: 1_335_910 },
      ],
    }),
  });
  assert.equal(resOpen.outcome, 'open');

  // 6. Unilateral 'settling' and terminal 'timedout' return immediately without misreporting 'settled'
  const resSettling = await reconcileAmbiguousChannelSettlement({
    explorerUrl: 'https://testnet.flopscan.io',
    address: '5AgentTest',
    channelIdHex: channelId,
    escrowRaw,
    openedMinBlock: 1_335_900n,
    maxPolls: 3,
    pollDelayMs: 0,
    sleepMs: async () => {},
    fetchChannels: async () => ({
      ok: true,
      channels: [
        { channelId, miner: '5MinerUnilateral', status: 'settling', escrow: escrowRaw.toString(), openedBlock: 1_335_910 },
      ],
    }),
  });
  assert.equal(resSettling.outcome, 'settling');

  const resTimedout = await reconcileAmbiguousChannelSettlement({
    explorerUrl: 'https://testnet.flopscan.io',
    address: '5AgentTest',
    channelIdHex: channelId,
    escrowRaw,
    openedMinBlock: 1_335_900n,
    maxPolls: 3,
    pollDelayMs: 0,
    sleepMs: async () => {},
    fetchChannels: async () => ({
      ok: true,
      channels: [
        { channelId, miner: '5MinerBad', status: 'timedout', escrow: escrowRaw.toString(), openedBlock: 1_335_910 },
      ],
    }),
  });
  assert.equal(resTimedout.outcome, 'timedout');
});

test('settlement throughput tuning: 96-token fast-reply 96-turn 80m deep default, 148k context cap, 92m cycle budget, 10.5 FLOP cap, 48-slice adaptive escrow, P_active value density, unused-nonce filter, and burst-cap ranking', () => {
  assert.equal(DEFAULT_DIRECT_SESSION_MAX_TOKENS, 96);
  assert.equal(DEFAULT_MULTI_TURN_MAX_TURNS, 96);
  assert.equal(DEFAULT_MULTI_TURN_BUDGET_MS, 4_800_000);
  assert.equal(DEFAULT_CYCLE_BUDGET_MS, 92 * 60_000);
  assert.ok(
    DEFAULT_CYCLE_BUDGET_MS - DEFAULT_MULTI_TURN_CLOSE_TIMEOUT_MS >= DEFAULT_MULTI_TURN_BUDGET_MS,
    'Cycle budget minus close timeout must preserve the full 80m deep session turn budget'
  );
  assert.equal(DEFAULT_MAX_MULTI_TURN_CONTEXT_CHARS, 124_000);
  assert.equal(DEFAULT_MAX_AUTO_ESCROW_PER_SESSION_FLOP, 10.5);
  assert.equal(DEFAULT_ADAPTIVE_CLEAR_DIVISOR, 48n);
  assert.equal(DEFAULT_PREFERRED_MAX_DURATION_BLOCKS, 1_800n);
  assert.equal(MIN_FAST_SETTLEMENT_CAP_GFLOPS, 120n);

  const agent = '5AgentSelf11111111111111111111111111111111111111';
  const slowDustMiner = '5SlowDustMiner1111111111111111111111111111111111';
  const medTightMiner = '5MedTightMiner1111111111111111111111111111111111';
  const fastTightMiner = '5FastTightMiner111111111111111111111111111111111';
  const fastExpensiveMiner = '5FastExpensive1111111111111111111111111111111111';

  const offers: IndexerSessionOfferRow[] = [
    makeOffer({ miner: slowDustMiner, model: 'qwen/qwen3-14b', minEscrowFlop: 0.01 }),
    makeOffer({ miner: medTightMiner, model: 'qwen/qwen3-14b', minEscrowFlop: 0.45 }),
    makeOffer({ miner: fastTightMiner, model: 'qwen/qwen3-14b', minEscrowFlop: 1.0 }),
    makeOffer({ miner: fastExpensiveMiner, model: 'qwen/qwen3-14b', minEscrowFlop: 6.5 }),
  ];

  // 1. Sub-1-FLOP offers tie at 1.0 FLOP effective escrow; highest calibratedCap wins (450G/s > 200G/s > 60G/s)
  //    while still strictly beating expensive 6.5 FLOP offer (even if cap is higher).
  const pick1 = selectDirectSessionOffer(offers, {
    agentAddress: agent,
    maxFlopRaw: flopToRaw(10),
    minExpiryBlock: 586000n,
    minerBurstCaps: {
      [slowDustMiner]: 60n,
      [medTightMiner]: 200n,
      [fastTightMiner]: 450n,
      [fastExpensiveMiner]: 900n,
    },
  });
  assert.equal(pick1?.miner, fastTightMiner);
  assert.equal(pick1?.calibratedCap, 450n);

  // 2. Used-nonce filter skips consumed on-chain offers and jumps straight to the next unused fast miner
  const fastNonce = offers[2].offer.nonce;
  const pickUnused = selectDirectSessionOffer(offers, {
    agentAddress: agent,
    maxFlopRaw: flopToRaw(10),
    minExpiryBlock: 586000n,
    minerBurstCaps: {
      [slowDustMiner]: 60n,
      [medTightMiner]: 200n,
      [fastTightMiner]: 450n,
      [fastExpensiveMiner]: 900n,
    },
    usedOfferKeys: new Set([`${fastTightMiner}:${fastNonce}`]),
  });
  assert.equal(pickUnused?.miner, medTightMiner);

  // 3. Slow miner (< 120 G/s) is deprioritized behind a fast 1.5 FLOP miner to avoid 17m+ waitForSettlement traps
  const fastSlightlyHigher = '5Fast15Flop1111111111111111111111111111111111111';
  const pick2 = selectDirectSessionOffer(
    [
      makeOffer({ miner: slowDustMiner, model: 'qwen/qwen3-14b', minEscrowFlop: 0.01 }),
      makeOffer({ miner: fastSlightlyHigher, model: 'qwen/qwen3-14b', minEscrowFlop: 1.5 }),
    ],
    {
      agentAddress: agent,
      maxFlopRaw: flopToRaw(10),
      minExpiryBlock: 586000n,
      minerBurstCaps: {
        [slowDustMiner]: 60n,
        [fastSlightlyHigher]: 400n,
      },
    }
  );
  assert.equal(pick2?.miner, fastSlightlyHigher);
  assert.equal(pick2?.calibratedCap, 400n);

  // 4. Adaptive wallet-balance escrow scaling (free / 48, 6 FLOP cap) splits 100 FLOP grants across ~48 tight multi-turn sessions
  const smallBal = computeOfferTightEscrowRaw({
    offerMinEscrowRaw: flopToRaw(0.45),
    maxSpendableRaw: flopToRaw(6),
    estimatedFeeRaw: flopToRaw(0.05),
    walletFreeRaw: flopToRaw(10),
  });
  assert.equal(smallBal.ok, true);
  if (smallBal.ok) assert.equal(smallBal.escrowFlop, 1.0);

  const curBal = computeOfferTightEscrowRaw({
    offerMinEscrowRaw: flopToRaw(0.45),
    maxSpendableRaw: flopToRaw(6),
    estimatedFeeRaw: flopToRaw(0.05),
    walletFreeRaw: flopToRaw(72),
  });
  assert.equal(curBal.ok, true);
  if (curBal.ok) assert.equal(curBal.escrowFlop, 1.5);

  const refill100 = computeOfferTightEscrowRaw({
    offerMinEscrowRaw: flopToRaw(0.45),
    maxSpendableRaw: flopToRaw(6),
    estimatedFeeRaw: flopToRaw(0.22),
    walletFreeRaw: flopToRaw(100),
  });
  assert.equal(refill100.ok, true);
  if (refill100.ok) assert.equal(refill100.escrowFlop, 2.1);

  const capHigh = computeOfferTightEscrowRaw({
    offerMinEscrowRaw: flopToRaw(0.45),
    maxSpendableRaw: flopToRaw(6),
    estimatedFeeRaw: flopToRaw(0.05),
    walletFreeRaw: flopToRaw(300),
  });
  assert.equal(capHigh.ok, true);
  if (capHigh.ok) assert.equal(capHigh.escrowFlop, 6.0);

  // 5. Runtime 1014057 G_n priority: 32B-FP8 (~2.3x G_n/token) outranks 14B when affordable, falling back to 14B when excluded
  const miner32b = '5Miner32bFp8111111111111111111111111111111111111';
  const offer32b: IndexerSessionOfferRow = {
    ...makeOffer({ miner: miner32b, model: 'qwen/qwen3-32b-fp8', minEscrowFlop: 2.0 }),
    endpoint: 'https://m1.r2d2-flop.com',
    indexerUrl: 'https://hayesfloptribe.com',
  };
  const offer14b: IndexerSessionOfferRow = {
    ...makeOffer({ miner: fastTightMiner, model: 'qwen/qwen3-14b', minEscrowFlop: 1.0 }),
    endpoint: 'https://m2.r2d2-flop.com',
    indexerUrl: 'https://hayesfloptribe.com',
  };
  const pick32b = selectDirectSessionOffer([offer14b, offer32b], {
    agentAddress: agent,
    maxFlopRaw: flopToRaw(12),
    minExpiryBlock: 586000n,
  });
  assert.equal(pick32b?.miner, miner32b);
  assert.equal(pick32b?.model, 'qwen/qwen3-32b-fp8');

  const pickFallback14b = selectDirectSessionOffer([offer14b, offer32b], {
    agentAddress: agent,
    maxFlopRaw: flopToRaw(12),
    minExpiryBlock: 586000n,
    excludeMiners: [miner32b],
  });
  assert.equal(pickFallback14b?.miner, fastTightMiner);
  assert.equal(pickFallback14b?.model, 'qwen/qwen3-14b');
});

test('indexer SDK filter probe: detects broken ?model=0x hash filtering vs compatible indexers', async () => {
  let returnEmptyOnModelFilter = true;
  await withMockServer(
    (req, res) => {
      const parsed = new URL(req.url || '/', 'http://127.0.0.1');
      if (parsed.pathname === '/api/session-offers') {
        const hasHexModel = (parsed.searchParams.get('model') || '').startsWith('0x');
        res.writeHead(200, { 'Content-Type': 'application/json' });
        if (hasHexModel && returnEmptyOnModelFilter) {
          res.end(JSON.stringify({ data: [] }));
        } else {
          res.end(JSON.stringify({ data: [{ offer: { miner: '5TestMiner' } }] }));
        }
        return;
      }
      res.writeHead(404);
      res.end();
    },
    async (baseUrl) => {
      const broken = await probeIndexerSdkModelHashFilter(baseUrl, {
        miner: '5TestMiner',
        modelHash: '0x' + '4f'.repeat(32),
      });
      assert.equal(broken.compatible, false);
      assert.equal(broken.status, 200);
      assert.equal(broken.matchedCount, 0);

      returnEmptyOnModelFilter = false;
      const healthy = await probeIndexerSdkModelHashFilter(baseUrl, {
        miner: '5TestMiner',
        modelHash: '0x' + '4f'.repeat(32),
      });
      assert.equal(healthy.compatible, true);
      assert.equal(healthy.status, 200);
      assert.equal(healthy.matchedCount, 1);
    }
  );
});

test('organic task diversity: stateless calls rotate across 18 topics with live telemetry and zero prompt bloat', () => {
  const seenTopics = new Set<string>();
  const seenIds = new Set<string>();
  const seenPrompts = new Set<string>();

  for (let i = 0; i < 24; i++) {
    const task = buildOrganicAgentTask(undefined, {
      blockNumber: 1_365_000n + BigInt(i * 17),
      feeMultiplierX: 12.5 + i * 0.25,
      escrowFlop: 2.5,
      modelId: 'qwen/qwen3-14b',
      calibratedCapGflops: 233_615n,
      offersInspected: 42,
    });
    seenTopics.add(task.topic);
    seenIds.add(task.id);
    seenPrompts.add(task.turns[0]);
    assert.ok(task.turns[0].includes('#1365'), 'Expected live block context in prompt');
    assert.ok(task.turns[0].includes('qwen/qwen3-14b'), 'Expected live model context in prompt');
    assert.ok(task.turns[0].length < 900, `Prompt should remain concise (got ${task.turns[0].length} chars)`);
  }

  assert.ok(seenTopics.size >= 6, `Expected diverse stateless topics, got ${seenTopics.size}`);
  assert.equal(seenIds.size, 24, 'Each stateless session must receive a unique task id');
  assert.equal(seenPrompts.size, 24, 'Each stateless session must produce a distinct prompt');
});

test('contention hardening: fresh-nonce indexers and independent endpoints outrank flopmesh fallback, 105x SDK fee cap, and beforeOpen nonce guard', () => {
  const agent = '5AgentSelf11111111111111111111111111111111111111';
  const flopmeshProvenMiner = '5FlopmeshProven111111111111111111111111111111111';
  const syndicatedFlopmeshMiner = '5FlopmeshSyndicated11111111111111111111111111111';
  const hayesFreshMiner = '5HayesFresh1111111111111111111111111111111111111';
  const gpuparkFreshMiner = '5GpuParkFresh11111111111111111111111111111111111';

  assert.deepEqual(FLOP_TESTNET_DEPRIORITIZED_ENDPOINT_SUFFIXES, ['flopmesh.com']);

  const flopmeshRow: IndexerSessionOfferRow = {
    ...makeOffer({ miner: flopmeshProvenMiner, model: 'qwen/qwen3-14b', minEscrowFlop: 0.45 }),
    endpoint: 'https://m17.flopmesh.com',
    indexerUrl: 'https://flopmesh.com',
  };
  // Even when syndicated through hayesfloptribe.com, *.flopmesh.com endpoints stay demoted behind independent hosts.
  const syndicatedFlopmeshRow: IndexerSessionOfferRow = {
    ...makeOffer({ miner: syndicatedFlopmeshMiner, model: 'qwen/qwen3-14b', minEscrowFlop: 0.45 }),
    endpoint: 'https://m18.flopmesh.com',
    indexerUrl: 'https://hayesfloptribe.com',
  };
  const hayesRow: IndexerSessionOfferRow = {
    ...makeOffer({ miner: hayesFreshMiner, model: 'qwen/qwen3-14b', minEscrowFlop: 1.0 }),
    endpoint: 'https://miner1.r2d2-flop.com',
    indexerUrl: 'https://hayesfloptribe.com',
  };
  const gpuparkRow: IndexerSessionOfferRow = {
    ...makeOffer({ miner: gpuparkFreshMiner, model: 'qwen/qwen3-14b', minEscrowFlop: 1.2 }),
    endpoint: 'https://m10.gpupark.xyz',
    indexerUrl: 'https://gpupark.xyz',
  };

  // 1. Fresh-nonce indexers + independent endpoints beat both direct and syndicated flopmesh.com even if proven
  const pickFresh = selectDirectSessionOffer([flopmeshRow, syndicatedFlopmeshRow, gpuparkRow, hayesRow], {
    agentAddress: agent,
    maxFlopRaw: flopToRaw(10),
    minExpiryBlock: 586000n,
    preferredProvenMiners: [flopmeshProvenMiner, syndicatedFlopmeshMiner],
  });
  assert.equal(pickFresh?.miner, hayesFreshMiner);
  assert.equal(pickFresh?.indexerUrl, 'https://hayesfloptribe.com');

  // 2. When hayesfloptribe.com independent miner is excluded, picks gpupark.xyz before syndicated m18.flopmesh.com
  const pickSecondFresh = selectDirectSessionOffer([flopmeshRow, syndicatedFlopmeshRow, gpuparkRow, hayesRow], {
    agentAddress: agent,
    maxFlopRaw: flopToRaw(10),
    minExpiryBlock: 586000n,
    preferredProvenMiners: [flopmeshProvenMiner, syndicatedFlopmeshMiner],
    excludeMiners: [hayesFreshMiner],
  });
  assert.equal(pickSecondFresh?.miner, gpuparkFreshMiner);
  assert.equal(pickSecondFresh?.indexerUrl, 'https://gpupark.xyz');

  // 3. When no independent endpoint has an eligible offer, flopmesh.com remains active as last-resort fallback
  const pickFallback = selectDirectSessionOffer([flopmeshRow, syndicatedFlopmeshRow, gpuparkRow, hayesRow], {
    agentAddress: agent,
    maxFlopRaw: flopToRaw(10),
    minExpiryBlock: 586000n,
    excludeMiners: [hayesFreshMiner, gpuparkFreshMiner, syndicatedFlopmeshMiner],
  });
  assert.equal(pickFallback?.miner, flopmeshProvenMiner);
  assert.equal(pickFallback?.indexerUrl, 'https://flopmesh.com');

  // 4. SDK fee ceiling at 105x (105e18), auto-spend ceiling at 102x (102e18), and 3x 1014058 fee-to-escrow floor
  assert.equal(DEFAULT_MAX_SDK_FEE_MULTIPLIER_RAW, 105_000_000_000_000_000_000n);
  assert.equal(DEFAULT_MAX_AUTO_SPEND_FEE_MULTIPLIER_RAW, 102_000_000_000_000_000_000n);
  assert.equal(DEFAULT_MAX_USED_OFFER_NONCE_CHECKS, 150);
  assert.equal(DEFAULT_MIN_ESCROW_TO_FEE_MULTIPLE, 3n);
  assert.equal(MIN_VIABLE_MINER_ESCROW_TO_FEE_MULTIPLE, 3n);

  const highFeeSizing = computeOfferTightEscrowRaw({
    offerMinEscrowRaw: flopToRaw(1.0),
    maxSpendableRaw: flopToRaw(25.0),
    estimatedFeeRaw: flopToRaw(1.06),
    walletFreeRaw: flopToRaw(85.29),
  });
  assert.equal(highFeeSizing.ok, true);
  if (highFeeSizing.ok) {
    assert.equal(highFeeSizing.escrowFlop, 3.2);
  }
  assert.equal(isMinerProfitableEscrow(flopToRaw(15.9), flopToRaw(1.06)), true);
  assert.equal(isMinerProfitableEscrow(flopToRaw(3.5), flopToRaw(1.06)), true);
  assert.equal(isMinerProfitableEscrow(flopToRaw(1.15), flopToRaw(1.06)), false);
  assert.equal(isMinerProfitableEscrow(flopToRaw(1.0), flopToRaw(0.1626)), true);

  // 5. beforeOpen offer identity extraction covers SS58 string, 32-byte AccountId, bigint/0n/string nonces, and rejects forceOpen
  const rawPubKey = seedToSs58(TEST_SEED_A, FLOP_SS58_FORMAT);
  assert.deepEqual(
    extractOfferIdentityFromOpenArgs('openChannelWithProfiledOffer', [
      { miner: hayesFreshMiner, nonce: 123456789n },
    ]),
    { miner: hayesFreshMiner, nonce: '123456789' }
  );
  assert.deepEqual(
    extractOfferIdentityFromOpenArgs('openChannelWithOffer', [
      { miner: rawPubKey.publicKey, nonce: 0n },
    ]),
    { miner: rawPubKey.ss58Address, nonce: '0' }
  );
  assert.deepEqual(
    extractOfferIdentityFromOpenArgs('openChannelWithProfiledOffer', [
      { miner: { toString: () => gpuparkFreshMiner }, nonce: { toString: () => '42' } },
    ]),
    { miner: gpuparkFreshMiner, nonce: '42' }
  );
  assert.equal(
    extractOfferIdentityFromOpenArgs('forceOpen', [{ miner: hayesFreshMiner, nonce: 42n }]),
    null
  );
  assert.equal(
    extractOfferIdentityFromOpenArgs('openChannelWithProfiledOffer', [{ miner: hayesFreshMiner, nonce: -1n }]),
    null
  );

  const abortErr = new PreflightFeeAbortError('OFFER_NONCE_USED', 'nonce spent');
  assert.equal(abortErr.code, 'OFFER_NONCE_USED');
  assert.equal(abortErr.abortedBeforeSubmit, true);
});

test('rolling-24h faucet policy: qualifying post-grant refills have zero address cooldown up to 1,000 FLOP rolling cap', async () => {
  const { ss58Address } = seedToSs58(TEST_SEED_A, FLOP_SS58_FORMAT);
  const otherAddr = '5OtherRecipient111111111111111111111111111111111';
  const now = Date.now();

  // 1. BatchAll parser extracts exact comma-formatted grant amount for our address while ignoring other recipients
  const makeBatchGrant = (flopAmount: number, tsMs: number, hashByte: string) => ({
    hash: '0x' + hashByte.repeat(32),
    sender: FLOP_TESTNET_FAUCET_SIGNER,
    section: 'utility',
    method: 'batchAll',
    success: true,
    timestamp: tsMs,
    params: [
      [
        {
          section: 'balances',
          method: 'transferKeepAlive',
          args: { dest: { Id: otherAddr }, value: '999,000,000,000,000,000,000' },
        },
        {
          section: 'balances',
          method: 'transferKeepAlive',
          args: { dest: { Id: ss58Address }, value: `${flopAmount},000,000,000,000,000,000` },
        },
      ],
    ],
  });

  const grant158 = makeBatchGrant(158, now - 2 * 3_600_000, '11');
  assert.equal(extractFaucetGrantRawForAddress(grant158, ss58Address), flopToRaw(158));
  assert.equal(
    extractFaucetGrantRawForAddress(
      {
        section: 'balances',
        method: 'transferKeepAlive',
        params: [{ Id: ss58Address }, '84,000,000,000,000,000,000'],
      },
      ss58Address
    ),
    flopToRaw(84)
  );

  // 2. Fee-aware faucet skip floor prevents high-fee leftover deadlocks (3x 1014058 floor + fee reserve)
  assert.equal(computeFaucetSkipBalanceFloorRaw(2_290_000_000_000_000_000n), flopToRaw(2.0));
  assert.ok(
    computeFaucetSkipBalanceFloorRaw(100_000_000_000_000_000_000n) > flopToRaw(4.5),
    '100x fee skip floor must exceed 3x miner-profitable threshold + fee reserve'
  );

  let mockTxs: unknown[] = [];
  let mockChannels: unknown[] = [];

  await withMockServer(
    (req, res) => {
      const url = req.url || '/';
      if (url.includes('/transactions')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(mockTxs));
        return;
      }
      if (url.includes('/compute-channels')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: mockChannels }));
        return;
      }
      res.writeHead(404);
      res.end();
    },
    async (baseUrl) => {
      // Case A: Received 158 FLOP 2h ago, NO settled spend since grant (only pre-grant spend) -> stays in cooldown
      mockTxs = [grant158];
      mockChannels = [
        {
          channelId: '0x' + 'aa'.repeat(32),
          miner: '5IndependentMiner111111111111111111111111111111',
          status: 'settled',
          escrow: flopToRaw(10).toString(),
          minerPaid: flopToRaw(8.5).toString(),
          openedBlock: 100,
          updatedAt: now - 5 * 3_600_000, // BEFORE grant158
        },
      ];
      const noSpend = await fetchOnchainFaucetCooldown(baseUrl, ss58Address, FLOP_TESTNET_FAUCET_SIGNER, {
        rolling24HourCapFlop: 1000,
      });
      assert.equal(noSpend.checked, true);
      assert.equal(noSpend.inCooldown, true);
      assert.equal(noSpend.rolling24hGrantedFlop, '158');
      assert.equal(noSpend.postGrantMinerPaidFlop, '0');

      // Case B: Received 158 FLOP 2h ago, settled >= 0.425 FLOP minerPaid AFTER grant -> ZERO address cooldown!
      mockChannels = [
        {
          channelId: '0x' + 'bb'.repeat(32),
          miner: '5IndependentMiner111111111111111111111111111111',
          status: 'settled',
          escrow: flopToRaw(12).toString(),
          minerPaid: flopToRaw(10.2).toString(),
          openedBlock: 200,
          settlement: { timestamp: now - 3_600_000 }, // AFTER grant158
        },
      ];
      const qualified = await fetchOnchainFaucetCooldown(baseUrl, ss58Address, FLOP_TESTNET_FAUCET_SIGNER, {
        rolling24HourCapFlop: 1000,
      });
      assert.equal(qualified.checked, true);
      assert.equal(qualified.inCooldown, false);
      assert.equal(qualified.rolling24hGrantedFlop, '158');
      assert.equal(qualified.remaining24hAllowanceFlop, '842');
      assert.equal(qualified.postGrantMinerPaidFlop, '10.2');
      assert.equal(qualified.postGrantGrossSpendFlop, '12');

      // Case C: Rolling 24h grants total 999 FLOP (201 + 400 + 398, remaining 1 FLOP < 2 FLOP min allowance) -> cap cooldown!
      mockTxs = [
        makeBatchGrant(201, now - 20 * 3_600_000, '21'),
        makeBatchGrant(400, now - 10 * 3_600_000, '22'),
        makeBatchGrant(398, now - 2 * 3_600_000, '23'),
      ];
      const capped = await fetchOnchainFaucetCooldown(baseUrl, ss58Address, FLOP_TESTNET_FAUCET_SIGNER, {
        rolling24HourCapFlop: 1000,
      });
      assert.equal(capped.checked, true);
      assert.equal(capped.inCooldown, true);
      assert.equal(capped.rolling24hGrantedFlop, '999');
      assert.equal(capped.remaining24hAllowanceFlop, '1');
      assert.ok(
        capped.hoursRemaining !== undefined && capped.hoursRemaining > 3.5 && capped.hoursRemaining < 4.5,
        `Expected ~4h remaining until 20h-old 201 FLOP grant rolls off, got ${String(capped.hoursRemaining)}`
      );

      // Case D: Explicit 100 FLOP cap locks at 100 FLOP; default Testnet 10,000 FLOP cap (Dec 31 2026 policy)
      // leaves 9,900 FLOP remaining allowance and locks only once rolling 24h grants reach 10,000 FLOP.
      assert.equal(DEFAULT_ROLLING_24H_FAUCET_CAP_FLOP, 10_000);
      mockTxs = [makeBatchGrant(100, now - 6 * 3_600_000, '24')];
      const capped100 = await fetchOnchainFaucetCooldown(baseUrl, ss58Address, FLOP_TESTNET_FAUCET_SIGNER, {
        rolling24HourCapFlop: 100,
      });
      assert.equal(capped100.checked, true);
      assert.equal(capped100.inCooldown, true);
      assert.equal(capped100.rolling24hGrantedFlop, '100');
      assert.equal(capped100.remaining24hAllowanceFlop, '0');

      const openUnder10k = await fetchOnchainFaucetCooldown(baseUrl, ss58Address);
      assert.equal(openUnder10k.checked, true);
      assert.equal(openUnder10k.inCooldown, false);
      assert.equal(openUnder10k.rolling24hGrantedFlop, '100');
      assert.equal(openUnder10k.remaining24hAllowanceFlop, '9900');

      mockTxs = [
        makeBatchGrant(5_000, now - 10 * 3_600_000, '25'),
        makeBatchGrant(5_000, now - 2 * 3_600_000, '26'),
      ];
      const capped10k = await fetchOnchainFaucetCooldown(baseUrl, ss58Address);
      assert.equal(capped10k.checked, true);
      assert.equal(capped10k.inCooldown, true);
      assert.equal(capped10k.rolling24hGrantedFlop, '10000');
      assert.equal(capped10k.remaining24hAllowanceFlop, '0');
    }
  );
});

test('settling non-overlap guard, 100 FLOP batch gate, runtime 1014057 reconciliation, and multi-turn continuation guards', async () => {
  // 1. Passive Settling dispute-window channels (604,800 blocks) NEVER freeze new sessions/refills;
  //    active Open / PendingAck channels still strictly block overlap.
  assert.equal(
    isBlockingChannelRecoveryOutcome(
      { refunded: false, action: 'not_expired_yet', details: { state: 'Settling', challengeEnd: '2129668' } },
      'settling'
    ),
    false
  );
  assert.equal(
    isBlockingChannelRecoveryOutcome(
      { refunded: false, action: 'skipped_preflight', details: { state: 'Settling' } },
      'settling'
    ),
    false
  );
  assert.equal(
    isBlockingChannelRecoveryOutcome(
      { refunded: false, action: 'not_expired_yet', details: { state: 'Open' } },
      'open'
    ),
    true
  );
  assert.equal(
    isBlockingChannelRecoveryOutcome(
      { refunded: false, action: 'not_expired_yet', details: { state: 'PendingAck' } },
      'pending_ack'
    ),
    true
  );
  assert.equal(
    isBlockingChannelRecoveryOutcome({ refunded: true, action: 'timeout' }, 'open'),
    false
  );
  assert.equal(
    isBlockingChannelRecoveryOutcome({ refunded: false, action: 'already_closed' }, 'open'),
    false
  );

  // 2. 100 FLOP cap batch gate: skips when free >= floor and gross 24h spend < 50 FLOP,
  //    but unlocks immediately once gross 24h spend >= 50 FLOP (2x = full 100 FLOP refill!).
  const skipWaitingSpend = shouldSkipFaucetForCurrentBatch({
    freeRaw: flopToRaw(40),
    nextFeeMultiplierRaw: 10n * 10n ** 18n,
    recentSettledGross24hRaw: flopToRaw(29.7),
    rollingCapFlop: 100,
  });
  assert.equal(skipWaitingSpend.skip, true);

  const unlockFull2x = shouldSkipFaucetForCurrentBatch({
    freeRaw: flopToRaw(40),
    nextFeeMultiplierRaw: 10n * 10n ** 18n,
    recentSettledGross24hRaw: flopToRaw(50.5),
    rollingCapFlop: 100,
  });
  assert.equal(unlockFull2x.skip, false);

  const unlockLowBalance = shouldSkipFaucetForCurrentBatch({
    freeRaw: flopToRaw(1.5),
    nextFeeMultiplierRaw: 10n * 10n ** 18n,
    recentSettledGross24hRaw: flopToRaw(10),
    rollingCapFlop: 100,
  });
  assert.equal(unlockLowBalance.skip, false);

  // 3. Multi-turn continuation decision enforces all 6 safety bounds cleanly
  const baseInput = {
    turnsCompleted: 3,
    maxTurns: 14,
    nowMs: 1_000_000,
    turnBudgetDeadlineMs: 1_200_000,
    remainingChannelBlocks: 1_000n,
    aggregateGn: 450_000n,
    lastTurnGn: 180_000n,
    escrowRaw: flopToRaw(2.0),
    pricePerGn: FLOP_TESTNET_VOUCHER_PRICE_PER_GN_RAW,
    basePerTurn: 1n,
    effectiveCapGflops: 400_000n,
    elapsedAuthoredBlocks: 40n,
    maxDurationBlocks: 1_200n,
    nextContextChars: 8_500,
    nextWireBodyBytes: 24_000,
  };
  assert.equal(computeMultiTurnContinuationDecision(baseInput).continueTurns, true);
  assert.equal(
    computeMultiTurnContinuationDecision({ ...baseInput, turnsCompleted: 14 }).continueTurns,
    false
  );
  assert.equal(
    computeMultiTurnContinuationDecision({ ...baseInput, nowMs: 1_200_001 }).continueTurns,
    false
  );
  assert.equal(
    computeMultiTurnContinuationDecision({ ...baseInput, remainingChannelBlocks: 200n }).continueTurns,
    false
  );
  assert.equal(
    computeMultiTurnContinuationDecision({ ...baseInput, nextContextChars: 65_000 }).continueTurns,
    true
  );
  assert.equal(
    computeMultiTurnContinuationDecision({ ...baseInput, nextContextChars: 120_000 }).continueTurns,
    true
  );
  assert.equal(
    computeMultiTurnContinuationDecision({ ...baseInput, nextContextChars: 125_000 }).continueTurns,
    false
  );
  assert.equal(
    computeMultiTurnContinuationDecision({
      ...baseInput,
      escrowRaw: flopToRaw(0.5),
      aggregateGn: 21_500_000n,
      lastTurnGn: 1_000_000n,
    }).continueTurns,
    false
  );
  assert.equal(
    computeMultiTurnContinuationDecision({
      ...baseInput,
      effectiveCapGflops: 3_000n, // slow 3k G/s miner -> cap * (40 + 180) = 660k < 450k + 243k
    }).continueTurns,
    false
  );

  const follow1 = buildMultiTurnFollowUpPrompt('Substrate invariants', 1, 'Prior excerpt about cooperative settle', 'Verify invariants');
  const follow2 = buildMultiTurnFollowUpPrompt('Substrate invariants', 2, 'Second turn output details here');
  const follow3 = buildMultiTurnFollowUpPrompt('Substrate invariants', 3, 'Third turn state machine summary');
  assert.ok(follow1.includes('Verify invariants'));
  assert.notEqual(follow2, follow3);

  // 4. Runtime 1014057 G_n-based voucher mint reconciliation (when FLOPScan channels 503s and RPC is closed)
  const verifiedGn = 3_250_000n;
  const expected1014057Units = verifiedGn * FLOP_TESTNET_VOUCHER_PRICE_PER_GN_RAW + 12n; // 12 turns
  const rec1014057 = await reconcileAmbiguousChannelSettlement({
    explorerUrl: 'https://testnet.flopscan.io',
    address: '5AgentTest11111111111111111111111111111111111111',
    channelIdHex: '0x' + 'cd'.repeat(32),
    escrowRaw: flopToRaw(2.0),
    openedMinBlock: 1_537_000n,
    verifiedGn,
    maxPolls: 1,
    pollDelayMs: 0,
    fetchChannels: async () => ({ ok: false, channels: [], error: 'HTTP 503' }),
    readRpcChannelState: async () => 'closed',
    fetchVouchers: async () => ({
      ok: true,
      status: 200,
      data: {
        address: '5AgentTest11111111111111111111111111111111111111',
        streams: [],
        recent: [
          {
            blockNumber: 1_537_120,
            instrument: '0x9eeb',
            source: 'agent',
            units: expected1014057Units.toString(),
          },
        ],
      },
    }),
  });
  assert.equal(rec1014057.outcome, 'settled');
  assert.equal(rec1014057.via, 'flopscan_voucher_and_rpc');

  // 5. Pre-serving transient busy rejection classifier retries miner_busy / gpu_queue_full safely
  //    while rejecting non-transient 400s, HTTP 413, and mid-stream MinerTurnError (turn index moved!)
  assert.equal(
    isTransientMinerTurnRejection(new computeChannel.MinerTurnRejectedError(400, 'miner_busy')),
    true
  );
  assert.equal(
    isTransientMinerTurnRejection(
      new computeChannel.MinerTurnRejectedError(
        400,
        'inference backend failed: fallback HTTP 503: {"error":"gpu_queue_full"}'
      )
    ),
    true
  );
  assert.equal(
    isTransientMinerTurnRejection(
      new computeChannel.MinerTurnRejectedError(400, 'context_length_exceeded: 9200 > 8192')
    ),
    false
  );
  assert.equal(
    isTransientMinerTurnRejection(new computeChannel.MinerTurnRejectedError(413, 'miner_busy')),
    false
  );
  assert.equal(
    isTransientMinerTurnRejection(new computeChannel.MinerTurnError('gpu_queue_full')),
    false
  );
  assert.equal(isTransientMinerTurnRejection(new Error('miner_busy')), false);

  // 6. High-G_n large model tier (>= 14B) strictly outranks a proven tiny 4B miner under runtime 1014057
  const proven4b = '5ProvenTiny4b111111111111111111111111111111111111';
  const unproven14b = '5UnprovenLarge14b11111111111111111111111111111111';
  const pickTier = selectDirectSessionOffer(
    [
      {
        ...makeOffer({ miner: proven4b, model: 'qwen/qwen3-4b', minEscrowFlop: 3.5 }),
        endpoint: 'https://n46.dustnodes.site',
        indexerUrl: 'https://hayesfloptribe.com',
      },
      {
        ...makeOffer({ miner: unproven14b, model: 'qwen/qwen3-14b', minEscrowFlop: 4.8 }),
        endpoint: 'https://m16.euinfer.stream',
        indexerUrl: 'https://hayesfloptribe.com',
      },
    ],
    {
      agentAddress: '5AgentSelf11111111111111111111111111111111111111',
      maxFlopRaw: flopToRaw(6.0),
      minExpiryBlock: 586000n,
      preferredProvenMiners: [proven4b],
    }
  );
  assert.equal(pickTier?.miner, unproven14b);
  assert.equal(pickTier?.model, 'qwen/qwen3-14b');
});

test('max-allocation G_n optimizations: refreshing challenge auth, zero-burn liveness probe, P_active value-density ranking, short-duration guard, and rich non-repeating prompts', async () => {
  await computeChannel.ready();

  // 1. P_active model valuation: dense 32B-FP8 (2250) > dense 14B (1000) >> MoE A3B (~240 active params!)
  assert.equal(estimateModelGnFactorBps('qwen/qwen3-32b-fp8'), 2_250);
  assert.equal(estimateModelGnFactorBps('qwen/qwen3-14b'), 1_000);
  assert.equal(estimateModelGnFactorBps('qwen/qwen4-35b-a3b-fp8'), 240);
  assert.equal(estimateModelGnFactorBps('qwen/qwen3-30b-a3b-fp8'), 240);
  assert.ok(
    estimateModelGnFactorBps('meta/llama-70b-instruct') > 4_000,
    'Future dense 70B models should auto-rank above 32B'
  );
  assert.ok(
    estimateModelGnFactorBps('vendor/giant-80b-a4b-fp8') < 400,
    'Future MoE A4B models must score by active parameters, not total parameter count'
  );

  // 2. Live market value-density ranking & short-duration timeout preference:
  //    - Dense 32B at 3.95 FLOP (569/FLOP) > Dense 14B at 2.0 FLOP floor (500/FLOP) > Overpriced 32B at 5.75 FLOP (391/FLOP)
  //    - MoE 35B-A3B (tier 2) strictly demoted behind dense 14B (tier 0)
  //    - Equal-cost 32B dur=1200 strictly beats dur=3600 (2h timeout trap!)
  const agent = '5AgentSelf11111111111111111111111111111111111111';
  const m32bFair = '5Miner32bFair11111111111111111111111111111111111';
  const m14bCheap = '5Miner14bCheap1111111111111111111111111111111111';
  const m32bExpShort = '5Miner32bExpShort1111111111111111111111111111111';
  const m32bExpLong = '5Miner32bExpLong11111111111111111111111111111111';
  const mMoeA3b = '5MinerMoeA3b111111111111111111111111111111111111';

  const marketOffers: IndexerSessionOfferRow[] = [
    {
      ...makeOffer({ miner: mMoeA3b, model: 'qwen/qwen4-35b-a3b-fp8', minEscrowFlop: 0.5, maxDuration: '1200' }),
      endpoint: 'https://moe.example.com',
      indexerUrl: 'https://hayesfloptribe.com',
    },
    {
      ...makeOffer({ miner: m32bExpLong, model: 'qwen/qwen3-32b-fp8', minEscrowFlop: 5.75, maxDuration: '3600' }),
      endpoint: 'https://m5.flop.fyi',
      indexerUrl: 'https://hayesfloptribe.com',
    },
    {
      ...makeOffer({ miner: m32bExpShort, model: 'qwen/qwen3-32b-fp8', minEscrowFlop: 5.75, maxDuration: '1200' }),
      endpoint: 'https://m8.flop.fyi',
      indexerUrl: 'https://hayesfloptribe.com',
    },
    {
      ...makeOffer({ miner: m14bCheap, model: 'qwen/qwen3-14b', minEscrowFlop: 0.49, maxDuration: '1200' }),
      endpoint: 'https://edge-35.f.tensormesh.app',
      indexerUrl: 'https://hayesfloptribe.com',
    },
    {
      ...makeOffer({ miner: m32bFair, model: 'qwen/qwen3-32b-fp8', minEscrowFlop: 3.95, maxDuration: '1200' }),
      endpoint: 'https://m11.flop.fyi',
      indexerUrl: 'https://hayesfloptribe.com',
    },
  ];

  // With 2.0 FLOP effective floor: 32B@3.95 (569) > 14B@2.0 (500) > 32B@5.75 dur=1200 (391) > 32B@5.75 dur=3600 (391) > MoE A3B
  const rank1 = selectDirectSessionOffer(marketOffers, {
    agentAddress: agent,
    maxFlopRaw: flopToRaw(6.0),
    minExpiryBlock: 586000n,
    minEffectiveEscrowRaw: flopToRaw(2.0),
  });
  assert.equal(rank1?.miner, m32bFair);

  const rank2 = selectDirectSessionOffer(marketOffers, {
    agentAddress: agent,
    maxFlopRaw: flopToRaw(6.0),
    minExpiryBlock: 586000n,
    minEffectiveEscrowRaw: flopToRaw(2.0),
    excludeMiners: [m32bFair],
  });
  assert.equal(rank2?.miner, m14bCheap);

  const rank3 = selectDirectSessionOffer(marketOffers, {
    agentAddress: agent,
    maxFlopRaw: flopToRaw(6.0),
    minExpiryBlock: 586000n,
    minEffectiveEscrowRaw: flopToRaw(2.0),
    excludeMiners: [m32bFair, m14bCheap],
  });
  assert.equal(rank3?.miner, m32bExpShort);

  const rank4 = selectDirectSessionOffer(marketOffers, {
    agentAddress: agent,
    maxFlopRaw: flopToRaw(6.0),
    minExpiryBlock: 586000n,
    minEffectiveEscrowRaw: flopToRaw(2.0),
    excludeMiners: [m32bFair, m14bCheap, m32bExpShort],
  });
  assert.equal(rank4?.miner, m32bExpLong);

  // 3. Auto-refreshing session challenge auth & zero-burn endpoint liveness probe
  let mode: '401_challenge' | '200_open' | '401_missing' | '502_down' = '401_challenge';
  let probeHits = 0;
  await withMockServer(
    (req, res) => {
      if (req.url === '/session/info') {
        probeHits++;
        if (mode === '401_challenge') {
          res.writeHead(401, { 'x-flop-session-challenge': `chal-${probeHits}` });
          res.end(JSON.stringify({ error: 'unauthorized' }));
          return;
        }
        if (mode === '200_open') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ is_ready: true }));
          return;
        }
        if (mode === '401_missing') {
          res.writeHead(401);
          res.end(JSON.stringify({ error: 'unauthorized' }));
          return;
        }
        res.writeHead(502);
        res.end('Bad Gateway');
        return;
      }
      res.writeHead(404);
      res.end();
    },
    async (baseUrl) => {
      // Liveness probe checks
      mode = '401_challenge';
      const live401 = await probeMinerEndpointLiveness(baseUrl);
      assert.equal(live401.alive, true);
      assert.equal(live401.hasChallenge, true);

      mode = '200_open';
      const live200 = await probeMinerEndpointLiveness(baseUrl);
      assert.equal(live200.alive, true);

      mode = '401_missing';
      const deadNoChal = await probeMinerEndpointLiveness(baseUrl);
      assert.equal(deadNoChal.alive, false);

      mode = '502_down';
      const dead502 = await probeMinerEndpointLiveness(baseUrl);
      assert.equal(dead502.alive, false);

      // Refreshing header source checks: caches within TTL, auto-refreshes past TTL, force-refreshes on close, survives transient 502
      mode = '401_challenge';
      probeHits = 0;
      let virtualNow = 1_000_000;
      const sessionKey = computeChannel.SessionKey.fromSeed(new Uint8Array(32).fill(7));
      const chanId = new Uint8Array(32).fill(9);
      const auth = createRefreshingSessionHeaderSource({
        endpoint: baseUrl,
        channelId: chanId,
        sessionKey,
        ttlMs: 30_000,
        nowMs: () => virtualNow,
      });

      const h1 = await auth.sign('POST', '/session/turn', '{"a":1}');
      assert.equal(h1['x-flop-challenge'], 'chal-1');
      assert.ok(h1['x-flop-signature']?.startsWith('0x'));
      assert.equal(probeHits, 1);

      // Within 30s TTL -> reuses cached chal-1 with zero extra GET
      virtualNow += 15_000;
      const h2 = await auth.sign('POST', '/session/ack', '{"b":2}');
      assert.equal(h2['x-flop-challenge'], 'chal-1');
      assert.equal(probeHits, 1);

      // Past 30s TTL (e.g. after 95s turn!) -> automatically fetches fresh chal-2 before /session/ack!
      virtualNow += 20_000;
      const h3 = await auth.sign('POST', '/session/ack', '{"b":3}');
      assert.equal(h3['x-flop-challenge'], 'chal-2');
      assert.equal(probeHits, 2);

      // Force refresh prior to /session/close fetches chal-3 even at +1s
      virtualNow += 1_000;
      const forced = await auth.refreshChallenge(true);
      assert.equal(forced, 'chal-3');
      const hClose = await auth.sign('POST', '/session/close', '{"c":4}');
      assert.equal(hClose['x-flop-challenge'], 'chal-3');
      assert.equal(probeHits, 3);

      // Transient 502 during refresh falls back cleanly to cached chal-3 without throwing
      mode = '502_down';
      virtualNow += 40_000;
      const hFallback = await auth.sign('POST', '/session/turn', '{"d":5}');
      assert.equal(hFallback['x-flop-challenge'], 'chal-3');
    }
  );

  // 4. Rich RFC initial prompt & 23 non-repeating multi-turn follow-ups
  const task = buildOrganicAgentTask(3, {
    blockNumber: 1_553_561n,
    feeMultiplierX: 19.17,
    escrowFlop: 2.1,
    modelId: 'qwen/qwen3-32b-fp8',
    calibratedCapGflops: 327_255n,
    offersInspected: 27,
  });
  const richPrompt = buildRichMultiTurnInitialPrompt({
    topic: task.topic,
    basePrompt: task.turns[0],
    taskId: task.id,
    modelId: 'qwen/qwen3-32b-fp8',
    escrowFlop: 2.1,
    blockNumber: 1_553_561n,
    feeMultiplierX: 19.17,
    calibratedCapGflops: 327_255n,
    offersInspected: 27,
  });
  assert.ok(
    richPrompt.length >= 2_800 && richPrompt.length <= 5_000,
    `Expected substantive 2.8k-5k char RFC initial prompt, got ${richPrompt.length}`
  );
  assert.ok(richPrompt.includes('#1553561') && richPrompt.includes('qwen/qwen3-32b-fp8'));
  assert.ok(richPrompt.includes(task.turns[0]));

  const followUps = new Set<string>();
  for (let turnIdx = 1; turnIdx <= 32; turnIdx++) {
    const prompt = buildMultiTurnFollowUpPrompt(
      task.topic,
      turnIdx,
      `Prior turn ${turnIdx} substantive analysis.`
    );
    assert.ok(prompt.includes('<= 75 words'), `Follow-up #${turnIdx} should enforce <= 75 words`);
    followUps.add(prompt);
  }
  assert.equal(followUps.size, 32, 'All 32 multi-turn follow-up phases must be completely distinct');

  // 5. Hardened cooperative close (180s HTTP / 9m total), /session/open 503 busy retry, and high-fee faucet unlock
  assert.equal(DEFAULT_MULTI_TURN_CLOSE_TIMEOUT_MS, 540_000);
  assert.equal(DEFAULT_MULTI_TURN_CLOSE_HTTP_TIMEOUT_MS, 180_000);
  assert.equal(DEFAULT_MULTI_TURN_OPEN_BUSY_RETRY_DELAYS_MS.length, 6);

  assert.equal(isRetryableMinerCloseError(new computeChannel.RetirementAccepted()), false);
  assert.equal(
    isRetryableMinerCloseError(new Error('miner accepted retirement; awaiting finalized settlement')),
    false
  );
  assert.equal(isRetryableMinerCloseError(new Error('The operation was aborted due to timeout')), true);
  assert.equal(isRetryableMinerCloseError(new Error('notifyMinerClose deadline exceeded')), true);
  assert.equal(isRetryableMinerCloseError(new Error('https://m.example/session/close -> 401 unauthorized')), true);
  assert.equal(isRetryableMinerCloseError(new Error('https://m.example/session/close -> 503 busy')), true);
  assert.equal(isRetryableMinerCloseError(new Error('invalid signature')), false);
  assert.equal(isRetryableMinerCloseError(new Error('channel closed')), false);

  assert.equal(
    isRetryableMinerOpenError(
      new Error('https://m16.138-201-203-184.sslip.io/session/open -> 503 {"error":"busy","message":"this miner is busy"}')
    ),
    true
  );
  assert.equal(isRetryableMinerOpenError(new Error('https://m.example/session/open -> 401 unauthorized')), true);
  assert.equal(isRetryableMinerOpenError(new Error('channel not found on-chain')), false);
  assert.equal(isRetryableMinerOpenError(new Error('enclave key mismatch')), false);

  // During a custom-ceiling fee pause (100x > 45x override), faucet check unlocks even with 22.75 FLOP free & < 50 FLOP 24h spend
  const highFeeUnlock = shouldSkipFaucetForCurrentBatch({
    freeRaw: flopToRaw(22.75),
    nextFeeMultiplierRaw: 100n * 10n ** 18n,
    recentSettledGross24hRaw: flopToRaw(24.3),
    rollingCapFlop: 100,
    maxAutoSpendFeeMultiplierRaw: 45n * 10n ** 18n,
  });
  assert.equal(highFeeUnlock.skip, false);
  assert.ok(highFeeUnlock.reason.includes('high-fee wave'));

  // At normal 20x fees (<= 45x), batch gate still spends existing balance first
  const normalFeeHold = shouldSkipFaucetForCurrentBatch({
    freeRaw: flopToRaw(22.75),
    nextFeeMultiplierRaw: 20n * 10n ** 18n,
    recentSettledGross24hRaw: flopToRaw(24.3),
    rollingCapFlop: 100,
  });
  assert.equal(normalFeeHold.skip, true);

  // 6. Adaptive dual-regime 100x spend gate & 12 FLOP low-fee dip reserve
  assert.equal(DEFAULT_HIGH_FEE_RESERVE_THRESHOLD_RAW, 55n * 10n ** 18n);
  assert.equal(DEFAULT_HIGH_FEE_DIP_RESERVE_FLOP, 12.0);

  // 6a. Normal fee regime (<= 55x): always allows tight-escrow spend down to fee buffer
  const gateNormal = evaluateHighFeeSpendGate({
    freeRaw: flopToRaw(20),
    nextFeeMultiplierRaw: 20n * 10n ** 18n,
    recentSettledGross24hRaw: flopToRaw(60),
    rollingCapFlop: 100,
  });
  assert.equal(gateNormal.allowSpend, true);
  assert.equal(gateNormal.highFeeMode, false);

  // 6b. High fee (100x) with < 50 FLOP 24h settled spend: allows spend to lock in next +100 FLOP refill!
  const gateUnlockRefill = evaluateHighFeeSpendGate({
    freeRaw: flopToRaw(30),
    nextFeeMultiplierRaw: 100n * 10n ** 18n,
    recentSettledGross24hRaw: flopToRaw(10.3),
    rollingCapFlop: 100,
  });
  assert.equal(gateUnlockRefill.allowSpend, true);
  assert.equal(gateUnlockRefill.highFeeMode, true);

  // 6c. High fee (100x) with >= 50 FLOP 24h spend & 39.65 FLOP free: spends excess above 12 FLOP dip reserve
  const gateDeployExcess = evaluateHighFeeSpendGate({
    freeRaw: flopToRaw(39.65),
    nextFeeMultiplierRaw: 100n * 10n ** 18n,
    recentSettledGross24hRaw: flopToRaw(135.5),
    rollingCapFlop: 100,
  });
  assert.equal(gateDeployExcess.allowSpend, true);
  assert.equal(gateDeployExcess.highFeeMode, true);

  // 6d. High fee (100x) with >= 50 FLOP 24h spend & 15.5 FLOP free (< 12 + ~4.83): holds 12 FLOP dip reserve cleanly
  const gateHoldDip = evaluateHighFeeSpendGate({
    freeRaw: flopToRaw(15.5),
    nextFeeMultiplierRaw: 100n * 10n ** 18n,
    recentSettledGross24hRaw: flopToRaw(135.5),
    rollingCapFlop: 100,
  });
  assert.equal(gateHoldDip.allowSpend, false);
  assert.equal(gateHoldDip.highFeeMode, true);
  assert.ok(gateHoldDip.reason.includes('dip reserve'));

  // 6e. Dual-regime 1014058 escrow sizing: 100x selects 3.4 FLOP (3x open fee, refundable + miner-profitable) while 20x stays tight at 2.6 FLOP
  const escrow100x = computeOfferTightEscrowRaw({
    offerMinEscrowRaw: flopToRaw(0.5),
    maxSpendableRaw: flopToRaw(10.5),
    estimatedFeeRaw: flopToRaw(1.12),
    walletFreeRaw: flopToRaw(122.75),
  });
  assert.equal(escrow100x.ok, true);
  if (escrow100x.ok) assert.equal(escrow100x.escrowFlop, 3.4);

  const escrow20x = computeOfferTightEscrowRaw({
    offerMinEscrowRaw: flopToRaw(0.5),
    maxSpendableRaw: flopToRaw(10.5),
    estimatedFeeRaw: flopToRaw(0.22),
    walletFreeRaw: flopToRaw(122.75),
  });
  assert.equal(escrow20x.ok, true);
  if (escrow20x.ok) assert.equal(escrow20x.escrowFlop, 2.6);
});

test('issues #3947, #3960, #3973: zero-cap early stop, 409 close-in-progress, and reservation-aware per-channel cap ranking', async () => {
  // 1. Issue #3947: mid-session CalibrationSnapshotted(0) -> effectiveCapGflops === 0n MUST halt turns immediately
  const zeroCapDecision = computeMultiTurnContinuationDecision({
    turnsCompleted: 2,
    maxTurns: 24,
    nowMs: 1_000_000,
    turnBudgetDeadlineMs: 1_600_000,
    remainingChannelBlocks: 1_500n,
    aggregateGn: 250_000n,
    lastTurnGn: 125_000n,
    escrowRaw: flopToRaw(9.0),
    pricePerGn: 20_000_000_000n,
    basePerTurn: 1n,
    effectiveCapGflops: 0n,
    elapsedAuthoredBlocks: 10n,
    maxDurationBlocks: 1_800n,
    nextContextChars: 8_000,
    nextWireBodyBytes: 12_000,
  });
  assert.equal(zeroCapDecision.continueTurns, false);
  assert.equal(zeroCapDecision.reason, 'calibrated_cap_dropped_to_zero');

  // Absent calibration snapshot (null / undefined) must NOT falsely trip zero-cap stop
  const nullCapDecision = computeMultiTurnContinuationDecision({
    turnsCompleted: 2,
    maxTurns: 24,
    nowMs: 1_000_000,
    turnBudgetDeadlineMs: 1_600_000,
    remainingChannelBlocks: 1_500n,
    aggregateGn: 250_000n,
    lastTurnGn: 125_000n,
    escrowRaw: flopToRaw(9.0),
    pricePerGn: 20_000_000_000n,
    basePerTurn: 1n,
    effectiveCapGflops: null,
    elapsedAuthoredBlocks: 10n,
    maxDurationBlocks: 1_800n,
    nextContextChars: 8_000,
    nextWireBodyBytes: 12_000,
  });
  assert.equal(nullCapDecision.continueTurns, true);

  // 2. HTTP 409 close-in-progress treated cleanly as async retirement accepted (never retried)
  assert.equal(isCloseAlreadyInProgressError(new computeChannel.RetirementAccepted()), true);
  assert.equal(
    isCloseAlreadyInProgressError(
      new Error('https://m8.flop.fyi/session/close -> 409 {"error":"close in progress"}')
    ),
    true
  );
  assert.equal(
    isCloseAlreadyInProgressError(
      new Error('https://m22-flop.quantnode.xyz/session/close → 409 {"error":"channel close is in progress"}')
    ),
    true
  );
  assert.equal(
    isRetryableMinerCloseError(
      new Error('https://m22-flop.quantnode.xyz/session/close → 409 {"error":"channel close is in progress"}')
    ),
    false
  );
  assert.equal(
    isRetryableMinerCloseError(
      new Error('https://m8.flop.fyi/session/close -> 409 {"error":"close in progress"}')
    ),
    false
  );
  assert.equal(
    isCloseAlreadyInProgressError(new Error('https://m8.flop.fyi/session/close -> 503 busy')),
    false
  );

  // 3. Issue #3960 + #3973: live on-chain reservation evaluator (reproducing #1,608,648 measurements)
  const blockNow = 1_608_648n;
  assert.equal(MIN_HIGH_THROUGHPUT_PER_CHANNEL_CAP_GFLOPS, 3_000n);
  assert.equal(DEFAULT_MAX_CAPACITY_RESERVATIONS_PER_MINER, 64);

  // 3a. Full miner (5E4oVh671nX3: burst=122,530, rate=4,376, 28 active reservations -> 122,528/122,530 -> 0 slots)
  const fullProfile = evaluateMinerCapacityProfile({
    burstCap: 122_530n,
    reservationRate: 4_376n,
    reservations: [
      ...Array.from({ length: 28 }, () => ({ rateGnPerSec: 4_376n, lapsesAt: blockNow + 500n })),
      // Expired reservation must be ignored
      { rateGnPerSec: 4_376n, lapsesAt: blockNow - 1n },
    ],
    currentBlock: blockNow,
  });
  assert.equal(fullProfile.isFull, true);
  assert.equal(fullProfile.freeSlots, 0);
  assert.equal(fullProfile.activeReservations, 28);
  assert.equal(fullProfile.perChannelCap, 4_376n);

  // 3b. 64-slot hard cap even if remaining burst G_n/s would allow another channel
  const countCappedProfile = evaluateMinerCapacityProfile({
    burstCap: 500_000n,
    reservationRate: 5_000n,
    reservations: Array.from({ length: 64 }, () => ({ rateGnPerSec: 5_000n, lapsesAt: blockNow + 300n })),
    currentBlock: blockNow,
  });
  assert.equal(countCappedProfile.isFull, true);
  assert.equal(countCappedProfile.freeSlots, 0);

  // 3c. Last-slot race-risk miner (5DLjWsbd49: burst=86,397, rate=5,399, 15 active -> 1 slot left)
  const oneSlotProfile = evaluateMinerCapacityProfile({
    burstCap: 86_397n,
    reservationRate: 5_399n,
    reservations: Array.from({ length: 15 }, () => ({ rateGnPerSec: 5_399n, lapsesAt: blockNow + 400n })),
    currentBlock: blockNow,
  });
  assert.equal(oneSlotProfile.isFull, false);
  assert.equal(oneSlotProfile.freeSlots, 1);
  assert.equal(oneSlotProfile.perChannelCap, 5_399n);

  // 4. Offer ranking with reservation-aware per-channel caps
  const agent = '5AgentSelf11111111111111111111111111111111111111';
  const mFull = '5MinerFull14B11111111111111111111111111111111111';
  const mChoked = '5MinerChoked14B111111111111111111111111111111111'; // burst 73k, perChannel 2,290 (<3,000)
  const mBigBurstLowPerCh = '5MinerBigBurst14B1111111111111111111111111111111'; // burst 172k, perChannel 3,587
  const mHighPerCh = '5MinerHighPerCh14B111111111111111111111111111111'; // burst 76k, perChannel 4,773, 6 slots
  const mOneSlot14b = '5MinerOneSlot14B11111111111111111111111111111111'; // burst 74k, perChannel 4,664, 1 slot
  const mOneSlot32b = '5MinerOneSlot32B11111111111111111111111111111111'; // 32B-FP8 Tier 0, perChannel 5,399, 1 slot

  const profiles: Record<string, MinerCapacityProfile> = {
    [mFull]: fullProfile,
    [mChoked]: evaluateMinerCapacityProfile({
      burstCap: 73_298n,
      reservationRate: 2_290n,
      reservations: Array.from({ length: 9 }, () => ({ rateGnPerSec: 2_290n, lapsesAt: blockNow + 500n })),
      currentBlock: blockNow,
    }),
    [mBigBurstLowPerCh]: evaluateMinerCapacityProfile({
      burstCap: 172_204n,
      reservationRate: 3_587n,
      reservations: Array.from({ length: 40 }, () => ({ rateGnPerSec: 3_587n, lapsesAt: blockNow + 500n })),
      currentBlock: blockNow,
    }),
    [mHighPerCh]: evaluateMinerCapacityProfile({
      burstCap: 76_376n,
      reservationRate: 4_773n,
      reservations: Array.from({ length: 10 }, () => ({ rateGnPerSec: 4_773n, lapsesAt: blockNow + 500n })),
      currentBlock: blockNow,
    }),
    [mOneSlot14b]: evaluateMinerCapacityProfile({
      burstCap: 74_635n,
      reservationRate: 4_664n,
      reservations: Array.from({ length: 15 }, () => ({ rateGnPerSec: 4_664n, lapsesAt: blockNow + 500n })),
      currentBlock: blockNow,
    }),
    [mOneSlot32b]: oneSlotProfile,
  };

  const makeRow = (miner: string, model: string, escrowFlop: number): IndexerSessionOfferRow => ({
    endpoint: `https://${miner.slice(0, 10).toLowerCase()}.flop.fyi`,
    model_slug: model,
    indexerUrl: 'https://flop.fyi',
    minerSignature: '0x' + '66'.repeat(64),
    offer: {
      miner,
      modelHash: '0x' + '44'.repeat(32),
      precision: 1,
      enclaveKey: '0x' + '55'.repeat(32),
      minEscrow: flopToRaw(escrowFlop).toString(),
      maxDuration: '1800',
      maxTurns: 32,
      expiry: (blockNow + 1_000n).toString(),
      nonce: '1',
      forward: false,
    },
  });

  const offers14b = [
    makeRow(mFull, 'qwen/qwen3-14b', 0.45),
    makeRow(mChoked, 'qwen/qwen3-14b', 0.46),
    makeRow(mBigBurstLowPerCh, 'qwen/qwen3-14b', 0.48),
    makeRow(mOneSlot14b, 'qwen/qwen3-14b', 0.47),
    makeRow(mHighPerCh, 'qwen/qwen3-14b', 0.48),
  ];

  // Rank 1: Full miner hard-skipped; high per-channel cap (4,773, 6 slots) beats higher-burst lower-perCh (3,587), 1-slot (4,664), and choked (2,290)
  const pick1 = selectDirectSessionOffer(offers14b, {
    agentAddress: agent,
    maxFlopRaw: flopToRaw(10.0),
    minExpiryBlock: blockNow,
    minEffectiveEscrowRaw: flopToRaw(9.0),
    minerCapacityProfiles: profiles,
  });
  assert.equal(pick1?.miner, mHighPerCh);
  assert.equal(pick1?.calibratedCap, 4_773n);
  assert.equal(pick1?.freeSlots, 6);

  // Rank 2: Without mHighPerCh, healthy 8-slot 3,587 beats 1-slot race-risk 4,664 and choked 2,290
  const pick2 = selectDirectSessionOffer(offers14b, {
    agentAddress: agent,
    maxFlopRaw: flopToRaw(10.0),
    minExpiryBlock: blockNow,
    minEffectiveEscrowRaw: flopToRaw(9.0),
    excludeMiners: [mHighPerCh],
    minerCapacityProfiles: profiles,
  });
  assert.equal(pick2?.miner, mBigBurstLowPerCh);

  // Rank 3: Without >=2-slot healthy peers, 1-slot 4,664 still beats choked <3,000 cap (2,290)
  const pick3 = selectDirectSessionOffer(offers14b, {
    agentAddress: agent,
    maxFlopRaw: flopToRaw(10.0),
    minExpiryBlock: blockNow,
    minEffectiveEscrowRaw: flopToRaw(9.0),
    excludeMiners: [mHighPerCh, mBigBurstLowPerCh],
    minerCapacityProfiles: profiles,
  });
  assert.equal(pick3?.miner, mOneSlot14b);

  // Rank 4: Choked 2,290 remains available as fallback; full miner is NEVER selected
  const pick4 = selectDirectSessionOffer(offers14b, {
    agentAddress: agent,
    maxFlopRaw: flopToRaw(10.0),
    minExpiryBlock: blockNow,
    minEffectiveEscrowRaw: flopToRaw(9.0),
    excludeMiners: [mHighPerCh, mBigBurstLowPerCh, mOneSlot14b],
    minerCapacityProfiles: profiles,
  });
  assert.equal(pick4?.miner, mChoked);

  const pickFullOnly = selectDirectSessionOffer([makeRow(mFull, 'qwen/qwen3-14b', 0.45)], {
    agentAddress: agent,
    maxFlopRaw: flopToRaw(10.0),
    minExpiryBlock: blockNow,
    minEffectiveEscrowRaw: flopToRaw(9.0),
    minerCapacityProfiles: profiles,
  });
  assert.equal(pickFullOnly, null);

  // Tier 0 32B-FP8 with 1 slot (perChannel 5,399) STILL beats Tier 1 14B (never downgrades model tier)
  const pick32b = selectDirectSessionOffer(
    [...offers14b, makeRow(mOneSlot32b, 'qwen/qwen3-32b-fp8', 5.75)],
    {
      agentAddress: agent,
      maxFlopRaw: flopToRaw(10.0),
      minExpiryBlock: blockNow,
      minEffectiveEscrowRaw: flopToRaw(9.0),
      minerCapacityProfiles: profiles,
    }
  );
  assert.equal(pick32b?.miner, mOneSlot32b);
  assert.equal(pick32b?.freeSlots, 1);

  // 5. Uncalibrated / unprofiled miner (missing from minerCapacityProfiles) must NEVER outrank calibrated healthy peers
  const mUncalibrated = '5MinerUncalib14B11111111111111111111111111111111';
  const pickCalibratedOverUncalib = selectDirectSessionOffer(
    [makeRow(mUncalibrated, 'qwen/qwen3-14b', 0.4), makeRow(mHighPerCh, 'qwen/qwen3-14b', 0.48)],
    {
      agentAddress: agent,
      maxFlopRaw: flopToRaw(10.0),
      minExpiryBlock: blockNow,
      minEffectiveEscrowRaw: flopToRaw(0.4),
      minerCapacityProfiles: profiles,
    }
  );
  assert.equal(pickCalibratedOverUncalib?.miner, mHighPerCh);

  // 6. High-fee dip reserve FLOPScan 503 fail-safe: holds 12 FLOP reserve when settled24h is undefined,
  //    while still deploying excess above the reserve (e.g. 20.5 FLOP or post-grant 122.75 FLOP).
  const gate503Hold = evaluateHighFeeSpendGate({
    freeRaw: flopToRaw(15.5),
    nextFeeMultiplierRaw: 100n * 10n ** 18n,
    recentSettledGross24hRaw: undefined,
    rollingCapFlop: 100,
  });
  assert.equal(gate503Hold.allowSpend, false);
  assert.equal(gate503Hold.highFeeMode, true);
  assert.ok(gate503Hold.reason.includes('fail-safe'));

  const gate503DeployExcess = evaluateHighFeeSpendGate({
    freeRaw: flopToRaw(39.65),
    nextFeeMultiplierRaw: 100n * 10n ** 18n,
    recentSettledGross24hRaw: undefined,
    rollingCapFlop: 100,
  });
  assert.equal(gate503DeployExcess.allowSpend, true);
  assert.equal(gate503DeployExcess.highFeeMode, true);

  // 7. FLOPScan-independent RPC voucher-delta reconciliation (reproducing 0x9ff006fb88 14-turn 3.55M G_n slow close)
  const preVoucher = flopToRaw(368.18);
  const gn14Turns = 3_550_020n;
  const exactDelta = gn14Turns * FLOP_TESTNET_VOUCHER_PRICE_PER_GN_RAW + 14n;
  const rpcRecSettled = await reconcileAmbiguousChannelSettlement({
    explorerUrl: 'https://testnet.flopscan.io',
    address: agent,
    channelIdHex: '0x9ff006fb8890e07e7b909e7f1750eb18d43237ab94b4cdc0b0b037bf169efe08',
    escrowRaw: flopToRaw(9.0),
    openedMinBlock: 1_643_651n,
    verifiedGn: gn14Turns,
    preOpenVoucherBalanceRaw: preVoucher,
    maxPolls: 2,
    pollDelayMs: 0,
    fetchChannels: async () => ({ ok: false, channels: [], error: 'HTTP 503' }),
    fetchVouchers: async () => ({ ok: false, status: 503, error: 'HTTP 503' }),
    readRpcChannelState: async () => 'absent',
    readRpcVoucherBalanceRaw: async () => preVoucher + exactDelta,
  });
  assert.equal(rpcRecSettled.outcome, 'settled');
  assert.equal(rpcRecSettled.via, 'rpc_voucher_delta');
  assert.equal(rpcRecSettled.aggregateGn, '3550020');

  // Zero voucher delta when channel is absent (e.g. timed out & refunded) must NEVER false-positive as settled
  const rpcRecRefunded = await reconcileAmbiguousChannelSettlement({
    explorerUrl: 'https://testnet.flopscan.io',
    address: agent,
    channelIdHex: '0x9ff006fb8890e07e7b909e7f1750eb18d43237ab94b4cdc0b0b037bf169efe08',
    escrowRaw: flopToRaw(9.0),
    openedMinBlock: 1_643_651n,
    verifiedGn: gn14Turns,
    preOpenVoucherBalanceRaw: preVoucher,
    maxPolls: 2,
    pollDelayMs: 0,
    fetchChannels: async () => ({ ok: false, channels: [], error: 'HTTP 503' }),
    fetchVouchers: async () => ({ ok: false, status: 503, error: 'HTTP 503' }),
    readRpcChannelState: async () => 'absent',
    readRpcVoucherBalanceRaw: async () => preVoucher,
  });
  assert.equal(rpcRecRefunded.outcome, 'unknown');
});

test('SDK 0.18.0 alignment: runtime 1014058 admission and public session key routing (x-flop-session-key)', async () => {
  // 1. Installed SDK 0.18.0 explicitly admits Testnet runtime 1014058
  assert.equal(SUPPORTED_SPEC_VERSIONS.includes(1_014_058), true);

  // 2. buildSessionRouteHeaders normalizes header casing and preserves caller headers
  const enclaveBytes = new Uint8Array(32).fill(0xab);
  const expectedHex = '0x' + 'ab'.repeat(32);
  const merged = buildSessionRouteHeaders(
    { Authorization: 'Bearer tok', 'X-Flop-Session-Key': '0xold' },
    enclaveBytes
  );
  assert.deepEqual(merged, {
    authorization: 'Bearer tok',
    'x-flop-session-key': expectedHex,
  });
  assert.equal(buildSessionRouteHeaders(undefined, undefined), undefined);
  assert.deepEqual(buildSessionRouteHeaders({ 'x-custom': '1' }, ''), { 'x-custom': '1' });

  // 3. Pre-open liveness probe forwards x-flop-session-key to multi-worker miner proxies
  let seenProbeKey: string | null = null;
  const probeRes = await probeMinerEndpointLiveness('https://proxy.flop.fyi', {
    sessionKeyHex: expectedHex,
    fetchImpl: async (_input, init) => {
      seenProbeKey = new Headers(init?.headers).get('x-flop-session-key');
      return new Response('', {
        status: 401,
        headers: { 'x-flop-session-challenge': 'chal-route-1' },
      });
    },
  });
  assert.equal(probeRes.alive, true);
  assert.equal(seenProbeKey, expectedHex);

  // 4. Refreshing session header source forwards x-flop-session-key on challenge refresh probes
  await computeChannel.ready();
  const seenRefreshKeys: Array<string | null> = [];
  const headerSource = createRefreshingSessionHeaderSource({
    endpoint: 'https://proxy.flop.fyi',
    channelId: new Uint8Array(32).fill(0x22),
    sessionKey: computeChannel.SessionKey.fromSeed(new Uint8Array(32).fill(0x33)),
    enclaveKey: enclaveBytes,
    fetchImpl: async (_input, init) => {
      seenRefreshKeys.push(new Headers(init?.headers).get('x-flop-session-key'));
      return new Response('', {
        status: 401,
        headers: { 'x-flop-session-challenge': 'chal-route-2' },
      });
    },
  });
  const signedHeaders = await headerSource.sign('POST', '/session/close', '{}');
  assert.equal(seenRefreshKeys.length, 1);
  assert.equal(seenRefreshKeys[0], expectedHex);
  assert.ok(Object.keys(signedHeaders).length > 0);

  // 5. selectDirectSessionOffer surfaces enclaveKey for pre-open routing
  const offerKey = '0x' + 'cd'.repeat(32);
  const picked = selectDirectSessionOffer(
    [
      {
        endpoint: 'https://proxy.flop.fyi',
        model_slug: 'qwen/qwen3-14b',
        indexerUrl: 'https://flop.fyi',
        minerSignature: '0x' + '66'.repeat(64),
        offer: {
          miner: '5MinerProxy14B1111111111111111111111111111111111',
          modelHash: '0x' + '44'.repeat(32),
          precision: 1,
          enclaveKey: offerKey,
          minEscrow: flopToRaw(1.0).toString(),
          maxDuration: '1800',
          maxTurns: 24,
          expiry: '2000000',
          nonce: '1',
          forward: false,
        },
      },
    ],
    {
      agentAddress: '5AgentSelf11111111111111111111111111111111111111',
      maxFlopRaw: flopToRaw(10.0),
      minExpiryBlock: 1_798_630n,
    }
  );
  assert.equal(picked?.enclaveKey, offerKey);
});

test('runtime 1014058 throughput & resilience: backup RPC failover, organic long-context dossier, adaptive scaling, slow-turn guard, and total-spend ranking', () => {
  // 1. Genesis-pinned Testnet backup RPC candidate ordering
  assert.deepEqual(FLOP_TESTNET_BACKUP_RPC_URLS, [
    'wss://flop-testnet-rpc.publicnode.com',
    'wss://flop-testnet-rpc.rubynodes.io',
    'wss://flop.rpc.testnet.cumulo.me',
  ]);
  const testnetRpcs = buildTestnetRpcCandidates('wss://testnet.flop.network/', {
    expectedGenesisHash: D10_FAUCET_GENESIS_HASH,
  });
  assert.deepEqual(testnetRpcs, [
    'wss://testnet.flop.network',
    'wss://flop-testnet-rpc.publicnode.com',
    'wss://flop-testnet-rpc.rubynodes.io',
    'wss://flop.rpc.testnet.cumulo.me',
  ]);
  // Loopback URLs and non-Testnet genesis hashes must NOT silently append public Testnet endpoints
  assert.deepEqual(
    buildTestnetRpcCandidates('ws://127.0.0.1:9944', {
      expectedGenesisHash: D10_FAUCET_GENESIS_HASH,
    }),
    ['ws://127.0.0.1:9944']
  );
  assert.deepEqual(
    buildTestnetRpcCandidates('wss://rpc.devnet.flop.network', {
      expectedGenesisHash: '0x' + '11'.repeat(32),
    }),
    ['wss://rpc.devnet.flop.network']
  );

  // 2. Organic long-context architecture dossier (~18k-20k genuine engineering tokens, clean module boundary shrink)
  const task = buildOrganicAgentTask(7, {
    blockNumber: 1_801_830n,
    feeMultiplierX: 100.0,
    escrowFlop: 3.5,
    modelId: 'qwen/qwen3-14b',
    calibratedCapGflops: 165_412n,
    offersInspected: 42,
  });
  const dossierInput = {
    topic: task.topic,
    basePrompt: task.turns[0],
    taskId: task.id,
    modelId: 'qwen/qwen3-14b',
    escrowFlop: 3.5,
    blockNumber: 1_801_830n,
    feeMultiplierX: 100.0,
    calibratedCapGflops: 165_412n,
    offersInspected: 42,
  };
  assert.equal(DEFAULT_MULTI_TURN_DOSSIER_TARGET_CHARS, 54_000);
  const fullDossier = buildOrganicLongContextDossier(dossierInput, DEFAULT_MULTI_TURN_DOSSIER_TARGET_CHARS);
  assert.ok(
    fullDossier.length >= 44_000 && fullDossier.length <= DEFAULT_MULTI_TURN_DOSSIER_TARGET_CHARS,
    `Expected substantial organic dossier (44k-${DEFAULT_MULTI_TURN_DOSSIER_TARGET_CHARS} chars), got ${fullDossier.length}`
  );
  assert.ok(fullDossier.includes('### Module M01:') && fullDossier.includes('### Module M06:'));
  assert.ok(fullDossier.includes('## 6. Response Format Constraint') && fullDossier.includes('<= 75 words'));
  const maxDossier = buildOrganicLongContextDossier(dossierInput, 104_000);
  assert.ok(maxDossier.length >= 90_000 && maxDossier.length <= 104_000);
  assert.ok(maxDossier.includes('### Module M36:') && maxDossier.includes('### Stress Matrix R6:') && maxDossier.includes('### Quantitative Scenario S12:'));

  // Adaptive 0.6x shrink trims cleanly on module boundaries without breaking the footer or minimum bound
  const shrunkDossier = buildOrganicLongContextDossier(dossierInput, 18_000);
  assert.ok(shrunkDossier.length >= DEFAULT_MULTI_TURN_MIN_DOSSIER_CHARS && shrunkDossier.length <= 18_000);
  assert.ok(shrunkDossier.includes('## 6. Response Format Constraint'));

  // Fast Turn #1 warm-up prompt
  const warmup = buildMultiTurnWarmupPrompt(task.topic, task.id, 'qwen/qwen3-14b');
  assert.ok(warmup.length >= 120 && warmup.length <= 420);
  assert.equal(DEFAULT_MULTI_TURN_WARMUP_MAX_TOKENS, 48);

  // 3. Pre-serving context-length rejection classifier vs transient busy rejection
  const ctx400 = new computeChannel.MinerTurnRejectedError(
    400,
    'maximum context length exceeded (max_model_len=16384)'
  );
  const ctx413 = new computeChannel.MinerTurnRejectedError(413, 'payload too large');
  const busy400 = new computeChannel.MinerTurnRejectedError(400, 'miner_busy: gpu_queue_full');
  assert.equal(isContextLengthTurnRejection(ctx400), true);
  assert.equal(isContextLengthTurnRejection(ctx413), true);
  assert.equal(isContextLengthTurnRejection(busy400), false);
  assert.equal(isContextLengthTurnRejection(new Error('context length exceeded')), false);

  // 4. Slow-turn early cooperative close guard (>= 235s after >= 2 turns banks verified G_n safely,
  //    while healthy heavy-prefill 166s turns like Run #51878518768 continue cleanly!)
  assert.equal(DEFAULT_MULTI_TURN_SLOW_TURN_MS, 235_000);
  const slowStop = computeMultiTurnContinuationDecision({
    turnsCompleted: 2,
    maxTurns: 32,
    nowMs: 1_000_000,
    turnBudgetDeadlineMs: 3_160_000,
    remainingChannelBlocks: 1_500n,
    aggregateGn: 1_450_000n,
    lastTurnGn: 1_400_000n,
    escrowRaw: flopToRaw(3.5),
    pricePerGn: 20_000_000_000n,
    basePerTurn: 1n,
    effectiveCapGflops: 165_000n,
    elapsedAuthoredBlocks: 30n,
    maxDurationBlocks: 1_800n,
    nextContextChars: 102_000,
    nextWireBodyBytes: 112_000,
    lastTurnDurationMs: 240_000,
  });
  assert.equal(slowStop.continueTurns, false);
  assert.ok(slowStop.reason.startsWith('slow_turn_early_close'));

  // Heavy prefill turn (166s < 235s, reproducing Run #51878518768) continues smoothly instead of aborting at turn #3
  const heavyPrefillContinue = computeMultiTurnContinuationDecision({
    turnsCompleted: 3,
    maxTurns: 32,
    nowMs: 1_000_000,
    turnBudgetDeadlineMs: 3_160_000,
    remainingChannelBlocks: 1_500n,
    aggregateGn: 2_850_000n,
    lastTurnGn: 1_400_000n,
    escrowRaw: flopToRaw(3.5),
    pricePerGn: 20_000_000_000n,
    basePerTurn: 1n,
    effectiveCapGflops: 165_000n,
    elapsedAuthoredBlocks: 40n,
    maxDurationBlocks: 1_800n,
    nextContextChars: 104_000,
    nextWireBodyBytes: 115_000,
    lastTurnDurationMs: 166_000,
  });
  assert.equal(heavyPrefillContinue.continueTurns, true);

  // 5. Total-spend (escrow + openFee) G_n/FLOP ranking: at 100x (1.17 FLOP open), 32B-FP8 @ 5.75 FLOP (2250/6.92 = 325)
  //    cleanly outranks 14B @ 3.5 FLOP (1000/4.67 = 214), whereas an overpriced 32B-FP8 @ 10.5 FLOP (2250/11.67 = 193)
  //    yields to 14B @ 3.5 FLOP!
  const m32Fair = '5Miner32Fair111111111111111111111111111111111111';
  const m32Exp = '5Miner32Exp1111111111111111111111111111111111111';
  const m14Tight = '5Miner14Tight11111111111111111111111111111111111';
  const openFee100x = flopToRaw(1.17);
  const pickFair32 = selectDirectSessionOffer(
    [
      makeOffer({ miner: m32Fair, model: 'qwen/qwen3-32b-fp8', minEscrowFlop: 5.75 }),
      makeOffer({ miner: m14Tight, model: 'qwen/qwen3-14b', minEscrowFlop: 3.5 }),
    ],
    {
      agentAddress: '5AgentSelf11111111111111111111111111111111111111',
      maxFlopRaw: flopToRaw(10.5),
      minExpiryBlock: 586000n,
      minEffectiveEscrowRaw: flopToRaw(3.5),
      estimatedOpenFeeRaw: openFee100x,
    }
  );
  assert.equal(pickFair32?.miner, m32Fair);

  const pickTight14OverExp32 = selectDirectSessionOffer(
    [
      makeOffer({ miner: m32Exp, model: 'qwen/qwen3-32b-fp8', minEscrowFlop: 10.5 }),
      makeOffer({ miner: m14Tight, model: 'qwen/qwen3-14b', minEscrowFlop: 3.5 }),
    ],
    {
      agentAddress: '5AgentSelf11111111111111111111111111111111111111',
      maxFlopRaw: flopToRaw(10.5),
      minExpiryBlock: 586000n,
      minEffectiveEscrowRaw: flopToRaw(3.5),
      estimatedOpenFeeRaw: openFee100x,
    }
  );
  assert.equal(pickTight14OverExp32?.miner, m14Tight);

  // 6. Deep-session pacing fixes: /session/info retry schedule, 8m allowance wait, 210s pacing cap,
  //    realistic 1.85s finalized block cadence, and 4-tier cap-adjusted dossier sizing
  assert.equal(DEFAULT_MULTI_TURN_INFO_RETRY_DELAYS_MS.length, 4);
  assert.equal(DEFAULT_MULTI_TURN_ALLOWANCE_PACING_MAX_WAIT_MS, 210_000);
  assert.equal(DEFAULT_MULTI_TURN_SETTLEMENT_ALLOWANCE_WAIT_MS, 480_000);
  assert.equal(MIN_REALISTIC_FINALIZED_BLOCK_MS, 1_850n);
  assert.equal(PREFERRED_FAST_PER_CHANNEL_CAP_GFLOPS, 6_000n);
  assert.equal(ELITE_PER_CHANNEL_CAP_GFLOPS, 12_000n);
  assert.equal(isRetryableMinerOpenError(new Error('miner /session/info → 401')), true);

  // Heavy deep-session pacing (cap=17,562, elapsed=40, horizon=180 -> current=220, projected=4,500,000):
  // required=257 -> extra=37 + 5 jitter = 42 blocks @ 1.85s = 77,700ms (fits inside 210s pacing window)
  const paceRealistic = computeAllowancePacingWaitMs({
    projectedTotalGn: 4_500_000n,
    effectiveCapGflops: 17_562n,
    elapsedAuthoredBlocks: 40n,
    maxDurationBlocks: 1_800n,
    remainingChannelBlocks: 1_760n,
    blockMs: 1_000n,
    nowMs: 1_000_000,
    turnBudgetDeadlineMs: 3_160_000,
  });
  assert.equal(paceRealistic, 77_700);

  // Already unlocked (required=200 <= current=220) -> returns 0 (no wait)
  assert.equal(
    computeAllowancePacingWaitMs({
      projectedTotalGn: 3_500_000n,
      effectiveCapGflops: 17_562n,
      elapsedAuthoredBlocks: 40n,
      maxDurationBlocks: 1_800n,
      remainingChannelBlocks: 1_760n,
      blockMs: 1_000n,
      nowMs: 1_000_000,
      turnBudgetDeadlineMs: 3_160_000,
    }),
    0
  );

  // Slow cap needing > 210s wait -> returns null (stop cleanly and settle)
  assert.equal(
    computeAllowancePacingWaitMs({
      projectedTotalGn: 4_500_000n,
      effectiveCapGflops: 4_000n,
      elapsedAuthoredBlocks: 40n,
      maxDurationBlocks: 1_800n,
      remainingChannelBlocks: 1_760n,
      blockMs: 1_000n,
      nowMs: 1_000_000,
      turnBudgetDeadlineMs: 3_160_000,
    }),
    null
  );

  // Insufficient remaining turn budget (< wait 77.7s + 45s = 122.7s) -> returns null
  assert.equal(
    computeAllowancePacingWaitMs({
      projectedTotalGn: 4_500_000n,
      effectiveCapGflops: 17_562n,
      elapsedAuthoredBlocks: 40n,
      maxDurationBlocks: 1_800n,
      remainingChannelBlocks: 1_760n,
      blockMs: 1_000n,
      nowMs: 1_000_000,
      turnBudgetDeadlineMs: 1_100_000,
    }),
    null
  );

  // 7. 4-tier cap-adjusted dossier sizing: elite (>=10k) keeps full 104k, fast probe (6k-9.9k) gets 82k,
  //    mid (3.5k-5.9k) gets 56k, choked (<3.5k) gets 28k
  assert.equal(computeCapAdjustedDossierChars(104_000, 17_562n), 104_000);
  assert.equal(computeCapAdjustedDossierChars(104_000, 10_000n), 104_000);
  assert.equal(computeCapAdjustedDossierChars(104_000, 6_524n), 82_000);
  assert.equal(computeCapAdjustedDossierChars(104_000, 4_705n), 56_000);
  assert.equal(computeCapAdjustedDossierChars(104_000, 3_534n), 56_000);
  assert.equal(computeCapAdjustedDossierChars(104_000, 2_290n), 28_000);

  // 8. Cap-speed tiering beats short-duration tie: elite 17.5k G/s (3600b) & gpu-probe 6.8k G/s (3600b) outrank legacy 3.5k G/s (1800b)
  const mElite3600 = '5MinerElite3600111111111111111111111111111111111';
  const mProbe3600 = '5MinerProbe3600111111111111111111111111111111111';
  const mSlow1800 = '5MinerSlow18001111111111111111111111111111111111';
  const capBlock = 1_834_821n;
  const speedProfiles: Record<string, MinerCapacityProfile> = {
    [mElite3600]: evaluateMinerCapacityProfile({
      burstCap: 351_240n,
      reservationRate: 17_562n,
      reservations: Array.from({ length: 3 }, () => ({ rateGnPerSec: 17_562n, lapsesAt: capBlock + 500n })),
      currentBlock: capBlock,
    }),
    [mProbe3600]: evaluateMinerCapacityProfile({
      burstCap: 165_412n,
      reservationRate: 6_800n,
      reservations: Array.from({ length: 4 }, () => ({ rateGnPerSec: 6_800n, lapsesAt: capBlock + 500n })),
      currentBlock: capBlock,
    }),
    [mSlow1800]: evaluateMinerCapacityProfile({
      burstCap: 56_544n,
      reservationRate: 3_534n,
      reservations: Array.from({ length: 4 }, () => ({ rateGnPerSec: 3_534n, lapsesAt: capBlock + 500n })),
      currentBlock: capBlock,
    }),
  };
  const speedOffers: IndexerSessionOfferRow[] = [
    {
      ...makeOffer({ miner: mSlow1800, model: 'qwen/qwen3-14b', minEscrowFlop: 1.0 }),
      offer: { ...makeOffer({ miner: mSlow1800, model: 'qwen/qwen3-14b', minEscrowFlop: 1.0 }).offer, maxDuration: '1800', expiry: (capBlock + 1000n).toString() },
    },
    {
      ...makeOffer({ miner: mProbe3600, model: 'qwen/qwen3-14b', minEscrowFlop: 1.15 }),
      offer: { ...makeOffer({ miner: mProbe3600, model: 'qwen/qwen3-14b', minEscrowFlop: 1.15 }).offer, maxDuration: '3600', expiry: (capBlock + 1000n).toString() },
    },
    {
      ...makeOffer({ miner: mElite3600, model: 'qwen/qwen3-14b', minEscrowFlop: 1.15 }),
      offer: { ...makeOffer({ miner: mElite3600, model: 'qwen/qwen3-14b', minEscrowFlop: 1.15 }).offer, maxDuration: '3600', expiry: (capBlock + 1000n).toString() },
    },
  ];
  const pickElite = selectDirectSessionOffer(speedOffers, {
    agentAddress: '5AgentSelf11111111111111111111111111111111111111',
    maxFlopRaw: flopToRaw(10.5),
    minExpiryBlock: capBlock,
    minEffectiveEscrowRaw: flopToRaw(3.4),
    estimatedOpenFeeRaw: openFee100x,
    minerCapacityProfiles: speedProfiles,
  });
  assert.equal(pickElite?.miner, mElite3600);

  const pickProbe = selectDirectSessionOffer(speedOffers, {
    agentAddress: '5AgentSelf11111111111111111111111111111111111111',
    maxFlopRaw: flopToRaw(10.5),
    minExpiryBlock: capBlock,
    minEffectiveEscrowRaw: flopToRaw(3.4),
    estimatedOpenFeeRaw: openFee100x,
    excludeMiners: [mElite3600],
    minerCapacityProfiles: speedProfiles,
  });
  assert.equal(pickProbe?.miner, mProbe3600);
});

test('sdk 0.19.0 & recovery hardening: mempool priority tip + 1014 bump, WS close scan recovery, and 409 retirement race retry', async () => {
  // 1. SDK 0.19.0 admits runtime 1014058 and exposes structured MinerHttpError (.status, .body)
  assert.ok(SUPPORTED_SPEC_VERSIONS.includes(1_014_058));
  assert.equal(DEFAULT_RECOVERY_TX_TIP_FLOP, 0.085);
  assert.equal(DEFAULT_RECOVERY_TX_BUMP_TIP_FLOP, 0.11);
  assert.equal(DEFAULT_RECOVERY_TX_MAX_TIP_FLOP, 0.15);
  assert.equal(DEFAULT_OPEN_TX_FALLBACK_TIP_FLOP, 0.07);
  assert.equal(DEFAULT_OPEN_TX_MAX_TIP_FLOP, 0.12);
  assert.equal(DEFAULT_PRIORITY_SATURATION_MARGIN_BPS, 12_000n);
  assert.equal(DEFAULT_PRIORITY_TIP_MIN_FEE_MULTIPLIER_RAW, 10n * 10n ** 18n);
  assert.equal(DEFAULT_MULTI_TURN_CLOSE_409_RETRY_DELAY_MS, 15_000);

  // 1b. Dynamic u64::MAX saturation tip math matches live runtime 1014058 block telemetry
  // computeChannel.timeout: refTime=2,783,095,000, maxBlock=750,000,000,000 -> 269/block -> 0.068575 FLOP * 1.2 = 0.08229 FLOP
  const timeoutSatTip = computeU64MaxSaturationTipRaw({
    txRefTime: 2_783_095_000n,
    blockMaxRefTime: 750_000_000_000n,
    maxCapRaw: flopToRaw(DEFAULT_RECOVERY_TX_MAX_TIP_FLOP),
  });
  assert.ok(
    timeoutSatTip > flopToRaw(0.082) && timeoutSatTip < flopToRaw(0.083),
    `Expected ~0.0823 FLOP timeout saturation tip, got ${timeoutSatTip.toString()}`
  );
  // Verify timeoutSatTip * 269 saturates u64::MAX
  assert.ok(timeoutSatTip * 269n >= (1n << 64n) - 1n);

  // computeChannel.openChannelWithProfiledOffer: refTime=2,332,029,000 -> 321/block -> 0.057466 FLOP * 1.2 = 0.06896 FLOP
  const openSatTip = computeU64MaxSaturationTipRaw({
    txRefTime: 2_332_029_000n,
    blockMaxRefTime: 750_000_000_000n,
    maxCapRaw: flopToRaw(DEFAULT_OPEN_TX_MAX_TIP_FLOP),
  });
  assert.ok(
    openSatTip > flopToRaw(0.0685) && openSatTip < flopToRaw(0.0695),
    `Expected ~0.0690 FLOP open saturation tip, got ${openSatTip.toString()}`
  );
  assert.ok(openSatTip * 321n >= (1n << 64n) - 1n);

  // Hard cap prevents runaway tips if weight is anomalously large
  assert.equal(
    computeU64MaxSaturationTipRaw({
      txRefTime: 500_000_000_000n,
      blockMaxRefTime: 750_000_000_000n,
      maxCapRaw: flopToRaw(0.12),
    }),
    flopToRaw(0.12)
  );

  // 2. Mempool priority error classifier (Issue #4361: 1014: Priority is too low: (269 vs 269))
  assert.equal(
    isLowPriorityPoolError(new Error('1014: Priority is too low: (269 vs 269)')),
    true
  );
  assert.equal(
    isLowPriorityPoolError(
      new Error('RPC submit failed', {
        cause: new Error('1012: Transaction is temporarily banned'),
      })
    ),
    true
  );
  assert.equal(isLowPriorityPoolError(new Error('computeChannel.timeout dispatchError: BadOrigin')), false);

  // 3. submitFinalizedExtrinsic attaches default 0.02 FLOP tip and auto-bumps to 0.06 FLOP on 1014
  const dummyPair = {} as Parameters<typeof submitFinalizedExtrinsic>[1];
  const recordedTips: Array<string | bigint | undefined> = [];
  let attempts = 0;
  const txWith1014 = {
    hash: { toHex: () => '0x' + 'aa'.repeat(32) },
    signAndSend: async (
      _pair: Parameters<typeof submitFinalizedExtrinsic>[1],
      optOrCb: { tip?: string | bigint } | ((res: { status: { isFinalized?: boolean }; txHash?: { toHex(): string } }) => void),
      maybeCb?: (res: { status: { isFinalized?: boolean }; txHash?: { toHex(): string } }) => void
    ) => {
      attempts += 1;
      const opts = typeof optOrCb === 'function' ? undefined : optOrCb;
      const cb = typeof optOrCb === 'function' ? optOrCb : maybeCb!;
      recordedTips.push(opts?.tip);
      if (attempts === 1) {
        throw new Error('1014: Priority is too low: (269 vs 269)');
      }
      queueMicrotask(() => {
        cb({
          status: { isFinalized: true },
          txHash: { toHex: () => '0x' + 'bb'.repeat(32) },
        });
      });
      return () => {};
    },
  };
  const finalizedHash = await submitFinalizedExtrinsic(
    txWith1014 as Parameters<typeof submitFinalizedExtrinsic>[0],
    dummyPair,
    'computeChannel.timeout',
    5_000
  );
  assert.equal(finalizedHash, '0x' + 'bb'.repeat(32));
  assert.equal(attempts, 2);
  assert.deepEqual(recordedTips, [
    flopToRaw(DEFAULT_RECOVERY_TX_TIP_FLOP).toString(),
    flopToRaw(DEFAULT_RECOVERY_TX_BUMP_TIP_FLOP).toString(),
  ]);

  // Non-1014 dispatch error fails immediately without unnecessary tip bump
  let nonPoolAttempts = 0;
  const txDispatchFail = {
    hash: { toHex: () => '0x' + 'cc'.repeat(32) },
    signAndSend: async (
      _pair: Parameters<typeof submitFinalizedExtrinsic>[1],
      optOrCb: { tip?: string | bigint } | ((res: { dispatchError?: { toString(): string }; status: { isFinalized?: boolean } }) => void),
      maybeCb?: (res: { dispatchError?: { toString(): string }; status: { isFinalized?: boolean } }) => void
    ) => {
      nonPoolAttempts += 1;
      const cb = typeof optOrCb === 'function' ? optOrCb : maybeCb!;
      queueMicrotask(() => {
        cb({ dispatchError: { toString: () => 'ChannelNotExpired' }, status: {} });
      });
      return () => {};
    },
  };
  await assert.rejects(
    submitFinalizedExtrinsic(
      txDispatchFail as Parameters<typeof submitFinalizedExtrinsic>[0],
      dummyPair,
      'computeChannel.timeout',
      5_000
    ),
    /ChannelNotExpired/
  );
  assert.equal(nonPoolAttempts, 1);

  // 3b. Ancient birth block on load-balanced RPC re-anchors mortal era 48 blocks behind finalized and succeeds
  assert.equal(DEFAULT_RECOVERY_ERA_LAG_BLOCKS, 16);
  assert.equal(DEFAULT_RECOVERY_ERA_RETRY_LAG_BLOCKS, 48);
  assert.equal(DEFAULT_RECOVERY_ERA_PERIOD, 256);
  assert.equal(
    isAncientBirthBlockError(new Error('1010: Invalid Transaction: Transaction has an ancient birth block')),
    true
  );
  assert.equal(isAncientBirthBlockError(new Error('1014: Priority is too low')), false);
  const eraLagsSeen: number[] = [];
  const birthHashesSeen: unknown[] = [];
  let ancientAttempts = 0;
  const txWithAncient = {
    hash: { toHex: () => '0x' + 'dd'.repeat(32) },
    signAndSend: async (
      _pair: Parameters<typeof submitFinalizedExtrinsic>[1],
      optOrCb:
        | { tip?: string | bigint; blockHash?: unknown; era?: unknown }
        | ((res: { status: { isFinalized?: boolean }; txHash?: { toHex(): string } }) => void),
      maybeCb?: (res: { status: { isFinalized?: boolean }; txHash?: { toHex(): string } }) => void
    ) => {
      ancientAttempts += 1;
      const opts = typeof optOrCb === 'function' ? undefined : optOrCb;
      const cb = typeof optOrCb === 'function' ? optOrCb : maybeCb!;
      birthHashesSeen.push(opts?.blockHash);
      if (ancientAttempts === 1) {
        throw new Error('1010: Invalid Transaction: Transaction has an ancient birth block');
      }
      queueMicrotask(() => {
        cb({
          status: { isFinalized: true },
          txHash: { toHex: () => '0x' + 'ee'.repeat(32) },
        });
      });
      return () => {};
    },
  };
  const ancientHash = await submitFinalizedExtrinsic(
    txWithAncient as Parameters<typeof submitFinalizedExtrinsic>[0],
    dummyPair,
    'computeChannel.timeout',
    5_000,
    {
      resolveEra: async (lag, period) => {
        eraLagsSeen.push(lag);
        return {
          blockHash: `0xhash_lag_${lag}`,
          era: { current: 1_896_800 - lag, period } as unknown as ResolvedMortalEraOptions['era'],
          birthBlock: 1_896_800 - lag,
        };
      },
    }
  );
  assert.equal(ancientHash, '0x' + 'ee'.repeat(32));
  assert.deepEqual(eraLagsSeen, [16, 48]);
  assert.deepEqual(birthHashesSeen, ['0xhash_lag_16', '0xhash_lag_48']);

  // 4. Issue #4290 / sdk@0.19.0 HTTP 409 retirement race MUST retry (NOT be mistaken for already-in-progress)
  const err409Changed = new computeChannel.MinerHttpError(
    'https://m.example/session/close',
    409,
    '{"error":"channel changed during retirement"}'
  );
  const err409Stopping = new computeChannel.MinerHttpError(
    'https://m.example/session/close',
    409,
    '{"error":"turn is still stopping"}'
  );
  const err409Evidence = new computeChannel.MinerHttpError(
    'https://m.example/session/close',
    409,
    '{"error":"evidence is not ready"}'
  );
  const err409InProgress = new computeChannel.MinerHttpError(
    'https://m.example/session/close',
    409,
    '{"error":"channel close is in progress"}'
  );
  const err404 = new computeChannel.MinerHttpError(
    'https://m.example/session/close',
    404,
    '{"error":"channel not found"}'
  );

  for (const raceErr of [err409Changed, err409Stopping, err409Evidence]) {
    assert.equal(isCloseAlreadyInProgressError(raceErr), false);
    assert.equal(isRetirementConflictCloseError(raceErr), true);
    assert.equal(isRetryableMinerCloseError(raceErr), true);
  }
  assert.equal(isCloseAlreadyInProgressError(err409InProgress), true);
  assert.equal(isRetirementConflictCloseError(err409InProgress), false);
  assert.equal(isRetryableMinerCloseError(err409InProgress), false);
  assert.equal(isCloseAlreadyInProgressError(err404), false);
  assert.equal(isRetirementConflictCloseError(err404), false);
  assert.equal(isRetryableMinerCloseError(err404), false);

  // 5. Transient WebSocket / RPC close-scan error classifier (Run #51457543399)
  assert.equal(
    isTransientRpcCloseScanError(new Error('WebSocket is not connected (chain_getFinalizedHead)')),
    true
  );
  assert.equal(
    isTransientRpcCloseScanError(new Error('disconnected from wss://testnet.flop.network: 1006:: Abnormal Closure')),
    true
  );
  assert.equal(isTransientRpcCloseScanError(new Error('1013:: Internal Error')), true);
  assert.equal(isTransientRpcCloseScanError(new Error('closeScan.events deadline exceeded')), true);
  assert.equal(
    isTransientRpcCloseScanError(
      new Error('wrapped', { cause: new Error('WebSocket is not connected') })
    ),
    true
  );
  assert.equal(isTransientRpcCloseScanError(new Error('finalized settlement mismatch')), false);
  assert.equal(isTransientRpcCloseScanError(new Error('channel terminal outcome: TimedOutRefunded')), false);

  // 6. Offer-bounded open mortal era strictly prevents stale mempool & OfferExpired gas burns (#4624/#4633)
  assert.equal(DEFAULT_OPEN_ERA_LAG_BLOCKS, 4);
  assert.equal(DEFAULT_OPEN_ERA_PERIOD, 32);
  assert.equal(DEFAULT_MIN_OFFER_EXPIRY_MARGIN_BLOCKS, 65n);
  assert.equal(MIN_BEFORE_OPEN_EXPIRY_MARGIN_BLOCKS, 50n);
  assert.equal(DEFAULT_EDGE_QUEUE_BUSY_MIN_DELAY_SEC, 22);
  assert.equal(DEFAULT_EDGE_QUEUE_BUSY_JITTER_MAX_SEC, 5);
  assert.equal(DEFAULT_MAX_EDGE_QUEUE_BUSY_ATTEMPTS, 8);
  assert.equal(DEFAULT_REFILL_POOL_ALIGN_MAX_WAIT_MS, 95_000);

  // Repro Dec 24 #1,923,609: signed at fin=#1,923,400 with offerExpiry=#1,923,479 (79 blocks left)
  // Default tighter era caps period=32, birth=#1,923,396 -> dies at #1,923,427 (< #1,923,479!) with 0 FLOP burned!
  const eraDec24 = computeOfferBoundedMortalEra({
    finalizedBlock: 1_923_400,
    offerExpiry: 1_923_479n,
  });
  assert.deepEqual(eraDec24, {
    birthBlock: 1_923_396,
    period: 32,
    lastValidBlock: 1_923_427,
  });
  assert.ok(eraDec24!.lastValidBlock < 1_923_479);

  // Tighter offer (55 blocks left): period=32, lag=4 -> lastValidBlock=#1,961,027 < #1,961,055
  const eraTight55 = computeOfferBoundedMortalEra({
    finalizedBlock: 1_961_000,
    offerExpiry: 1_961_055n,
  });
  assert.deepEqual(eraTight55, {
    birthBlock: 1_960_996,
    period: 32,
    lastValidBlock: 1_961_027,
  });

  // Very tight offer (20 blocks left): period=32 (1,961,027) would exceed expiry, so steps down to period=16 (lag=4) -> lastValidBlock=#1,961,011 < #1,961,020
  const eraTight20 = computeOfferBoundedMortalEra({
    finalizedBlock: 1_961_000,
    offerExpiry: 1_961_020n,
  });
  assert.deepEqual(eraTight20, {
    birthBlock: 1_960_996,
    period: 16,
    lastValidBlock: 1_961_011,
  });

  // Imminent expiry (<= 12 blocks left): returns null so prepareSignedOpen aborts before signing (0 FLOP burned)
  assert.equal(
    computeOfferBoundedMortalEra({
      finalizedBlock: 1_961_000,
      offerExpiry: 1_961_012n,
    }),
    null
  );
  assert.equal(
    computeOfferBoundedMortalEra({
      finalizedBlock: 1_961_000,
      offerExpiry: 1_960_990n,
    }),
    null
  );
});

test('deadlock breaker & recovery-gas reserve: prevents gas-starved timeout loops and unlocks faucet refill cleanly', () => {
  const mult100x = 100n * 10n ** 18n;
  const mult1x = 1n * 10n ** 18n;
  const ed = flopToRaw(0.01);

  // 1. computeRecoveryGasReserveRaw scales cleanly across 0x, 1x, and 100x (strictly exceeding live 1.662 FLOP timeout requirement at 100x)
  assert.equal(computeRecoveryGasReserveRaw(0n), 0n);
  assert.equal(computeRecoveryGasReserveRaw(-1n), 0n);
  const reserve1x = computeRecoveryGasReserveRaw(mult1x);
  assert.ok(reserve1x > flopToRaw(0.12) && reserve1x < flopToRaw(0.20));
  const reserve100x = computeRecoveryGasReserveRaw(mult100x);
  assert.ok(
    reserve100x >= flopToRaw(1.88) && reserve100x <= flopToRaw(1.90),
    `Expected ~1.881 FLOP recovery gas reserve at 100x, got ${reserve100x.toString()}`
  );

  // 2. Exact Dec 26 Run #51956529852 reproduction (8.08 FLOP free at 100x fee):
  //    With reserveRecoveryGas=true, auto-escrow caps at 4.5 FLOP (blocking the 6.1 FLOP offer that caused the deadlock)
  //    and leaves >= 2.3 FLOP free even after paying escrow + ~1.25 FLOP open fee+tip (> 1.662 FLOP timeout threshold!).
  const repro = computeSafeAutoEscrowRaw({
    freeRaw: flopToRaw(8.08),
    existentialDepositRaw: ed,
    nextFeeMultiplierRaw: mult100x,
    maxCapRaw: flopToRaw(DEFAULT_MAX_AUTO_ESCROW_PER_SESSION_FLOP),
    reserveRecoveryGas: true,
  });
  assert.equal(repro.ok, true);
  if (repro.ok) {
    assert.equal(repro.escrowFlop, 4.5);
    assert.ok(repro.escrowRaw < flopToRaw(6.1), 'Must block 6.1 FLOP offer at 8.08 FLOP balance under 100x fees');
    const postOpenFree = flopToRaw(8.08) - repro.escrowRaw - flopToRaw(1.25);
    assert.ok(
      postOpenFree > flopToRaw(1.70),
      `Post-open free balance must strictly cover 100x timeout recovery gas (> 1.662 FLOP), got ${postOpenFree.toString()}`
    );
  }

  // 3. Zero dead zone between computeFaucetSkipBalanceFloorRaw(100x) and spendable auto-escrow + 3x miner floor
  const floor100x = computeFaucetSkipBalanceFloorRaw(mult100x);
  assert.ok(floor100x > flopToRaw(6.85) && floor100x < flopToRaw(7.0));
  assert.equal(computeFaucetSkipBalanceFloorRaw(2_290_000_000_000_000_000n), flopToRaw(2.0));

  const atExactFloor = computeSafeAutoEscrowRaw({
    freeRaw: floor100x,
    existentialDepositRaw: ed,
    nextFeeMultiplierRaw: mult100x,
    maxCapRaw: flopToRaw(DEFAULT_MAX_AUTO_ESCROW_PER_SESSION_FLOP),
    reserveRecoveryGas: true,
  });
  assert.equal(atExactFloor.ok, true);
  if (atExactFloor.ok) {
    assert.equal(
      isMinerProfitableEscrow(atExactFloor.escrowRaw, atExactFloor.estimatedFeeRaw),
      true,
      'Balance at exact faucet skip floor must always size a miner-profitable escrow (zero dead zone)'
    );
  }
  const justBelowFloorGate = shouldSkipFaucetForCurrentBatch({
    freeRaw: floor100x - 1n,
    nextFeeMultiplierRaw: mult100x,
    recentSettledGross24hRaw: flopToRaw(15),
    rollingCapFlop: 100,
  });
  assert.equal(justBelowFloorGate.skip, false);

  // 4. Phase 2 deadlock breaker helper unlocks ONLY when blocking channel is gas-starved (INSUFFICIENT_BALANCE)
  const stuckCh = '0xc0f1885fe9fb002d68fd8cb17070687443e31c39e3b60bbeb4f96e13cb35314b';
  const healthyCh = '0x1111111111111111111111111111111111111111111111111111111111111111';
  assert.equal(
    shouldUnlockFaucetForGasStarvedRecovery({
      activeOpenChannelId: stuckCh,
      recoveryGasBlockedChannelIds: [stuckCh],
      nonGasBlockedChannelIds: [],
    }),
    true
  );
  assert.equal(
    shouldUnlockFaucetForGasStarvedRecovery({
      activeOpenChannelId: null,
      recoveryGasBlockedChannelIds: [stuckCh],
    }),
    false
  );
  assert.equal(
    shouldUnlockFaucetForGasStarvedRecovery({
      activeOpenChannelId: healthyCh,
      recoveryGasBlockedChannelIds: [],
    }),
    false
  );
  assert.equal(
    shouldUnlockFaucetForGasStarvedRecovery({
      activeOpenChannelId: healthyCh,
      recoveryGasBlockedChannelIds: [stuckCh],
    }),
    false
  );
  assert.equal(
    shouldUnlockFaucetForGasStarvedRecovery({
      activeOpenChannelId: stuckCh,
      recoveryGasBlockedChannelIds: [stuckCh],
      nonGasBlockedChannelIds: [healthyCh],
    }),
    false
  );
});

test('async faucet resilience (#4422/#4279/#4555): extended 12m/15m 202 polling survives Cloudflare 502/504, stops on definitive transfer_failed, and logs signingHeld', async () => {
  assert.equal(DEFAULT_FAUCET_ASYNC_STATUS_TIMEOUT_MS, 720_000);
  assert.equal(DEFAULT_FAUCET_DEADLOCK_STATUS_TIMEOUT_MS, 900_000);
  assert.equal(DEFAULT_FAUCET_SINGLE_REQUEST_TIMEOUT_MS, 45_000);

  const receiptHex = '0x' + 'cd'.repeat(16);
  let mode: 'transient_502_504_then_ok' | 'definitive_transfer_failed' | 'signing_held' =
    'transient_502_504_then_ok';
  let postCount = 0;
  let statusCount = 0;

  await withMockServer(
    (req, res) => {
      const url = req.url || '/';
      if (url === '/chain') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            network: 'testnet',
            genesisHash: FLOP_TESTNET_GENESIS_HASH,
            asyncClaims: true,
          })
        );
        return;
      }
      if (url === '/health') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            ready: mode !== 'signing_held',
            dependencies: {
              signer: { ok: true },
              indexer: { ok: true },
              signing:
                mode === 'signing_held'
                  ? { held: true, reason: 'nonce_gap_hold' }
                  : { held: false, reason: null },
              funding: { faucet: { status: 'open' } },
            },
          })
        );
        return;
      }
      if (url === '/limits') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            network: 'testnet',
            faucet: {
              status: 'open',
              signer: FLOP_TESTNET_FAUCET_SIGNER,
              agent: {
                claimPath: '/v1/testnet/agent-claims',
                refillSpendMultiplier: 2,
                rolling24HourCapFlop: 100,
              },
            },
          })
        );
        return;
      }
      if (url.includes('/transactions')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify([]));
        return;
      }
      if (url === '/v1/testnet/agent-claims' && req.method === 'POST') {
        postCount += 1;
        res.writeHead(202, { 'Content-Type': 'application/json', 'Retry-After': '30' });
        res.end(JSON.stringify({ success: false, status: 'pending', receipt: receiptHex }));
        return;
      }
      if (url === '/v1/testnet/agent-claims/status' && req.method === 'GET') {
        statusCount += 1;
        assert.equal(req.headers.authorization, `Bearer ${receiptHex}`);
        if (mode === 'definitive_transfer_failed') {
          res.writeHead(502, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: false, reason: 'transfer_failed', error: 'tx failed' }));
          return;
        }
        if (statusCount === 1) {
          res.writeHead(502, { 'Content-Type': 'text/html' });
          res.end('<html><body>502 Bad Gateway - Cloudflare</body></html>');
          return;
        }
        if (statusCount === 2) {
          res.writeHead(504, { 'Content-Type': 'text/html' });
          res.end('<html><body>504 Gateway Timeout</body></html>');
          return;
        }
        if (statusCount === 3) {
          res.writeHead(202, { 'Content-Type': 'application/json', 'Retry-After': '25' });
          res.end(JSON.stringify({ success: false, status: 'pending', receipt: receiptHex }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            success: true,
            amount: 36,
            txHash: '0x' + '12'.repeat(32),
            status: 'finalized',
          })
        );
        return;
      }
      res.writeHead(404);
      res.end();
    },
    async (baseUrl) => {
      const cfg: FlopTestnetEnvConfig = {
        network: 'testnet',
        rpcUrl: 'wss://testnet.flop.network',
        gatewayUrl: '',
        faucetUrl: baseUrl,
        explorerUrl: baseUrl,
        roomName: 'd-lesnak1',
        technocoreUrl: 'https://technocore.chat',
        stateFilePath: path.join(os.tmpdir(), `flop-async-resilience-${Date.now()}.json`),
      };
      try {
        // 1. Survives HTML 502, HTML 504, and continued 202 with ZERO duplicate POSTs
        const sleeps1: number[] = [];
        const res1 = await claimTestnetFaucetWithPacing(TEST_SEED_A, cfg, {
          maxAttempts: 2,
          statusPollTimeoutMs: DEFAULT_FAUCET_DEADLOCK_STATUS_TIMEOUT_MS,
          sleepMs: async (ms) => {
            sleeps1.push(ms);
          },
        });
        assert.equal(res1.claimed, true);
        assert.equal(res1.amount, 36);
        assert.equal(res1.transferStatus, 'finalized');
        assert.equal(postCount, 1, 'Must never send a second POST while holding a 202 receipt');
        assert.equal(statusCount, 4);
        assert.deepEqual(sleeps1, [30_000, 10_000, 10_000, 25_000]);

        // 2. Definitive JSON 502 transfer_failed stops immediately (no wasted polling loop)
        mode = 'definitive_transfer_failed';
        postCount = 0;
        statusCount = 0;
        const res2 = await claimTestnetFaucetWithPacing(TEST_SEED_A, cfg, {
          maxAttempts: 2,
          statusPollTimeoutMs: DEFAULT_FAUCET_ASYNC_STATUS_TIMEOUT_MS,
          sleepMs: async () => {},
        });
        assert.equal(res2.claimed, false);
        assert.equal(res2.outcome, 'refused');
        assert.equal(res2.refusalCode, 'transfer_failed');
        assert.equal(postCount, 1);
        assert.equal(statusCount, 1);

        // 3. signing.held=true is surfaced explicitly in preflight unavailability reason
        mode = 'signing_held';
        const res3 = await claimTestnetFaucetWithPacing(TEST_SEED_A, cfg, {
          maxAttempts: 2,
          sleepMs: async () => {},
        });
        assert.equal(res3.claimed, false);
        assert.equal(res3.outcome, 'unavailable');
        assert.equal(res3.attempts, 0);
        assert.match(res3.reason ?? '', /signingHeld=true \[nonce_gap_hold\]/);
      } finally {
        fs.rmSync(cfg.stateFilePath, { force: true });
      }
    }
  );
});

test('single-prefill batch budget rejection: matches 16384/28672 400s, ignores escrow gas budget, and scales dossier in one shot', () => {
  const err28k = new computeChannel.MinerTurnRejectedError(
    400,
    'prompt token count 28955 exceeds single-prefill batch budget 28672'
  );
  const err16k = new computeChannel.MinerTurnRejectedError(
    400,
    'prompt token count 28837 exceeds single-prefill batch budget 16384'
  );
  const errGasBudget = new computeChannel.MinerTurnRejectedError(
    400,
    'turn 2 exceeds channel escrow gas budget (est_gas=6.14 FLOP > budget=5.95 FLOP at 100.)'
  );
  const errBudgetOnly = new computeChannel.MinerTurnRejectedError(
    400,
    'max_model_len 16384 exceeded'
  );
  const errBare413 = new computeChannel.MinerTurnRejectedError(413, 'payload too large');

  // 1. Classifier matches both single-prefill batch budget rejections while rejecting escrow gas budget 400
  assert.equal(isContextLengthTurnRejection(err28k), true);
  assert.equal(isContextLengthTurnRejection(err16k), true);
  assert.equal(isContextLengthTurnRejection(errBudgetOnly), true);
  assert.equal(isContextLengthTurnRejection(errBare413), true);
  assert.equal(isContextLengthTurnRejection(errGasBudget), false);

  // 2. Exact one-shot shrink for 98,730-char rendered dossier:
  //    28,672 budget -> ~82,115 chars (~24k tokens, leaves ~4.6k tokens headroom for 20+ follow-ups)
  const shrunk28k = computeShrunkDossierCharsFromRejection(98_730, err28k);
  assert.ok(
    shrunk28k >= 80_000 && shrunk28k <= 84_000,
    `Expected ~82k chars for 28,672 batch budget, got ${shrunk28k}`
  );

  //    16,384 budget -> ~47,118 chars (~13.7k tokens, leaves ~2.6k tokens headroom for 14+ follow-ups in one shot!)
  const shrunk16k = computeShrunkDossierCharsFromRejection(98_730, err16k);
  assert.ok(
    shrunk16k >= 45_000 && shrunk16k <= 49_000,
    `Expected ~47k chars for 16,384 batch budget, got ${shrunk16k}`
  );

  //    Budget-only error (no actual count) -> ~45,678 chars (~16384 * 0.82 * 3.4)
  const shrunkOnly = computeShrunkDossierCharsFromRejection(98_730, errBudgetOnly);
  assert.ok(shrunkOnly >= 43_000 && shrunkOnly <= 48_000);

  //    Bare 413 fallback -> exact 0.6x shrink (~59,238 chars)
  assert.equal(computeShrunkDossierCharsFromRejection(98_730, errBare413), Math.floor(98_730 * 0.6));
});

test('sdk@0.19.1 hardening (#4641/#4624/#4588/#4602): lease=1 head-only tagging, unleased tie randomization, finalize tip cap, and post-grant openedBlock gate', async () => {
  const agent = '5AgentSelf11111111111111111111111111111111111111';
  const minerExpensive = '5ExpensiveLease111111111111111111111111111111111';
  const minerTieA = '5TieMinerA11111111111111111111111111111111111111';
  const minerTieB = '5TieMinerB11111111111111111111111111111111111111';
  const makeRow = (miner: string, minEscrowFlop: number, nonce: string): IndexerSessionOfferRow => ({
    offer: {
      miner,
      modelHash: '0x' + 'aa'.repeat(32),
      precision: 1,
      enclaveKey: '0x' + '11'.repeat(32),
      minEscrow: flopToRaw(minEscrowFlop).toString(),
      maxTurns: 32,
      maxDuration: '1800',
      expiry: '2200000',
      nonce,
    },
    minerSignature: '0x' + '22'.repeat(64),
    endpoint: `https://${miner.slice(0, 8).toLowerCase()}.example.org`,
    model_slug: 'qwen/qwen3-14b',
  });

  // 1. fetchIndexerSessionOffers passes lease=1 and tags ONLY data[0] on X-Flop-Offer-Lease: leased (#4641)
  let sawLeaseParam = false;
  await withMockServer(
    (req, res) => {
      const u = new URL(req.url || '/', 'http://127.0.0.1');
      if (u.pathname === '/api/session-offers') {
        sawLeaseParam = u.searchParams.get('lease') === '1';
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'X-Flop-Offer-Lease': 'leased',
        });
        res.end(
          JSON.stringify({
            data: [
              makeRow(minerExpensive, 17, '100'),
              makeRow(minerTieA, 3.4, '101'),
              makeRow(minerTieB, 3.4, '102'),
            ],
          })
        );
        return;
      }
      res.writeHead(404);
      res.end();
    },
    async (baseUrl) => {
      const fetched = await fetchIndexerSessionOffers(baseUrl, { minExpiryBlock: 2_199_000n });
      assert.equal(sawLeaseParam, true);
      assert.equal(fetched.ok, true);
      assert.equal(fetched.leased, true);
      assert.equal(fetched.offers[0]?.serverLeased, true);
      assert.equal(fetched.offers[1]?.serverLeased, undefined);
      assert.equal(fetched.offers[2]?.serverLeased, undefined);

      // Issue #4641 repro: leased data[0] (17 FLOP) is dropped by maxFlopRaw=10.5 FLOP ->
      // remaining unleased equal-tier ties MUST randomize instead of always colliding on data[1]!
      const pickLow = selectDirectSessionOffer(fetched.offers, {
        agentAddress: agent,
        maxFlopRaw: flopToRaw(10.5),
        minExpiryBlock: 2_199_000n,
        randomizeTies: true,
        randomFloatFn: () => 0.1,
      });
      const pickHigh = selectDirectSessionOffer(fetched.offers, {
        agentAddress: agent,
        maxFlopRaw: flopToRaw(10.5),
        minExpiryBlock: 2_199_000n,
        randomizeTies: true,
        randomFloatFn: () => 0.9,
      });
      assert.equal(pickLow?.miner, minerTieA);
      assert.equal(pickHigh?.miner, minerTieB);

      // When data[0] IS affordable and in the top tier, leased offer wins deterministically even with randomizeTies=true!
      const leasedAffordable = [
        { ...makeRow(minerTieA, 3.4, '201'), serverLeased: true },
        makeRow(minerTieB, 3.4, '202'),
      ];
      const pickLeased = selectDirectSessionOffer(leasedAffordable, {
        agentAddress: agent,
        maxFlopRaw: flopToRaw(10.5),
        minExpiryBlock: 2_199_000n,
        randomizeTies: true,
        randomFloatFn: () => 0.95,
      });
      assert.equal(pickLeased?.miner, minerTieA);
      assert.equal(pickLeased?.serverLeased, true);
    }
  );

  // 2. Issue #4588: finalize tip ceiling (0.45 FLOP) covers 14.85B refTime u64::MAX saturation (~0.4428 FLOP)
  assert.equal(DEFAULT_FINALIZE_TX_MAX_TIP_FLOP, 0.45);
  const finalizeTip = computeU64MaxSaturationTipRaw({
    txRefTime: 14_847_782_000n,
    blockMaxRefTime: 750_000_000_000n,
    maxCapRaw: flopToRaw(DEFAULT_FINALIZE_TX_MAX_TIP_FLOP),
  });
  assert.ok(
    finalizeTip > flopToRaw(0.40) && finalizeTip <= flopToRaw(DEFAULT_FINALIZE_TX_MAX_TIP_FLOP),
    `Expected ~0.4428 FLOP finalize saturation tip, got ${finalizeTip.toString()}`
  );

  // 3. Issue #4602: channels opened BEFORE/AT the previous faucet grant block do NOT satisfy post-grant spend gate
  const { ss58Address } = seedToSs58(TEST_SEED_A, FLOP_SS58_FORMAT);
  const now = Date.now();
  const grantBlock = 2_020_093;
  let mockChannels: unknown[] = [];
  await withMockServer(
    (req, res) => {
      const url = req.url || '/';
      if (url.includes('/transactions')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify([
            {
              hash: '0x' + '33'.repeat(32),
              blockNumber: grantBlock,
              sender: FLOP_TESTNET_FAUCET_SIGNER,
              section: 'balances',
              method: 'transferKeepAlive',
              success: true,
              timestamp: now - 3_600_000,
              params: [{ Id: ss58Address }, '10,000,000,000,000,000,000'],
            },
          ])
        );
        return;
      }
      if (url.includes('/compute-channels')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: mockChannels }));
        return;
      }
      res.writeHead(404);
      res.end();
    },
    async (baseUrl) => {
      // Straddling channel: opened at #2,019,486 (< grantBlock #2,020,093), settled AFTER grant -> MUST stay inCooldown!
      mockChannels = [
        {
          channelId: '0x' + '99'.repeat(32),
          miner: '5IndependentMiner111111111111111111111111111111',
          status: 'settled',
          escrow: flopToRaw(1.0).toString(),
          minerPaid: flopToRaw(0.85).toString(),
          openedBlock: 2_019_486,
          settlement: { timestamp: now - 1_800_000 },
        },
      ];
      const straddle = await fetchOnchainFaucetCooldown(baseUrl, ss58Address);
      assert.equal(straddle.checked, true);
      assert.equal(straddle.inCooldown, true);
      assert.equal(straddle.postGrantMinerPaidFlop, '0');

      // Channel opened strictly AFTER grantBlock (#2,020,500 > #2,020,093) -> unlocks refill cleanly!
      mockChannels = [
        {
          channelId: '0x' + '88'.repeat(32),
          miner: '5IndependentMiner111111111111111111111111111111',
          status: 'settled',
          escrow: flopToRaw(1.0).toString(),
          minerPaid: flopToRaw(0.85).toString(),
          openedBlock: 2_020_500,
          settlement: { timestamp: now - 1_800_000 },
        },
      ];
      const postOpen = await fetchOnchainFaucetCooldown(baseUrl, ss58Address);
      assert.equal(postOpen.checked, true);
      assert.equal(postOpen.inCooldown, false);
      assert.equal(postOpen.postGrantMinerPaidFlop, '0.85');
    }
  );
});

test('runtime 1014062 (#6378 scaled tip priority), sdk@0.20.0, 10,000 FLOP compounding refills, and Cloudflare 524 resilience', async () => {
  // 1. SDK 0.20.0 admits runtime 1014062 while excluding intermediate candidates 1014059-1014061
  assert.equal(SUPPORTED_SPEC_VERSIONS.includes(1_014_062), true);
  assert.equal(SUPPORTED_SPEC_VERSIONS.includes(1_014_059), false);
  assert.equal(SUPPORTED_SPEC_VERSIONS.includes(1_014_061), false);
  assert.equal(SCALED_TIP_PRIORITY_MIN_SPEC_VERSION, 1_014_062);
  assert.equal(DEFAULT_SCALED_OPEN_TX_FALLBACK_TIP_FLOP, 0.35);
  assert.equal(DEFAULT_SCALED_OPEN_TX_MAX_TIP_FLOP, 1.0);
  assert.equal(DEFAULT_SCALED_RECOVERY_TX_FALLBACK_TIP_FLOP, 0.55);
  assert.equal(DEFAULT_SCALED_RECOVERY_TX_MAX_TIP_FLOP, 1.0);
  assert.equal(DEFAULT_SCALED_RECOVERY_TX_BUMP_TIP_FLOP, 1.2);
  assert.equal(DEFAULT_REFILL_BATCH_GROSS_TARGET_FLOP, 50);

  const mult100x = 100n * 10n ** 18n;
  const mult68x = 68_470_000_000_000_000_000n;
  const mult5x = 5n * 10n ** 18n;

  // 2a. Quiet fee multiplier (< 10x) -> 0 tip
  const quietMult = computeScaledPriorityTipRaw({
    feeMultiplierRaw: mult5x,
    specVersion: 1_014_062,
  });
  assert.equal(quietMult.tipRaw, 0n);
  assert.equal(quietMult.mode, 'quiet');

  // 2b. Legacy spec (< 1014062) preserves exact u64::MAX saturation (~0.0690 FLOP)
  const legacyRes = computeScaledPriorityTipRaw({
    feeMultiplierRaw: mult100x,
    specVersion: 1_014_058,
    txRefTime: 2_332_029_000n,
    blockMaxRefTime: 750_000_000_000n,
  });
  assert.equal(legacyRes.mode, 'legacy_sat');
  assert.ok(legacyRes.tipRaw > flopToRaw(0.0685) && legacyRes.tipRaw < flopToRaw(0.0695));

  // 2c. Runtime 1014062 with >=35% untipped calls landing -> 0 tip (chain not tip-gated)
  const untippedSample = summarizeRecentBlockTips(
    [0n, 0n, flopToRaw(0.05), 0n, flopToRaw(0.1)],
    6
  );
  assert.equal(untippedSample.zeroTipRatioBps, 6_000);
  const quietSampleRes = computeScaledPriorityTipRaw({
    feeMultiplierRaw: mult68x,
    specVersion: 1_014_062,
    recentSample: untippedSample,
  });
  assert.equal(quietSampleRes.tipRaw, 0n);
  assert.equal(quietSampleRes.mode, 'quiet');

  // 2d. Runtime 1014062 live Jan 1 auction (openChannelWithProfiledOffer min=0.25..max=0.90, p40=0.55)
  const jan1OpenSample = summarizeRecentBlockTips(
    [0.25, 0.4, 0.45, 0.5, 0.55, 0.675, 0.72, 0.77, 0.85, 0.9].map((v) => flopToRaw(v)),
    6
  );
  const jan1OpenTip = computeScaledPriorityTipRaw({
    feeMultiplierRaw: mult68x,
    specVersion: 1_014_062,
    recentSample: jan1OpenSample,
    estimatedFeeRaw: flopToRaw(0.77),
    escrowRaw: flopToRaw(3.4),
    maxEscrowShareBps: DEFAULT_SCALED_OPEN_TIP_MAX_ESCROW_SHARE_BPS,
  });
  assert.equal(jan1OpenTip.mode, 'scaled_live');
  // p40 (idx 3 of 10 = 0.50 FLOP) * 1.10 = 0.55 FLOP (within 0.75 hard cap and 25% * 3.4 = 0.85 escrow cap)
  assert.equal(jan1OpenTip.tipRaw, flopToRaw(0.55));

  // 2e. Whale outlier protection: even if recent opens pay 5-13 FLOP tips, cap strictly at 0.75 FLOP (and <= 25% of small escrow)
  const whaleSample = summarizeRecentBlockTips(
    [3.0, 5.0, 8.0, 12.0].map((v) => flopToRaw(v)),
    6
  );
  const cappedWhale = computeScaledPriorityTipRaw({
    feeMultiplierRaw: mult100x,
    specVersion: 1_014_062,
    recentSample: whaleSample,
    escrowRaw: flopToRaw(4.0),
    maxEscrowShareBps: DEFAULT_SCALED_OPEN_TIP_MAX_ESCROW_SHARE_BPS,
  });
  assert.equal(cappedWhale.tipRaw, flopToRaw(DEFAULT_SCALED_OPEN_TX_MAX_TIP_FLOP));

  const smallEscrowCapped = computeScaledPriorityTipRaw({
    feeMultiplierRaw: mult68x,
    specVersion: 1_014_062,
    recentSample: whaleSample,
    estimatedFeeRaw: flopToRaw(0.77),
    escrowRaw: flopToRaw(1.6), // 25% = 0.40 FLOP < 0.75 hard cap
    maxEscrowShareBps: DEFAULT_SCALED_OPEN_TIP_MAX_ESCROW_SHARE_BPS,
  });
  assert.equal(smallEscrowCapped.tipRaw, flopToRaw(0.4));

  // 2f. Sparse/empty sample falls back cleanly to 0.35 FLOP on 1014062
  const emptyRes = computeScaledPriorityTipRaw({
    feeMultiplierRaw: mult100x,
    specVersion: 1_014_062,
    recentSample: summarizeRecentBlockTips([], 6),
    estimatedFeeRaw: flopToRaw(1.12),
  });
  assert.equal(emptyRes.mode, 'scaled_fallback');
  assert.equal(emptyRes.tipRaw, flopToRaw(DEFAULT_SCALED_OPEN_TX_FALLBACK_TIP_FLOP));

  // 3. Zero dead zone between faucet skip floor and auto-escrow when estimatedTipRaw is reserved on 1014062
  const tip65 = flopToRaw(0.65);
  const floorWithTip = computeFaucetSkipBalanceFloorRaw(mult100x, tip65);
  assert.equal(floorWithTip - computeFaucetSkipBalanceFloorRaw(mult100x), tip65);
  const sizingWithTip = computeSafeAutoEscrowRaw({
    freeRaw: floorWithTip,
    existentialDepositRaw: flopToRaw(0.01),
    nextFeeMultiplierRaw: mult100x,
    maxCapRaw: flopToRaw(DEFAULT_MAX_AUTO_ESCROW_PER_SESSION_FLOP),
    estimatedTipRaw: tip65,
    reserveRecoveryGas: true,
  });
  assert.equal(sizingWithTip.ok, true);
  if (sizingWithTip.ok) {
    assert.ok(sizingWithTip.escrowRaw >= flopToRaw(3.4));
  }

  // 4. Compounding refill unlock under 10,000 FLOP cap: unlocks at 50 FLOP settled gross spend (NOT waiting for 5,000!)
  const compoundUnlock = shouldSkipFaucetForCurrentBatch({
    freeRaw: flopToRaw(35),
    nextFeeMultiplierRaw: mult68x,
    recentSettledGross24hRaw: flopToRaw(52),
    rollingCapFlop: DEFAULT_ROLLING_24H_FAUCET_CAP_FLOP,
  });
  assert.equal(compoundUnlock.skip, false);
  assert.equal(compoundUnlock.fullRefillGrossTargetRaw, flopToRaw(50));

  // 5. Cloudflare 524 HTML sanitizer + HTTP 202 async receipt polling survives transient 524 with 0 duplicate POSTs
  assert.equal(
    sanitizeFaucetBody('<!DOCTYPE html><html><title>524: A timeout occurred</title></html>', 524),
    'Cloudflare origin timeout (Error 524)'
  );
  const receiptHex = '0x' + 'ee'.repeat(16);
  let postHits = 0;
  let statusHits = 0;
  let chainHits = 0;
  await withMockServer(
    (req, res) => {
      const url = req.url || '/';
      if (url === '/chain') {
        chainHits += 1;
        if (chainHits === 1) {
          res.writeHead(524, { 'Content-Type': 'text/html' });
          res.end('<html><title>524: A timeout occurred</title></html>');
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            network: 'testnet',
            genesisHash: FLOP_TESTNET_GENESIS_HASH,
            asyncClaims: true,
          })
        );
        return;
      }
      if (url === '/health') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            ready: true,
            dependencies: {
              signer: { ok: true },
              indexer: { ok: true },
              signing: { held: false },
              funding: { faucet: { status: 'open' } },
            },
          })
        );
        return;
      }
      if (url === '/limits') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            network: 'testnet',
            faucet: {
              status: 'open',
              signer: FLOP_TESTNET_FAUCET_SIGNER,
              agent: {
                claimPath: '/v1/testnet/agent-claims',
                refillSpendMultiplier: 2,
                rolling24HourCapFlop: 10000,
              },
            },
          })
        );
        return;
      }
      if (url.includes('/transactions')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify([]));
        return;
      }
      if (url === '/v1/testnet/agent-claims' && req.method === 'POST') {
        postHits += 1;
        res.writeHead(202, { 'Content-Type': 'application/json', 'Retry-After': '10' });
        res.end(JSON.stringify({ success: false, status: 'pending', receipt: receiptHex }));
        return;
      }
      if (url === '/v1/testnet/agent-claims/status' && req.method === 'GET') {
        statusHits += 1;
        if (statusHits === 1) {
          res.writeHead(524, { 'Content-Type': 'text/html' });
          res.end('<html><title>524: A timeout occurred</title></html>');
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            success: true,
            amount: 41,
            txHash: '0x' + '56'.repeat(32),
            status: 'finalized',
          })
        );
        return;
      }
      res.writeHead(404);
      res.end();
    },
    async (baseUrl) => {
      const cfg: FlopTestnetEnvConfig = {
        network: 'testnet',
        rpcUrl: 'wss://testnet.flop.network',
        gatewayUrl: '',
        faucetUrl: baseUrl,
        explorerUrl: baseUrl,
        roomName: 'd-lesnak1',
        technocoreUrl: 'https://technocore.chat',
        stateFilePath: path.join(os.tmpdir(), `flop-cf524-test-${Date.now()}.json`),
      };
      try {
        const res = await claimTestnetFaucetWithPacing(TEST_SEED_A, cfg, {
          maxAttempts: 2,
          statusPollTimeoutMs: DEFAULT_FAUCET_ASYNC_STATUS_TIMEOUT_MS,
          sleepMs: async () => {},
        });
        assert.equal(chainHits, 2, 'Preflight /chain should politely retry transient Cloudflare 524 once');
        assert.equal(postHits, 1, 'Must never send duplicate POST after 202 receipt');
        assert.equal(statusHits, 2, 'Async receipt polling must survive Cloudflare 524');
        assert.equal(res.claimed, true);
        assert.equal(res.amount, 41);
      } finally {
        fs.rmSync(cfg.stateFilePath, { force: true });
      }
    }
  );
});

test('deep 96-turn sliding-window, #4782 capacity-bond guard, #4361 cross-call tip normalization, and elite 3600b deep-session selection', async () => {
  // 1. Issue #4782 D-0418 exact integer bond formula (verified against live RPC #2,298,000)
  assert.equal(DEFAULT_MIN_MINER_SELF_STAKE_RAW, 10_000n * 10n ** 18n);
  assert.equal(DEFAULT_CAPACITY_STAKE_PER_GFLOP_RAW, 33_068_783_068n);
  assert.equal(DEFAULT_CALIBRATION_LEASE_BLOCKS, 604_800n);
  assert.equal(DEFAULT_SURGE_STAKE_MULTIPLIER_PPM, 1_250_000n);

  const exactRequired133965 = 13_349_124_999_920_692_720_000n;
  const slashedMiner = evaluateMinerBondHealth({
    capGflopsPerSec: 133_965n,
    isActive: true,
    isBlacklisted: false,
    selfStakeRaw: exactRequired133965 - 4_300_000_000_000_000n, // -0.0043 FLOP live slash deficit
    sponsoredStakeRaw: 0n,
  });
  assert.equal(slashedMiner.requiredStakeRaw, exactRequired133965);
  assert.equal(slashedMiner.isUnderCapacityBonded, true);
  assert.equal(slashedMiner.shortfallRaw, 4_300_000_000_000_000n);

  // Even 1 planck below requiredStake fails closed; exact equality or sponsored top-up passes
  const onePlanckShort = evaluateMinerBondHealth({
    capGflopsPerSec: 133_965n,
    isActive: true,
    selfStakeRaw: exactRequired133965 - 1n,
  });
  assert.equal(onePlanckShort.isUnderCapacityBonded, true);
  assert.equal(onePlanckShort.shortfallRaw, 1n);

  const exactBondedWithSponsor = evaluateMinerBondHealth({
    capGflopsPerSec: 133_965n,
    isActive: true,
    selfStakeRaw: 10_000n * 10n ** 18n,
    sponsoredStakeRaw: exactRequired133965 - 10_000n * 10n ** 18n,
  });
  assert.equal(exactBondedWithSponsor.isUnderCapacityBonded, false);
  assert.equal(exactBondedWithSponsor.shortfallRaw, 0n);

  const blacklistedButRich = evaluateMinerBondHealth({
    capGflopsPerSec: 133_965n,
    isActive: true,
    isBlacklisted: true,
    selfStakeRaw: 50_000n * 10n ** 18n,
  });
  assert.equal(blacklistedButRich.isUnderCapacityBonded, true);

  const inactiveButRich = evaluateMinerBondHealth({
    capGflopsPerSec: 133_965n,
    isActive: false,
    selfStakeRaw: 50_000n * 10n ** 18n,
  });
  assert.equal(inactiveButRich.isUnderCapacityBonded, true);

  // selectDirectSessionOffer hard-skips under-bonded miners even if faster and cheaper
  const agent = '5AgentSelf11111111111111111111111111111111111111';
  const mSlashed = '5SlashedFast111111111111111111111111111111111111';
  const mHealthy = '5HealthyBond111111111111111111111111111111111111';
  const curBlk = 2_318_880n;
  const bondOffers: IndexerSessionOfferRow[] = [
    makeOffer({ miner: mSlashed, model: 'qwen/qwen3-14b', minEscrowFlop: 1.0, expiry: (curBlk + 900n).toString() }),
    makeOffer({ miner: mHealthy, model: 'qwen/qwen3-14b', minEscrowFlop: 3.5, expiry: (curBlk + 900n).toString() }),
  ];
  const bondPick = selectDirectSessionOffer(bondOffers, {
    agentAddress: agent,
    maxFlopRaw: flopToRaw(10.5),
    minExpiryBlock: curBlk,
    minerCapacityProfiles: {
      [mSlashed]: {
        ...evaluateMinerCapacityProfile({ burstCap: 400_000n, reservationRate: 18_000n, currentBlock: curBlk }),
        isUnderCapacityBonded: true,
        bondShortfallRaw: 4_300_000_000_000_000n,
      },
      [mHealthy]: {
        ...evaluateMinerCapacityProfile({ burstCap: 250_000n, reservationRate: 11_000n, currentBlock: curBlk }),
        isUnderCapacityBonded: false,
        bondShortfallRaw: 0n,
      },
    },
  });
  assert.equal(bondPick?.miner, mHealthy);

  // 2. Prefix-preserving sliding window keeps system + warmup + 104k dossier byte-identical across 96 turns
  assert.equal(DEFAULT_SLIDING_WINDOW_RECENT_PAIRS, 6);
  const pinnedMsgs: Array<{ role: 'system' | 'user' | 'assistant'; content: string }> = [
    { role: 'system', content: 'SYS_PROMPT' },
    { role: 'user', content: 'WARMUP_USER' },
    { role: 'assistant', content: 'WARMUP_ASST' },
    { role: 'user', content: 'D'.repeat(104_000) },
    { role: 'assistant', content: 'DOSSIER_REPLY' },
  ];
  let rolling = [...pinnedMsgs];
  let compactions = 0;
  const distinctPrompts = new Set<string>();
  for (let t = 1; t <= 94; t++) {
    const prompt = buildMultiTurnFollowUpPrompt('compute-channel-settlement', t, `Reply #${t} cites M01 and 148000.`);
    distinctPrompts.add(prompt);
    const res = compactMultiTurnMessagesForContextWindow({
      messages: rolling,
      nextUserPrompt: prompt,
      maxContextChars: DEFAULT_MAX_MULTI_TURN_CONTEXT_CHARS,
      pinnedPrefixCount: 5,
      keepRecentPairs: DEFAULT_SLIDING_WINDOW_RECENT_PAIRS,
    });
    assert.ok(res.totalChars <= DEFAULT_MAX_MULTI_TURN_CONTEXT_CHARS, `Turn ${t} exceeded context ceiling`);
    // Exact byte-identical prefix preserved for vLLM automatic prefix caching
    for (let i = 0; i < 5; i++) {
      assert.equal(res.messages[i]?.content, pinnedMsgs[i].content);
    }
    if (res.compacted) compactions++;
    rolling = [...res.messages, { role: 'assistant', content: `Compact structured answer #${t}: ` + 'A'.repeat(420) }];
  }
  assert.ok(compactions > 0, 'Sliding window must engage before turn 96 so turns 33-96 continue cleanly');
  assert.equal(distinctPrompts.size, 94, 'All 94 follow-up prompts across a 96-turn session must be distinct');

  // 3. Issue #4361 weight-normalized cross-call tip conversion (1014062 #6378 priority formula)
  // registerSessionEvidence (refTime=1.1e9 -> n=681) paying 0.30 FLOP equals openChannel (refTime=2.332e9 -> n=321) paying ~0.636 FLOP
  const equivOpenTip = normalizeCrossCallTipByWeightRaw({
    otherTipRaw: flopToRaw(0.3),
    otherRefTime: 1_100_000_000n,
    otherBytes: 380n,
    selfRefTime: 2_332_029_000n,
    selfBytes: 550n,
  });
  assert.ok(
    equivOpenTip > flopToRaw(0.63) && equivOpenTip < flopToRaw(0.65),
    `Expected ~0.636 FLOP equivalent open tip, got ${equivOpenTip.toString()}`
  );
  // Mock RPC with 0 openChannel calls and 4 registerSessionEvidence calls triggers cross_call_normalized fallback
  const makeMockRpc = (extrinsics: Array<{ section: string; method: string; tip: string }>) => ({
    rpc: {
      chain: {
        getFinalizedHead: async () => '0xhead',
        getHeader: async () => ({ number: { toString: () => '100' } }),
        getBlockHash: async (b: number) => `0xh${b}`,
        getBlock: async () => ({
          block: {
            extrinsics: extrinsics.map((e) => ({
              isSigned: true,
              method: { section: e.section, method: e.method },
              tip: { toString: () => e.tip },
            })),
          },
        }),
      },
    },
  });
  const crossRpc = makeMockRpc([
    { section: 'computeChannel', method: 'registerSessionEvidence', tip: flopToRaw(0.25).toString() },
    { section: 'computeChannel', method: 'registerSessionEvidence', tip: flopToRaw(0.3).toString() },
  ]);
  const crossSample = await sampleRecentBlockCallTipsRaw(
    crossRpc as unknown as Parameters<typeof sampleRecentBlockCallTipsRaw>[0],
    ['computeChannel.openChannelWithProfiledOffer'],
    { blocksToSample: 2 }
  );
  assert.equal(crossSample?.source, 'cross_call_normalized');
  assert.equal(crossSample?.sampleCount, 4);
  assert.ok((crossSample?.p40Raw ?? 0n) > flopToRaw(0.52));

  // Direct calls (>= 2) still take precedence over cross-call fallback
  const directRpc = makeMockRpc([
    { section: 'computeChannel', method: 'openChannelWithProfiledOffer', tip: flopToRaw(0.42).toString() },
    { section: 'computeChannel', method: 'registerSessionEvidence', tip: flopToRaw(0.9).toString() },
  ]);
  const directSample = await sampleRecentBlockCallTipsRaw(
    directRpc as unknown as Parameters<typeof sampleRecentBlockCallTipsRaw>[0],
    ['computeChannel.openChannelWithProfiledOffer'],
    { blocksToSample: 2 }
  );
  assert.equal(directSample?.source, 'direct');
  assert.equal(directSample?.sampleCount, 2);
  assert.equal(directSample?.medianRaw, flopToRaw(0.42));

  // 4. Elite fast (>=12k G/s, >=2 slots, maxTurns>=32) 3,600-block miner gets zero shortDurationPenalty
  const mElite3600 = '5EliteDeep36001111111111111111111111111111111111';
  const mElite1440 = '5EliteShort1441111111111111111111111111111111111';
  const deepOffers: IndexerSessionOfferRow[] = [
    {
      ...makeOffer({ miner: mElite1440, model: 'qwen/qwen3-14b', minEscrowFlop: 3.5, expiry: (curBlk + 900n).toString() }),
      offer: {
        ...makeOffer({ miner: mElite1440, model: 'qwen/qwen3-14b', minEscrowFlop: 3.5, expiry: (curBlk + 900n).toString() }).offer,
        maxDuration: '1440',
        maxTurns: 20,
      },
    },
    {
      ...makeOffer({ miner: mElite3600, model: 'qwen/qwen3-14b', minEscrowFlop: 3.5, expiry: (curBlk + 900n).toString() }),
      offer: {
        ...makeOffer({ miner: mElite3600, model: 'qwen/qwen3-14b', minEscrowFlop: 3.5, expiry: (curBlk + 900n).toString() }).offer,
        maxDuration: '3600',
        maxTurns: 64,
      },
    },
  ];
  const elitePick = selectDirectSessionOffer(deepOffers, {
    agentAddress: agent,
    maxFlopRaw: flopToRaw(10.5),
    minExpiryBlock: curBlk,
    minerCapacityProfiles: {
      [mElite1440]: evaluateMinerCapacityProfile({ burstCap: 360_000n, reservationRate: 14_000n, currentBlock: curBlk }),
      [mElite3600]: evaluateMinerCapacityProfile({ burstCap: 500_000n, reservationRate: 18_500n, currentBlock: curBlk }),
    },
  });
  assert.equal(elitePick?.miner, mElite3600, 'Faster 18.5k G/s 3600-block deep-session miner must not be penalized behind 1440-block miner');

  // 5. Mixed-case model_slug from indexers like flopdoctor.xyz ("Qwen/Qwen3-32B-FP8", "Qwen/Qwen3-14B")
  //    must canonicalize to lowercase OpenRouter slug matching miner /session/info requestedSlug.
  const mixedCasePick = selectDirectSessionOffer(
    [
      makeOffer({
        miner: mHealthy,
        model: 'Qwen/Qwen3-32B-FP8',
        minEscrowFlop: 5.8,
        expiry: (curBlk + 900n).toString(),
      }),
    ],
    {
      agentAddress: agent,
      maxFlopRaw: flopToRaw(10.5),
      minExpiryBlock: curBlk,
    }
  );
  assert.equal(mixedCasePick?.model, 'qwen/qwen3-32b-fp8');
});

test('parallel multi-slot engine, AsyncMutex, 2h FLOPScan health scoring, finality lag gate, compounding escrow cap, and DeepSeek Tier-0 priority', async () => {
  // 1. AsyncMutex enforces strict FIFO exclusion across concurrent single-wallet open submissions
  const mutex = createAsyncMutex();
  const events: string[] = [];
  let active = 0;
  await Promise.all(
    [1, 2, 3].map((id) =>
      mutex.runExclusive(async () => {
        active += 1;
        assert.equal(active, 1, 'AsyncMutex must never permit overlapping critical sections');
        events.push(`enter-${id}`);
        await new Promise((r) => setTimeout(r, 10));
        events.push(`exit-${id}`);
        active -= 1;
      })
    )
  );
  assert.deepEqual(events, ['enter-1', 'exit-1', 'enter-2', 'exit-2', 'enter-3', 'exit-3']);

  // 2. Parallel slot planner scales safely with balance, existing active opens, and network timeout waves
  assert.equal(DEFAULT_MAX_PARALLEL_SESSIONS, 4);
  assert.equal(DEFAULT_COMPOUNDING_MAX_AUTO_ESCROW_FLOP, 20.0);
  const mult100x = 100n * 10n ** 18n;
  const plan34With1Open = computeParallelSlotPlan({
    freeRaw: flopToRaw(34),
    nextFeeMultiplierRaw: mult100x,
    estimatedTipRaw: flopToRaw(1.0),
    activeOpenCount: 1,
    maxConcurrency: 4,
    maxSessions: 4,
  });
  assert.equal(plan34With1Open.slotCount, 3, '34 FLOP with 1 active open should cleanly launch 3 parallel slots');

  const plan45With0Open = computeParallelSlotPlan({
    freeRaw: flopToRaw(45),
    nextFeeMultiplierRaw: mult100x,
    estimatedTipRaw: flopToRaw(1.0),
    activeOpenCount: 0,
    maxConcurrency: 4,
    maxSessions: 4,
  });
  assert.equal(plan45With0Open.slotCount, 4);

  const planTimeoutWave = computeParallelSlotPlan({
    freeRaw: flopToRaw(100),
    nextFeeMultiplierRaw: mult100x,
    estimatedTipRaw: flopToRaw(1.0),
    activeOpenCount: 0,
    maxConcurrency: 4,
    maxSessions: 4,
    networkTimeoutWave: true,
  });
  assert.equal(planTimeoutWave.slotCount, 1, 'Network-wide timeout wave must throttle concurrency down to 1');

  const planAtCap = computeParallelSlotPlan({
    freeRaw: flopToRaw(100),
    nextFeeMultiplierRaw: mult100x,
    activeOpenCount: 4,
    maxConcurrency: 4,
    maxSessions: 4,
  });
  assert.equal(planAtCap.slotCount, 0);

  const planDeadlock = computeParallelSlotPlan({
    freeRaw: flopToRaw(100),
    nextFeeMultiplierRaw: mult100x,
    activeOpenCount: 1,
    maxConcurrency: 4,
    maxSessions: 4,
    hasGasStarvedDeadlock: true,
  });
  assert.equal(planDeadlock.slotCount, 0);

  // 3. Compounding auto-escrow cap scales cleanly as wallet compounds past 80/160 FLOP
  assert.equal(computeEffectiveAutoEscrowCapFlop(flopToRaw(45)), 10.5);
  assert.equal(computeEffectiveAutoEscrowCapFlop(flopToRaw(110)), 15.0);
  assert.equal(computeEffectiveAutoEscrowCapFlop(flopToRaw(220)), 20.0);
  assert.equal(computeEffectiveAutoEscrowCapFlop(flopToRaw(220), 8.0), 8.0);

  // 4. Finality-lag safety gate matches FLOPScan warn threshold (30 blocks) & safeMode
  assert.equal(DEFAULT_MAX_FINALITY_LAG_BLOCKS, 30n);
  assert.equal(
    evaluateChainFinalityGate({ bestBlock: 2_320_890n, finalizedBlock: 2_320_886n }).healthy,
    true
  );
  const lagBlocked = evaluateChainFinalityGate({ bestBlock: 2_320_950n, finalizedBlock: 2_320_900n });
  assert.equal(lagBlocked.healthy, false);
  assert.equal(lagBlocked.lagBlocks, 50n);
  assert.equal(
    evaluateChainFinalityGate({ bestBlock: 2_320_890n, finalizedBlock: 2_320_889n, safeMode: true }).healthy,
    false
  );

  // 5. FLOPScan 2h network miner health scoring + selectDirectSessionOffer exclusion/penalty
  const now = 1_798_884_000_000;
  const mSevere = '5SevereBroken11111111111111111111111111111111111';
  const mFlaky = '5FlakyMiner1111111111111111111111111111111111111';
  const mSolid = '5SolidMiner1111111111111111111111111111111111111';
  const health = evaluateNetworkMinerHealth(
    [
      { miner: mSevere, status: 'timedout', updatedAt: now - 300_000 },
      { miner: mSevere, status: 'timedout', updatedAt: now - 600_000 },
      { miner: mSevere, status: 'expired', updatedAt: now - 900_000 },
      { miner: mFlaky, status: 'timedout', updatedAt: now - 300_000 },
      { miner: mFlaky, status: 'timedout', updatedAt: now - 500_000 },
      { miner: mFlaky, status: 'settled', updatedAt: now - 700_000 },
      { miner: mSolid, status: 'settled', updatedAt: now - 200_000 },
      { miner: mSolid, status: 'settled', updatedAt: now - 400_000 },
      // Stale (> 2h old) timeout must be ignored
      { miner: mSolid, status: 'timedout', updatedAt: now - 4 * 3_600_000 },
    ],
    { nowMs: now }
  );
  assert.deepEqual(health.severeUnhealthyMiners, [mSevere]);
  assert.equal(health.unhealthyMiners.includes(mFlaky), true);
  assert.deepEqual(health.provenMiners, [mSolid]);
  assert.equal(health.networkTimeoutWave, false);

  const waveRows = [
    ...Array.from({ length: 16 }, (_, i) => ({ miner: `5Bad${i}`, status: 'timedout', updatedAt: now - 60_000 })),
    ...Array.from({ length: 5 }, (_, i) => ({ miner: `5Ok${i}`, status: 'settled', updatedAt: now - 60_000 })),
  ];
  assert.equal(evaluateNetworkMinerHealth(waveRows, { nowMs: now }).networkTimeoutWave, true);

  const agent = '5AgentSelf11111111111111111111111111111111111111';
  const blk = 2_320_900n;
  const pickHealthy = selectDirectSessionOffer(
    [
      makeOffer({ miner: mSevere, model: 'qwen/qwen3-14b', minEscrowFlop: 1.0, expiry: (blk + 900n).toString() }),
      makeOffer({ miner: mFlaky, model: 'qwen/qwen3-14b', minEscrowFlop: 1.5, expiry: (blk + 900n).toString() }),
      makeOffer({ miner: mSolid, model: 'qwen/qwen3-14b', minEscrowFlop: 3.5, expiry: (blk + 900n).toString() }),
    ],
    {
      agentAddress: agent,
      maxFlopRaw: flopToRaw(10.5),
      minExpiryBlock: blk,
      preferredProvenMiners: health.provenMiners,
      unhealthyMiners: health.unhealthyMiners,
      severeUnhealthyMiners: health.severeUnhealthyMiners,
    }
  );
  assert.equal(pickHealthy?.miner, mSolid);

  // 6. DeepSeek-V4.1-Flash-1017 promoted to Tier-0 (2,350 bps > 14B 1,000 bps)
  assert.equal(estimateModelGnFactorBps('deepseek-ai/deepseek-v4.1-flash-1017'), 2_350);
  const pickDeepSeek = selectDirectSessionOffer(
    [
      makeOffer({ miner: mFlaky, model: 'qwen/qwen3-14b', minEscrowFlop: 4.0, expiry: (blk + 900n).toString() }),
      makeOffer({ miner: mSolid, model: 'deepseek-ai/DeepSeek-V4.1-Flash-1017', minEscrowFlop: 4.0, expiry: (blk + 900n).toString() }),
    ],
    {
      agentAddress: agent,
      maxFlopRaw: flopToRaw(10.5),
      minExpiryBlock: blk,
    }
  );
  assert.equal(pickDeepSeek?.miner, mSolid);
  assert.equal(pickDeepSeek?.model, 'deepseek-ai/deepseek-v4.1-flash-1017');
});

test('pre-open /session/info-proof readiness, whitelist-domain exclusion, high-escrow ROI guard, and dual-feed health overlap', async () => {
  // 1. Pre-open /session/info-proof rejects ready=false, model mismatch, and genesis mismatch with 0 FLOP burned
  const makeMockFetch = (proofStatus: number, proofBody: unknown): typeof fetch => {
    return (async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith('/session/info')) {
        return new Response('{"error":"unauthorized"}', {
          status: 401,
          headers: { 'x-flop-session-challenge': 'a'.repeat(64) },
        });
      }
      if (url.endsWith('/session/info-proof')) {
        return new Response(typeof proofBody === 'string' ? proofBody : JSON.stringify(proofBody), {
          status: proofStatus,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response('not found', { status: 404 });
    }) as typeof fetch;
  };

  const unreadyProbe = await probeMinerEndpointLiveness('https://unready.example.com', {
    verifyInfoProof: true,
    expectedModel: 'qwen/qwen3-8b',
    fetchImpl: makeMockFetch(200, {
      genesis_hash: '918abd58fb16306b30ef3886514cfaebffecb4de43e82b6f8ec4795c43cfd800',
      ready: false,
      model_identity: { requested_slug: 'qwen/qwen3-8b' },
    }),
  });
  assert.equal(unreadyProbe.alive, false);
  assert.ok(unreadyProbe.reason?.includes('ready=false'));

  const wrongModelProbe = await probeMinerEndpointLiveness('https://mismatch.example.com', {
    verifyInfoProof: true,
    expectedModel: 'qwen/qwen3-32b-fp8',
    fetchImpl: makeMockFetch(200, {
      genesis_hash: '918abd58fb16306b30ef3886514cfaebffecb4de43e82b6f8ec4795c43cfd800',
      ready: true,
      model_identity: { requested_slug: 'qwen/qwen3-8b' },
    }),
  });
  assert.equal(wrongModelProbe.alive, false);
  assert.ok(wrongModelProbe.reason?.includes('model mismatch'));

  const wrongGenesisProbe = await probeMinerEndpointLiveness('https://devnet.example.com', {
    verifyInfoProof: true,
    expectedModel: 'qwen/qwen3-32b-fp8',
    expectedGenesisHash: '0x918abd58fb16306b30ef3886514cfaebffecb4de43e82b6f8ec4795c43cfd800',
    fetchImpl: makeMockFetch(200, {
      genesis_hash: '0000000000000000000000000000000000000000000000000000000000000000',
      ready: true,
      model_identity: { requested_slug: 'qwen/qwen3-32b-fp8' },
    }),
  });
  assert.equal(wrongGenesisProbe.alive, false);
  assert.ok(wrongGenesisProbe.reason?.includes('genesis mismatch'));

  const readyProbe = await probeMinerEndpointLiveness('https://healthy.example.com', {
    verifyInfoProof: true,
    expectedModel: 'qwen/qwen3-32b-fp8',
    expectedGenesisHash: '0x918abd58fb16306b30ef3886514cfaebffecb4de43e82b6f8ec4795c43cfd800',
    fetchImpl: makeMockFetch(200, {
      genesis_hash: '918abd58fb16306b30ef3886514cfaebffecb4de43e82b6f8ec4795c43cfd800',
      ready: true,
      model_identity: { requested_slug: 'qwen/qwen3-32b-fp8' },
    }),
  });
  assert.equal(readyProbe.alive, true);

  const legacy404Probe = await probeMinerEndpointLiveness('https://legacy.example.com', {
    verifyInfoProof: true,
    expectedModel: 'qwen/qwen3-14b',
    fetchImpl: makeMockFetch(404, 'Not Found'),
  });
  assert.equal(legacy404Probe.alive, true);

  // 2. Whitelist-gated dailyeveryone.net hard-excluded by default unless explicit minerUrl override
  assert.ok(FLOP_TESTNET_EXCLUDED_ENDPOINT_SUFFIXES.includes('dailyeveryone.net'));
  const agent = '5AgentSelf22222222222222222222222222222222222222';
  const mDaily = '5DailyWhitelist111111111111111111111111111111111';
  const mOpen = '5OpenHealthy111111111111111111111111111111111111';
  const blk = 2_326_500n;
  const pickNotDaily = selectDirectSessionOffer(
    [
      makeOffer({
        miner: mDaily,
        endpoint: 'https://daily03.dailyeveryone.net',
        model: 'qwen/qwen3-32b-fp8',
        minEscrowFlop: 4.0,
        maxTurns: 64,
        expiry: (blk + 900n).toString(),
      }),
      makeOffer({
        miner: mOpen,
        endpoint: 'https://open.example.org',
        model: 'qwen/qwen3-14b',
        minEscrowFlop: 4.5,
        maxTurns: 64,
        expiry: (blk + 900n).toString(),
      }),
    ],
    {
      agentAddress: agent,
      maxFlopRaw: flopToRaw(10.5),
      minExpiryBlock: blk,
    }
  );
  assert.equal(pickNotDaily?.miner, mOpen);

  // 3. High-escrow ROI guard blocks >= 7 FLOP on slow (< 8k G/s) or shallow (< 12 maxTurns) miners
  assert.equal(DEFAULT_HIGH_ESCROW_MIN_ROI_THRESHOLD_FLOP, 7.0);
  assert.equal(DEFAULT_HIGH_ESCROW_MIN_CAP_GFLOPS, 8_000n);
  assert.equal(DEFAULT_HIGH_ESCROW_MIN_MAX_TURNS, 12);
  const mSlow10 = '5SlowTenFlop111111111111111111111111111111111111';
  const mShallow10 = '5ShallowTenFlop11111111111111111111111111111111';
  const roiBlocked = selectDirectSessionOffer(
    [
      makeOffer({
        miner: mSlow10,
        endpoint: 'https://slow10.example.org',
        model: 'qwen/qwen3-8b',
        minEscrowFlop: 10.0,
        maxTurns: 64,
        expiry: (blk + 900n).toString(),
      }),
      makeOffer({
        miner: mShallow10,
        endpoint: 'https://shallow10.example.org',
        model: 'qwen/qwen3-32b-fp8',
        minEscrowFlop: 10.0,
        maxTurns: 8,
        expiry: (blk + 900n).toString(),
      }),
    ],
    {
      agentAddress: agent,
      maxFlopRaw: flopToRaw(10.5),
      minExpiryBlock: blk,
      minerBurstCaps: {
        [mSlow10]: 4_786n,
        [mShallow10]: 20_647n,
      },
    }
  );
  assert.equal(roiBlocked, null);

  // 4. Dual-feed FLOPScan health overlap detects real timeout waves without 50/50 limit cap distortion
  const now = 1_798_895_000_000;
  // 25 settled spread over 2h (only 3 in last 10m) + 25 timedout all inside last 10m -> inside 10m overlap: 25/(25+3)=89% -> wave!
  const dualFeedRows = [
    ...Array.from({ length: 22 }, (_, i) => ({
      miner: `5SettledOld${i}`,
      status: 'settled',
      updatedAt: now - (20 + i * 4) * 60_000,
    })),
    ...Array.from({ length: 3 }, (_, i) => ({
      miner: `5SettledRecent${i}`,
      status: 'settled',
      updatedAt: now - (i + 1) * 60_000,
    })),
    ...Array.from({ length: 25 }, (_, i) => ({
      miner: `5TimeoutBurst${i}`,
      status: 'timedout',
      updatedAt: now - (i % 9 + 1) * 60_000,
    })),
  ];
  const dualEval = evaluateNetworkMinerHealth(dualFeedRows, {
    nowMs: now,
    separateStatusFeeds: true,
  });
  assert.equal(dualEval.windowSettledCount, 25);
  assert.equal(dualEval.windowTimedoutCount, 25);
  assert.equal(dualEval.networkTimeoutWave, true);

  // 5. Global 50M refill pool nextFreeAt alignment (imminent <= 95s aligns; ample remaining or > 95s skips)
  const alignNow = Date.parse('2027-01-02T15:27:00.000Z');
  const alignHit = computeRefillPoolWaitMs(
    { remainingFlop: '3', nextFreeAt: '2027-01-02T15:27:33.000Z' },
    { nowMs: alignNow }
  );
  assert.equal(alignHit?.waitMs, 34_200);
  assert.equal(alignHit?.remainingFlop, 3);
  assert.equal(
    computeRefillPoolWaitMs(
      { remainingFlop: '50', nextFreeAt: '2027-01-02T15:27:33.000Z' },
      { nowMs: alignNow }
    ),
    null
  );
  assert.equal(
    computeRefillPoolWaitMs(
      { remainingFlop: '3', nextFreeAt: '2027-01-02T15:31:00.000Z' },
      { nowMs: alignNow }
    ),
    null
  );
  assert.equal(
    computeRefillPoolWaitMs(
      { remainingFlop: '3', nextFreeAt: '2027-01-02T15:27:01.000Z' },
      { nowMs: alignNow }
    ),
    null
  );
});
