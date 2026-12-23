import { NextResponse } from "next/server";
import { ACCESS_COOKIE, ACCESS_DAYS, accessMode, callerKey, codeMatches, issuePass, passIsValid } from "@/lib/access";
import { takeLoginAttempt } from "@/lib/budget";
import { readPass, requireCounters } from "../guard";

/** Does this device still need to enter the code? */
export async function GET(req: Request) {
  const mode = accessMode();
  const state = mode.kind === "code" ? (passIsValid(readPass(req), mode.code) ? "in" : "needs-code") : mode.kind === "open" ? "in" : "locked";
  return NextResponse.json({ state }, { headers: { "cache-control": "no-store" } });
}

export async function POST(req: Request) {
  const mode = accessMode();
  if (mode.kind === "open") return NextResponse.json({ state: "in" });
  if (mode.kind === "locked") return NextResponse.json({ error: "Tablemate isn't set up on this server yet." }, { status: 503 });

  const store = requireCounters();
  if (store instanceof NextResponse) return store;
  try {
    if (!(await takeLoginAttempt(store, callerKey(req, mode.code)))) {
      return NextResponse.json({ error: "Too many tries. Wait 15 minutes and try again." }, { status: 429 });
    }
  } catch (err) {
    console.error("Login throttle failed", err);
    return NextResponse.json({ error: "Tablemate can't check codes right now. Try again in a moment." }, { status: 503 });
  }

  const body = (await req.json().catch(() => null)) as { code?: unknown } | null;
  const attempt = typeof body?.code === "string" ? body.code.slice(0, 200) : "";
  if (!codeMatches(attempt, mode.code)) return NextResponse.json({ error: "That's not the code." }, { status: 401 });

  const res = NextResponse.json({ state: "in" });
  res.cookies.set(ACCESS_COOKIE, issuePass(mode.code), {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: ACCESS_DAYS * 24 * 3600,
  });
  return res;
}
