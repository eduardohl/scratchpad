import { NextResponse } from "next/server";
import { limits, takeStream } from "@/lib/budget";
import { checkAccess, requireCounters } from "../guard";

/**
 * Mints a short-lived, single-use Soniox key so the browser can stream audio straight to
 * the transcriber. The real key stays here, and audio never passes through this server.
 */
export async function POST(req: Request) {
  const refused = checkAccess(req);
  if (refused) return refused;
  const key = process.env.SONIOX_API_KEY;
  if (!key) return NextResponse.json({ error: "Cloud transcription isn't configured." }, { status: 501 });
  const store = requireCounters();
  if (store instanceof NextResponse) return store;
  try {
    if (!(await takeStream(store, limits()))) {
      return NextResponse.json({ error: "Transcription reached today's limit.", code: "stream-limit" }, { status: 402 });
    }
    const res = await fetch("https://api.soniox.com/v1/auth/temporary-api-key", {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify({
        usage_type: "transcribe_websocket",
        expires_in_seconds: 60, // only limits opening the stream, not its length
        single_use: true,
        max_session_duration_seconds: 5 * 3600,
      }),
      cache: "no-store",
    });
    if (!res.ok) {
      console.error("Soniox temporary key failed", res.status, await res.text());
      return NextResponse.json({ error: "Cloud transcription is unavailable." }, { status: 502 });
    }
    const { api_key } = (await res.json()) as { api_key: string };
    return NextResponse.json({ apiKey: api_key }, { headers: { "cache-control": "no-store" } });
  } catch (err) {
    console.error("Soniox temporary key failed", err);
    return NextResponse.json({ error: "Cloud transcription is unavailable." }, { status: 502 });
  }
}
