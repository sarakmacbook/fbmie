import { NextRequest, NextResponse } from "next/server";
import { getThreatWire } from "@/lib/news-feeds";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

/**
 * GET /api/news-alerts
 * Query params:
 *   - topic: "crypto-hacking" (default) | "all"
 *   - limit: 1-100 (default 50)
 * Free, zero-key public RSS/Atom aggregation of crypto & hacking news.
 */
export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const topic = (searchParams.get("topic") || "crypto-hacking").toLowerCase();
  const limit = Number(searchParams.get("limit") || "50") || 50;

  try {
    const wire = await getThreatWire({
      cryptoHackingOnly: topic !== "all",
      limit,
    });
    return NextResponse.json({
      ...wire,
      topic,
      feedCount: wire.audit.length,
      liveFeeds: wire.audit.filter((a) => a.status === "live").length,
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to build Threat Wire" },
      { status: 500 }
    );
  }
}
