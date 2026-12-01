import { NextResponse } from "next/server";
import { getRoomHealth } from "@/lib/technocore";
import { seedToSs58 } from "@/lib/crypto";
import {
  FLOP_TESTNET_EXPLORER_URL,
  fetchOnchainAccountVouchers,
} from "@/lib/flop-serverless";

export const dynamic = "force-dynamic";

export async function GET() {
  const room = process.env.ROOM_NAME || "d-lesnak1";
  const seedHex = process.env.AGENT_SEED;
  const serverUrl = process.env.TECHNOCORE_URL || "https://technocore.chat";
  const explorerUrl = (process.env.FLOP_EXPLORER_URL || FLOP_TESTNET_EXPLORER_URL).trim();

  let agentDid: string | null = null;
  let ss58Address: string | null = null;
  if (seedHex) {
    try {
      const derived = seedToSs58(seedHex, 42);
      agentDid = derived.did;
      ss58Address = derived.ss58Address;
    } catch {
      // Ignored
    }
  }

  try {
    const [health, vouchers] = await Promise.all([
      getRoomHealth(room, serverUrl, agentDid || undefined),
      ss58Address
        ? fetchOnchainAccountVouchers(explorerUrl, ss58Address)
        : Promise.resolve(null),
    ]);

    return NextResponse.json({
      status: "ok",
      serverUrl,
      configuredAgent: {
        configured: Boolean(seedHex),
        did: agentDid,
        ss58Address,
        room,
        handle: "Lesnak1",
      },
      health,
      flopTestnet: ss58Address
        ? {
            explorerUrl,
            ss58Address,
            vouchers,
          }
        : null,
      timestamp: new Date().toISOString(),
    });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "Failed to query room status";
    return NextResponse.json(
      {
        status: "error",
        error: message,
      },
      { status: 500 }
    );
  }
}
