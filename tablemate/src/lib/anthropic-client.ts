import Anthropic from "@anthropic-ai/sdk";

/**
 * Claude Code cloud sessions reserve ANTHROPIC_API_KEY for themselves (and point
 * ANTHROPIC_BASE_URL at their own proxy), so Tablemate also accepts a key under its own
 * name. When that is set, talk to the public API directly; otherwise use the SDK defaults.
 */
export function createAnthropic(): Anthropic {
  const own = process.env.TABLEMATE_ANTHROPIC_API_KEY;
  return own ? new Anthropic({ apiKey: own, baseURL: "https://api.anthropic.com" }) : new Anthropic();
}

export function hasAnthropicCredentials(): boolean {
  return Boolean(process.env.TABLEMATE_ANTHROPIC_API_KEY || process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN);
}
