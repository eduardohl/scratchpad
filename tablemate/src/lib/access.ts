// The shared access code. Entering it once gives a device a signed cookie; changing the
// code signs everyone out.
import "server-only";

import { createHash, createHmac, timingSafeEqual } from "node:crypto";

export const ACCESS_COOKIE = "tablemate_access";
export const ACCESS_DAYS = 60;
const MIN_CODE_LENGTH = 8;

export type AccessMode =
  | { kind: "open" } // no code needed: local development, or explicitly allowed
  | { kind: "code"; code: string }
  | { kind: "locked"; reason: string }; // deployed without a usable code: refuse everything

/** Fails closed: a production server without a proper code serves nobody. */
export function accessMode(env: Record<string, string | undefined> = process.env): AccessMode {
  const code = env.TABLEMATE_ACCESS_CODE?.trim();
  if (code) {
    return code.length >= MIN_CODE_LENGTH
      ? { kind: "code", code }
      : { kind: "locked", reason: `TABLEMATE_ACCESS_CODE must be at least ${MIN_CODE_LENGTH} characters.` };
  }
  if (env.NODE_ENV !== "production" || env.TABLEMATE_ALLOW_OPEN === "1") return { kind: "open" };
  return { kind: "locked", reason: "Set TABLEMATE_ACCESS_CODE before putting Tablemate online." };
}

const sha = (s: string) => createHash("sha256").update(s).digest();
const sameText = (a: string, b: string) => timingSafeEqual(sha(a), sha(b));
const sign = (expires: string, code: string) => createHmac("sha256", sha(`tablemate:${code}`)).update(expires).digest("base64url");

/** Forgiving about capitals and stray spaces: people type this on phones. */
export function codeMatches(attempt: string, code: string): boolean {
  const tidy = (s: string) => s.trim().toLowerCase();
  return sameText(tidy(attempt), tidy(code));
}

export function issuePass(code: string, now = Date.now()): string {
  const expires = String(now + ACCESS_DAYS * 24 * 3600_000);
  return `${expires}.${sign(expires, code)}`;
}

export function passIsValid(pass: string | undefined, code: string, now = Date.now()): boolean {
  const [expires, signature, extra] = (pass ?? "").split(".");
  if (!expires || !signature || extra !== undefined || !/^\d+$/.test(expires)) return false;
  return sameText(signature, sign(expires, code)) && Number(expires) > now;
}

/** Identifies a caller for login throttling without storing their address. */
export function callerKey(req: Request, code: string): string {
  const ip = req.headers.get("x-real-ip") ?? req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "unknown";
  return createHmac("sha256", sha(`ip:${code}`)).update(ip).digest("base64url").slice(0, 16);
}
