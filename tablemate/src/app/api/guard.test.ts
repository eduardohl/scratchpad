import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));

const API = path.resolve(import.meta.dirname);
const routes = readdirSync(API, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).filter((r) => r !== "access");
const call = async (route: string) => {
  const { POST } = await import(`./${route}/route.ts`);
  return (await POST(new Request("http://x/api", { method: "POST", body: "{}" }))) as Response;
};
afterEach(() => vi.unstubAllEnvs());

describe("every API route", () => {
  it("is covered by this test", () => expect(routes.length).toBeGreaterThanOrEqual(5));

  it.each(routes)("%s turns strangers away before doing anything", async (route) => {
    vi.stubEnv("TABLEMATE_ACCESS_CODE", "meeple-roxo-42");
    expect((await call(route)).status).toBe(401);
  });

  it.each(routes)("%s is locked in production when no code is set", async (route) => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("TABLEMATE_ACCESS_CODE", "");
    expect((await call(route)).status).toBe(503);
  });

  it.each(routes)("%s exports nothing unguarded", (route) => {
    const src = readFileSync(path.join(API, route, "route.ts"), "utf8");
    expect(src.match(/export async function \w+/g)?.length).toBe(src.match(/checkAccess\(req\)/g)?.length);
  });
});
