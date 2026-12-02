import { NextRequest, NextResponse } from "next/server";
import { safeSecretEquals } from "@/lib/crypto";
import { runAutonomousKeepaliveCycle } from "@/lib/technocore";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => ({}));
    const clientKey =
      typeof body?.adminKey === "string"
        ? body.adminKey
        : request.headers.get("x-admin-key");
    const configuredKey = process.env.ADMIN_API_KEY;

    // Security: fail closed in production if ADMIN_API_KEY is missing, and compare constant-time
    if (!configuredKey && process.env.NODE_ENV === "production") {
      return NextResponse.json(
        { error: "Server Configuration Error: ADMIN_API_KEY must be configured in production" },
        { status: 503 }
      );
    }
    if (configuredKey && !safeSecretEquals(clientKey, configuredKey)) {
      return NextResponse.json(
        { error: "Unauthorized: Invalid or missing admin key" },
        { status: 401 }
      );
    }

    const seedHex = process.env.AGENT_SEED;
    const room = process.env.ROOM_NAME || "d-lesnak1";
    const serverUrl = process.env.TECHNOCORE_URL || "https://technocore.chat";

    if (!seedHex) {
      return NextResponse.json(
        { error: "Server Configuration Error: AGENT_SEED is not configured in environment" },
        { status: 500 }
      );
    }

    const result = await runAutonomousKeepaliveCycle(seedHex, room, serverUrl);

    return NextResponse.json({
      success: result.success,
      technocoreStatus: result.technocoreStatus,
      responseText: result.responseText,
      timestamp: result.timestamp,
      nonce: result.nonce,
      identitySync: result.identitySync,
      preHealth: result.preCycleHealth,
      postHealth: result.postCycleHealth,
    });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "Manual trigger execution failed";
    return NextResponse.json(
      { error: message },
      { status: 500 }
    );
  }
}
