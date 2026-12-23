import { afterAll, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { Pool } from "pg";
import { budgetDay, ESTIMATE_USD, hold, limits, takeLoginAttempt } from "./budget";
import { MemoryCounters, PostgresCounters } from "./counters";
import type { Counters } from "./counters";

const NOW = Date.parse("2026-12-23T23:00:00Z");
const url = process.env.TEST_DATABASE_URL;
const pools: Pool[] = [];
const pool = () => pools[pools.push(new Pool({ connectionString: url, max: 10 })) - 1];
afterAll(() => Promise.all(pools.map((p) => p.end())));

const stores: [string, () => Counters][] = [["memory", () => new MemoryCounters()]];
if (url) stores.push(["postgres", () => new PostgresCounters(pool())]);

describe.each(stores)("spending caps (%s)", (_name, make) => {
  const store = make();
  let n = 0;
  // Fresh game and day per test, so a shared database doesn't leak between them.
  const fresh = () => ({ game: `${Date.now()}${n}`, now: NOW + (Math.floor(Math.random() * 1e6) + n++) * 24 * 3600_000 });
  const caps = (gameUsd: number, dayUsd: number) => ({ gameUsd, dayUsd, streamsPerDay: 1 });

  it("replaces the estimate with the real cost, once", async () => {
    const { game, now } = fresh();
    const h = await hold(store, "listen", game, caps(1, 1), now);
    if (!h.ok) throw new Error("refused");
    await h.settle(0.005);
    await h.settle(0.9);
    const next = await hold(store, "listen", game, caps(1, 1), now);
    expect(next.ok && next.gameUsd).toBeCloseTo(0.005 + ESTIMATE_USD.listen);
  });

  it("never lets simultaneous requests past the cap", async () => {
    const { game, now } = fresh();
    const tries = await Promise.all(Array.from({ length: 40 }, () => hold(store, "listen", game, caps(0.3, 5), now)));
    expect(tries.filter((t) => t.ok)).toHaveLength(10);
    expect(tries.filter((t) => !t.ok && t.limit === "game")).toHaveLength(30);
  });

  it("still answers direct questions after a game's limit, until the day's", async () => {
    const { game, now } = fresh();
    const c = caps(0.03, 0.12);
    expect((await hold(store, "listen", game, c, now)).ok).toBe(true);
    expect(await hold(store, "listen", game, c, now)).toEqual({ ok: false, limit: "game" });
    expect((await hold(store, "ask", null, c, now)).ok).toBe(true);
    expect((await hold(store, "ask", null, c, now)).ok).toBe(true);
    expect(await hold(store, "ask", null, c, now)).toEqual({ ok: false, limit: "day" });
  });

  it("gives a game its money back when only the day's limit refused", async () => {
    const { game, now } = fresh();
    expect(await hold(store, "listen", game, caps(0.03, 0.01), now)).toEqual({ ok: false, limit: "day" });
    expect((await hold(store, "listen", game, caps(0.03, 1), now)).ok).toBe(true);
  });

  it("throttles code guessing per caller", async () => {
    const { game, now } = fresh();
    const tries = await Promise.all(Array.from({ length: 12 }, () => takeLoginAttempt(store, game, now)));
    expect(tries.filter(Boolean)).toHaveLength(10);
    expect(await takeLoginAttempt(store, `${game}-other`, now)).toBe(true);
  });
});

describe.runIf(url)("postgres across servers", () => {
  it("shares one cap between separate instances starting at the same moment", async () => {
    const instances = Array.from({ length: 4 }, () => new PostgresCounters(pool()));
    const key = `test:${Date.now()}`;
    const results = await Promise.all(Array.from({ length: 40 }, (_, i) => instances[i % 4].add(key, 1, 15)));
    expect(results.filter((r) => r !== null)).toHaveLength(15);
  });
});

describe("settings", () => {
  it("keeps one evening in one budget day", () => {
    expect(budgetDay(Date.parse("2026-12-23T22:00:00Z"))).toBe(budgetDay(Date.parse("2026-12-24T05:00:00Z"))); // 19h–2h in São Paulo
    expect(budgetDay(Date.parse("2026-12-24T10:00:00Z"))).toBe("2026-12-24");
  });
  it("refuses a mistyped limit instead of ignoring it", () => {
    expect(limits({}).dayUsd).toBe(12);
    expect(limits({ TABLEMATE_DAY_LIMIT_USD: "0" }).dayUsd).toBe(0);
    expect(() => limits({ TABLEMATE_DAY_LIMIT_USD: "dez" })).toThrow();
  });
});
