import { NextRequest, NextResponse } from 'next/server';
import { safeSecretEquals } from '@/lib/crypto';
import { runServerlessFaucetClaim } from '@/lib/flop-serverless';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function GET(request: NextRequest) {
  const authHeader = request.headers.get('authorization');
  const cronSecret = process.env.CRON_SECRET;

  if (cronSecret && !safeSecretEquals(authHeader, `Bearer ${cronSecret}`)) {
    return NextResponse.json(
      { error: 'Unauthorized: Invalid or missing CRON_SECRET' },
      { status: 401 }
    );
  }

  const seedHex = process.env.AGENT_SEED;
  if (!seedHex) {
    return NextResponse.json(
      { error: 'Server Configuration Error: AGENT_SEED is not configured in environment' },
      { status: 500 }
    );
  }

  try {
    const result = await runServerlessFaucetClaim(seedHex);
    const httpStatus =
      result.outcome === 'accepted' ||
      result.outcome === 'cooldown_onchain' ||
      result.outcome === 'refused'
        ? 200
        : 503;

    return NextResponse.json(
      {
        status: result.claimed ? 'claimed' : result.outcome,
        ...result,
      },
      { status: httpStatus }
    );
  } catch (error: unknown) {
    const message =
      error instanceof Error ? error.message : 'Unknown error during faucet cron';
    return NextResponse.json(
      {
        status: 'error',
        error: message,
        timestamp: new Date().toISOString(),
      },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  return GET(request);
}
