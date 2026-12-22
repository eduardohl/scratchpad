import Anthropic from "@anthropic-ai/sdk";

/**
 * Claude Code cloud sessions reserve ANTHROPIC_API_KEY for themselves (and point
 * ANTHROPIC_BASE_URL at their own proxy), so Tablemate also accepts a key under its own
 * name (TABLEMATE_ANTHROPIC_API_KEY or CUSTOM_ANTHROPIC_API_KEY). When one is set, talk to the public API directly; otherwise use the SDK defaults.
 */
/** Alternate names checked, in order, before the SDK defaults. */
const OWN_KEY_NAMES = ["TABLEMATE_ANTHROPIC_API_KEY", "CUSTOM_ANTHROPIC_API_KEY"] as const;

const ownKey = () => OWN_KEY_NAMES.map((n) => process.env[n]).find(Boolean);

export function createAnthropic(): Anthropic {
  const own = ownKey();
  return own ? new Anthropic({ apiKey: own, baseURL: "https://api.anthropic.com" }) : new Anthropic();
}

export function hasAnthropicCredentials(): boolean {
  return Boolean(ownKey() || process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN);
}
