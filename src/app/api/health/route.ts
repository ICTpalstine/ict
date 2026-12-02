import { NextResponse } from "next/server";
import { query } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const headers = { "Cache-Control": "no-store" };

  try {
    await query("SELECT 1");
    return NextResponse.json({ status: "ok" }, { headers });
  } catch {
    console.error("[health] PostgreSQL check failed");
    return NextResponse.json({ status: "unavailable" }, { status: 503, headers });
  }
}
