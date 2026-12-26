// Eval runner. Usage (from tablemate/):
//   npm run eval                      free dry run: validates scripts, counts listener checks, estimates cost
//   npm run eval -- --yes             live run (spends money; needs GEMINI_API_KEY or ANTHROPIC_API_KEY)
// Options:
//   --only catan,azul                 run scripts whose id contains any of these
//   --repeat 3                        run each script N times (model output varies)
//   --brisk                           rapid-fire talk with almost no pauses, like a loud table
//   --no-speakers                     hide speaker names, as with browser speech recognition
//   --no-grade                        skip the model grader (time-matching only)
//   --max-usd 0.5                     stop once listening and reviewing cost this much (default 1)
//   --refresh-briefs                  regenerate cached game playbooks

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { hasAnthropicCredentials } from "../src/lib/anthropic-client";
import { googleKey } from "../src/lib/providers/google";
import { LISTENER_MODEL, listen, listenPrompt, prepareGame } from "../src/lib/ai";
import type { GameBrief, GameConfig, ListenResult } from "../src/lib/types";
import { modelGrader, GRADER_MODEL } from "./grade";
import { BRISK_PAUSE, loadScripts } from "./script";
import type { Script } from "./script";
import { chargeUsd, costUsd } from "../src/lib/pricing";
import type { CallUsage } from "../src/lib/pricing";
import { scoreScript, summarize, trustingGrader } from "./score";
import type { ScriptScore, Summary } from "./score";
import { DEFAULT_SIM, simulate } from "./simulate";
import type { Listener } from "./simulate";

const ROOT = path.dirname(new URL(import.meta.url).pathname);
const args = process.argv.slice(2);
const flag = (name: string) => args.includes(`--${name}`);
const option = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};

const live = flag("yes");
const maxUsd = Number(option("max-usd") ?? 1);
if (!(maxUsd > 0)) throw new Error("--max-usd must be a positive number.");
const repeat = Math.max(1, Number(option("repeat") ?? 1));
const only = option("only")?.split(",").filter(Boolean);
const speakers = !flag("no-speakers");
const grade = live && !flag("no-grade");

/** Scripts run side by side; each is its own conversation, so results don't affect each other. */
const CONCURRENCY = 6;

const TARGETS = { precision: 0.9, recall: 0.7, wrongRulingsWithRulebook: 0 };

// ---- playbooks ---------------------------------------------------------------

const BRIEF_DIR = path.join(ROOT, ".cache", "briefs");

function configFor(script: Script): GameConfig {
  return {
    gameName: script.game,
    players: script.players,
    experience: script.experience,
    language: script.language,
    rulebook: script.rulebook ? { kind: "text", text: script.rulebook, name: `${script.game} rules (excerpt)` } : { kind: "none" },
  };
}

function briefPath(config: GameConfig): string {
  const key = createHash("sha256").update(JSON.stringify(config)).digest("hex").slice(0, 12);
  return path.join(BRIEF_DIR, `${config.gameName.toLowerCase().replace(/\W+/g, "-")}-${key}.json`);
}

function cachedBrief(config: GameConfig): GameBrief | null {
  const p = briefPath(config);
  return existsSync(p) && !flag("refresh-briefs") ? (JSON.parse(readFileSync(p, "utf8")) as GameBrief) : null;
}

async function briefFor(config: GameConfig): Promise<GameBrief> {
  const cached = cachedBrief(config);
  if (cached) return cached;
  const { result: brief } = await prepareGame(config);
  mkdirSync(BRIEF_DIR, { recursive: true });
  writeFileSync(briefPath(config), JSON.stringify(brief, null, 2));
  return brief;
}

/** Stand-in playbook for dry runs when nothing is cached yet. */
function placeholderBrief(script: Script): GameBrief {
  return {
    title: script.game,
    oneLiner: "",
    rulesConfidence: "high",
    caveat: "",
    setupSteps: [],
    teach: [],
    turnStructure: [],
    roundEnd: [],
    endTrigger: "",
    scoring: [],
    commonMistakes: [],
  };
}

// ---- listeners -----------------------------------------------------------------

const SILENT: ListenResult = {
  state: { phase: null, round: null, activePlayer: null, completedSetupStepIds: [], logEntries: [] },
  intervention: { speak: false, kind: "tip", urgency: "low", confidence: 0, message: "", topicKey: "" },
};

/** Rough token count; good enough for a budget estimate. */
const approxTokens = (text: string) => Math.ceil(text.length / 3.5);
const PLACEHOLDER_PLAYBOOK_TOKENS = 2500;
const EST_OUTPUT_TOKENS = 700; // structured JSON plus low-effort thinking

/** Never speaks; estimates the tokens a real call would use. */
function dryListener(placeholder: boolean): Listener {
  let first = true;
  return async (req) => {
    const prompt = listenPrompt(req);
    const rulebook = prompt.rulebook.kind === "text" ? prompt.rulebook.text : "";
    const prefix =
      approxTokens(prompt.system) + approxTokens(rulebook) + approxTokens(prompt.stable) + (placeholder ? PLACEHOLDER_PLAYBOOK_TOKENS : 0);
    const volatile = approxTokens(prompt.volatile);
    const usage = first
      ? { input: volatile, cacheWrite: prefix, cacheRead: 0, output: EST_OUTPUT_TOKENS }
      : { input: volatile, cacheWrite: 0, cacheRead: prefix, output: EST_OUTPUT_TOKENS };
    first = false;
    return { result: SILENT, usage };
  };
}

// ---- report ----------------------------------------------------------------------

const pct = (x: number | null) => (x === null ? "n/a" : `${Math.round(x * 100)}%`);
const usd = (x: number | null) => (x === null ? "?" : `$${x.toFixed(2)}`);

function printSummary(sum: Summary) {
  const pass = (ok: boolean) => (ok ? "✓" : "✗");
  console.log(`\nScripts run: ${sum.scripts}   surfaced: ${sum.surfaced}   wanted: ${sum.wanted}   unwanted: ${sum.unwanted}`);
  console.log(`Interruption precision: ${pct(sum.precision)}  (target ≥ ${pct(TARGETS.precision)}) ${sum.precision === null ? "" : pass(sum.precision >= TARGETS.precision)}`);
  console.log(`Recall:                 ${pct(sum.recall)}  (target ≥ ${pct(TARGETS.recall)}) ${sum.recall === null ? "" : pass(sum.recall >= TARGETS.recall)}`);
  for (const [cat, r] of Object.entries(sum.recallByCategory)) console.log(`  ${cat.padEnd(15)} ${r.caught}/${r.total}`);
  console.log(`Near misses (noticed, but only as a quiet tip): ${sum.nearMisses}`);
  console.log(`Gate ceiling (moments the listener got to see in time): ${sum.reachable}/${sum.required}`);
  console.log(`Wrong rulings: ${sum.wrongRulings} (with rulebook: ${sum.wrongRulingsWithRulebook}, target 0) ${pass(sum.wrongRulingsWithRulebook === 0)}`);
  console.log(`Listener checks per hour of talk: ${Math.round(sum.checksPerHour)}`);
}

function printScript(s: ScriptScore) {
  const misses = s.required.filter((r) => !r.caught);
  const bad = s.surfaced.filter((o) => o.verdict === "unwanted" || o.verdict === "off-topic" || o.grade.ruleError);
  const mark = misses.length === 0 && bad.length === 0 ? "✓" : "✗";
  console.log(`${mark} ${s.scriptId.padEnd(30)} checks ${String(s.checks).padStart(2)}  surfaced ${s.surfaced.length}`);
  for (const m of misses) console.log(`    missed${m.nearMiss ? " (tip only)" : ""}: ${m.fact}`);
  for (const o of bad) {
    console.log(`    ${o.verdict}${o.grade.ruleError ? " + WRONG RULING" : ""} @${o.at}s: "${o.message}"  — ${o.grade.explanation}`);
  }
}

// ---- main ------------------------------------------------------------------------

async function main() {
  const scripts = loadScripts(path.join(ROOT, "scripts"), only).map((s) =>
    flag("brisk") ? { ...s, defaultPause: BRISK_PAUSE } : s,
  );
  if (scripts.length === 0) throw new Error("No scripts matched.");
  console.log(`${live ? "LIVE" : "DRY"} run: ${scripts.length} scripts × ${repeat}, speakers ${speakers ? "on" : "off"}, listener ${LISTENER_MODEL}`);

  // A dry pass always runs first: it's free, validates the scripts, and prices the live run.
  const dryScores: ScriptScore[] = [];
  let missingBriefs = 0;
  for (const script of scripts) {
    const cached = cachedBrief(configFor(script));
    if (!cached) missingBriefs++;
    const sim = await simulate(script, cached ?? placeholderBrief(script), dryListener(!cached), { ...DEFAULT_SIM, speakers });
    dryScores.push(await scoreScript(script, sim, trustingGrader));
  }
  const dry = summarize(dryScores, scripts);
  const listenCost = (costUsd(dry.usage, LISTENER_MODEL) ?? 0) * repeat;
  const required = dryScores.reduce((a, s) => a + s.required.length, 0);
  const pricey = LISTENER_MODEL.startsWith("claude-opus");
  const gradeCost = !flag("no-grade") ? required * repeat * 1.3 * (pricey ? 0.03 : 0.01) : 0; // ~1 graded message per expectation, plus some extras
  const briefCost = missingBriefs * (pricey ? 0.15 : 0.04);
  const total = listenCost + gradeCost + briefCost;

  console.log(`\nListener checks: ${dryScores.reduce((a, s) => a + s.checks, 0)} per pass (${Math.round(dry.checksPerHour)}/hour of talk)`);
  console.log(`Gate ceiling: ${dry.reachable}/${dry.required} planted moments reach the listener in time`);
  for (const s of dryScores) {
    for (const r of s.required.filter((x) => !x.reachable)) console.log(`  unreachable: ${r.id}  (${r.fact.slice(0, 70)}…)`);
  }
  console.log(`Estimated live cost: ${usd(total)}  (listener ${usd(listenCost)}, grader ${usd(gradeCost)}, ${missingBriefs} playbooks to prepare ${usd(briefCost)})`);
  console.log("Estimates use rough token counts; the live report shows actual usage.");

  if (!live) {
    console.log("\nDry run only. Re-run with --yes to call the model.");
    return;
  }
  if (LISTENER_MODEL.startsWith("gemini") ? !googleKey() : !hasAnthropicCredentials()) {
    throw new Error("Set GEMINI_API_KEY, or ANTHROPIC_API_KEY (TABLEMATE_ANTHROPIC_API_KEY in Claude Code cloud sessions), to run live.");
  }

  let spent = 0;
  const pay = (usage: CallUsage, model: string) => (spent += chargeUsd(usage, model));
  const listener: Listener = async (req) => {
    if (spent >= maxUsd) throw new Error(`Reached the --max-usd limit of $${maxUsd}.`);
    const heard = await listen(req);
    pay(heard.usage, heard.model);
    if (heard.review) pay(heard.review.usage, heard.review.model);
    return heard;
  };
  const grader = grade ? modelGrader() : trustingGrader;
  const scores: ScriptScore[] = [];
  const runScripts: Script[] = [];
  console.log("");
  const queue = scripts.flatMap((script) => Array.from({ length: repeat }, () => script));
  const events: Record<string, unknown>[] = [];
  const briefs = new Map<string, Promise<GameBrief>>(); // repeats share one playbook
  let failure: unknown = null;
  const worker = async () => {
    for (let script = queue.shift(); script && !failure; script = queue.shift()) {
      try {
        if (!briefs.has(script.id)) briefs.set(script.id, briefFor(configFor(script)));
        const sim = await simulate(script, await briefs.get(script.id)!, listener, { ...DEFAULT_SIM, speakers });
        const score = await scoreScript(script, sim, grader);
        printScript(score);
        scores.push(score);
        runScripts.push(script);
        events.push({ script: script.id, events: sim.events });
      } catch (err) {
        failure ??= err; // stop starting new scripts, but keep and report what's done
      }
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));

  if (failure) {
    console.log(`\nINCOMPLETE: stopped after ${scores.length} conversations: ${failure instanceof Error ? failure.message : failure}`);
    process.exitCode = 1;
  }
  const sum = summarize(scores, runScripts);
  printSummary(sum);
  console.log(`Actual cost: $${spent.toFixed(3)} listening and reviewing, of which $${(costUsd(sum.usage, LISTENER_MODEL) ?? 0).toFixed(3)} listening (grader not included: ${grade ? GRADER_MODEL : "off"})`);

  const outDir = path.join(ROOT, "results");
  mkdirSync(outDir, { recursive: true });
  const file = path.join(outDir, `${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
  writeFileSync(
    file,
    JSON.stringify({ complete: !failure, options: { repeat, speakers, brisk: flag("brisk"), grade, listener: LISTENER_MODEL }, summary: sum, scores, events }, null, 2),
  );
  console.log(`\nFull results: ${path.relative(process.cwd(), file)}`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
