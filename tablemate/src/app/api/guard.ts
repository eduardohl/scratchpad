// Every API route goes through here: first the access code, then (for paid calls) the budget.
import { NextResponse } from "next/server";
import Anthropic from "@anthropic-ai/sdk";
import { ACCESS_COOKIE, accessMode, passIsValid } from "@/lib/access";
import { hold, limits } from "@/lib/budget";
import type { Hold, PaidCall } from "@/lib/budget";
import { counters } from "@/lib/counters";
import type { Counters } from "@/lib/counters";
import { chargeUsd } from "@/lib/pricing";
import type { CallUsage } from "@/lib/pricing";

const refuse = (status: number, code: string, error: string) => NextResponse.json({ error, code }, { status });

export function readPass(req: Request): string | undefined {
  const cookies = req.headers.get("cookie")?.split(/;\s*/) ?? [];
  return cookies.find((c) => c.startsWith(`${ACCESS_COOKIE}=`))?.slice(ACCESS_COOKIE.length + 1);
}

/** Null if the caller may proceed. */
export function checkAccess(req: Request): NextResponse | null {
  const mode = accessMode();
  if (mode.kind === "open") return null;
  if (mode.kind === "locked") {
    console.error(mode.reason);
    return refuse(503, "locked", "Tablemate isn't set up on this server yet.");
  }
  return passIsValid(readPass(req), mode.code) ? null : refuse(401, "access", "Enter the access code to use Tablemate.");
}

/** The counter store, or the refusal to send when caps couldn't be enforced. */
export function requireCounters(): Counters | NextResponse {
  const store = counters();
  if (store) return store;
  console.error("Set DATABASE_URL: without it the spending cap can't be enforced here.");
  return refuse(503, "locked", "Tablemate isn't set up on this server yet.");
}

export type OpenHold = Extract<Hold, { ok: true }>;

/** The game a request belongs to, as sent by the client. */
function gameOf(req: Request): string {
  const id = req.headers.get("x-tablemate-game") ?? "";
  return /^\d{10,16}$/.test(id) ? id : "unknown";
}

/** Set money aside for a paid call, or explain which cap was reached. */
export async function openHold(req: Request, call: PaidCall): Promise<OpenHold | NextResponse> {
  const store = requireCounters();
  if (store instanceof NextResponse) return store;
  try {
    const h = await hold(store, call, call === "listen" ? gameOf(req) : null, limits());
    if (h.ok) return h;
    return h.limit === "game"
      ? refuse(402, "game-limit", "This game reached its spending limit.")
      : refuse(402, "day-limit", "Tablemate reached today's spending limit.");
  } catch (err) {
    console.error("Budget check failed", err); // no counting, no spending
    return refuse(503, "budget-unavailable", "Tablemate can't check its budget right now. Try again in a moment.");
  }
}

/** Record the real cost. The answer already exists, so a bookkeeping failure only gets logged. */
export async function settle(h: OpenHold, usage: CallUsage, model: string): Promise<void> {
  await h.settle(chargeUsd(usage, model)).catch((err) => console.error("Couldn't record spending", err));
}

/** Release the money for a call Claude rejected outright. Anything ambiguous keeps the estimate. */
export async function release(h: OpenHold, err: unknown): Promise<void> {
  const rejected = err instanceof Anthropic.APIError && typeof err.status === "number" && err.status >= 400;
  if (rejected) await h.settle(0).catch((e) => console.error("Couldn't release budget", e));
}
