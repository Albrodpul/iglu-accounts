import { NextResponse } from "next/server";
import { getServiceDb } from "@/lib/db/service";
import { notifyCronFailure } from "@/lib/cron-alerts";
import { examModels } from "@/lib/ai/exam";

export const maxDuration = 60;

/** Daily: keeps the Gemini models of "Preguntar" up to date, free ones only. */
export async function GET(request: Request) {
  if (request.headers.get("authorization") !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const key = process.env.GEMINI_API_KEY?.trim();
  if (!key) return NextResponse.json({ skipped: "GEMINI_API_KEY is not configured" });

  const db = getServiceDb();
  try {
    const report = await examModels(db, key);
    if (report.warning) await notifyCronFailure(db, "ai-models", report.warning);
    return NextResponse.json(report);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await notifyCronFailure(db, "ai-models", message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
