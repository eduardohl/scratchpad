import { ask } from "@/lib/ai";
import { AskRequestSchema } from "@/lib/requests";
import { checkAccess, openHold, release, settle } from "../guard";
import { errorResponse, readJson } from "../http";

export const maxDuration = 60;

export async function POST(req: Request) {
  const refused = checkAccess(req);
  if (refused) return refused;
  const body = await readJson(req, AskRequestSchema);
  if ("error" in body) return body.error;
  const budget = await openHold(req, "ask");
  if (budget instanceof Response) return budget;
  try {
    return new Response(await ask(body.data, (usage, model) => settle(budget, { usage, model })), {
      headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
    });
  } catch (err) {
    await release(budget, err);
    return errorResponse(err);
  }
}
