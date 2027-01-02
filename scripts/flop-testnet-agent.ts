import type { FlopNetwork } from '@flop-labs/sdk';
import {
  claimDailyFaucet,
  getFlopNetworkConfig,
  probeTestnetHealth,
  refundExpiredChannel,
  runAutonomousTestnetCycle,
  spendTestnetCompute,
} from '../lib/flop-testnet';

function parseArgs(argv: string[]) {
  const flags = new Set(argv);
  const getValue = (prefix: string): string | undefined => {
    const eqMatch = argv.find((a) => a.startsWith(`${prefix}=`));
    if (eqMatch) return eqMatch.slice(prefix.length + 1);
    const idx = argv.indexOf(prefix);
    return idx >= 0 ? argv[idx + 1] : undefined;
  };

  const refundChannelId = getValue('--refund');
  const mode = flags.has('--doctor')
    ? 'doctor'
    : flags.has('--cycle')
      ? 'cycle'
      : refundChannelId
        ? 'refund'
        : flags.has('--faucet') || flags.has('--reconcile')
          ? 'faucet'
          : flags.has('--spend')
            ? 'spend'
            : 'run';

  const rawVia = getValue('--via');
  const via: 'auto' | 'offer' | 'force' | undefined =
    rawVia === 'auto' || rawVia === 'offer' || rawVia === 'force' ? rawVia : undefined;
  const rawMaxTokens = getValue('--max-tokens');
  const rawMaxTurns = getValue('--max-turns');

  const rawEscrow = getValue('--escrow');
  const autoEscrow = rawEscrow?.toLowerCase() === 'auto';
  const rawMaxEscrow = getValue('--max-escrow');
  const rawMaxSessions = getValue('--max-sessions');
  const rawConcurrency = getValue('--concurrency');
  const rawMaxFaucetAttempts = getValue('--max-faucet-attempts');

  return {
    mode,
    refundChannelId,
    allowDevnetProbe: flags.has('--probe-devnet'),
    viaTechnocoreBot: flags.has('--via-bot'),
    reconcileUnknown: flags.has('--reconcile'),
    networkOverride: getValue('--network') as FlopNetwork | undefined,
    modelId: getValue('--model'),
    minerAddress: getValue('--miner'),
    minerUrl: getValue('--endpoint'),
    indexerUrl: getValue('--indexer'),
    via,
    maxTokens: rawMaxTokens ? Number(rawMaxTokens) : undefined,
    maxTurns: rawMaxTurns ? Number(rawMaxTurns) : undefined,
    autoEscrow,
    maxAutoEscrowFlop: rawMaxEscrow ? Number(rawMaxEscrow) : undefined,
    maxSessions: rawMaxSessions ? Number(rawMaxSessions) : undefined,
    maxConcurrency: rawConcurrency ? Number(rawConcurrency) : undefined,
    maxFaucetBusyAttempts: rawMaxFaucetAttempts ? Number(rawMaxFaucetAttempts) : undefined,
    escrowFlop: rawEscrow && !autoEscrow ? Number(rawEscrow) : undefined,
  };
}

async function main() {
  const seedHex = process.env.AGENT_SEED;
  if (!seedHex) {
    console.error('Missing AGENT_SEED environment variable.');
    process.exit(1);
  }

  const args = parseArgs(process.argv.slice(2));
  const config = getFlopNetworkConfig(args.networkOverride);

  if (args.mode === 'doctor') {
    await probeTestnetHealth(seedHex, config, {
      allowDevnetProbe: args.allowDevnetProbe,
    });
    return;
  }

  if (args.mode === 'cycle') {
    const cycleRes = await runAutonomousTestnetCycle(seedHex, config, {
      maxAutoEscrowFlop: args.maxAutoEscrowFlop,
      maxSessions: args.maxSessions,
      maxConcurrency: args.maxConcurrency,
      maxFaucetBusyAttempts: args.maxFaucetBusyAttempts,
      maxTokens: args.maxTokens,
      maxTurns: args.maxTurns,
      skipFaucet: process.argv.includes('--skip-faucet'),
      skipSpend: process.argv.includes('--skip-spend'),
    });
    console.log(
      'Cycle result:',
      JSON.stringify(
        cycleRes,
        (_key, value) => (typeof value === 'bigint' ? value.toString() : value),
        2
      )
    );
    return;
  }

  if (args.mode === 'refund' && args.refundChannelId) {
    console.log(`Refunding expired channel ${args.refundChannelId} on ${config.network}...`);
    const refundRes = await refundExpiredChannel(seedHex, config, args.refundChannelId);
    console.log('Refund result:', JSON.stringify(refundRes, null, 2));
    if (!refundRes.refunded) {
      process.exit(1);
    }
    return;
  }

  if (args.mode === 'faucet' || args.mode === 'run') {
    console.log(`[1/2] Requesting daily faucet for ${config.network}...`);
    const faucetRes = await claimDailyFaucet(seedHex, config, {
      viaTechnocoreBot: args.viaTechnocoreBot,
      reconcileUnknown: args.reconcileUnknown,
    });
    console.log('Faucet result:', JSON.stringify(faucetRes, null, 2));
    if (args.mode === 'faucet') {
      if (!faucetRes.claimed && faucetRes.outcome !== 'cooldown') {
        process.exit(1);
      }
      return;
    }
    if (faucetRes.claimed) {
      console.log('Waiting 12s for freshly claimed faucet transfer to finalize on-chain...');
      await new Promise((resolve) => setTimeout(resolve, 12_000));
    }
  }

  if (args.mode === 'spend' || args.mode === 'run') {
    console.log(`[2/2] Executing organic inference spend on ${config.network}...`);
    const spendRes = await spendTestnetCompute(seedHex, config, {
      escrowFlop: args.escrowFlop,
      autoEscrow: args.autoEscrow || (args.mode === 'run' && args.escrowFlop === undefined),
      maxAutoEscrowFlop: args.maxAutoEscrowFlop,
      modelId: args.modelId,
      minerAddress: args.minerAddress,
      minerUrl: args.minerUrl,
      indexerUrl: args.indexerUrl,
      maxTokens: args.maxTokens,
      maxTurns: args.maxTurns,
      via: args.via,
    });
    console.log(
      'Spend result:',
      JSON.stringify(
        spendRes,
        (_key, value) => (typeof value === 'bigint' ? value.toString() : value),
        2
      )
    );
    if (!spendRes.spent) {
      process.exit(1);
    }
  }
}

main()
  .then(() => {
    // Explicit exit prevents lingering Polkadot.js WsProvider reconnect handles from
    // keeping the Node.js event loop alive after all work and logging have completed.
    process.exit(0);
  })
  .catch((err) => {
    console.error('Flop Testnet agent error:', err);
    process.exit(1);
  });
