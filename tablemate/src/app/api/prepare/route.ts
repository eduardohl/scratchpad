import { NextResponse } from "next/server";
import { DeclinedError, prepareGame } from "@/lib/claude";
import { GameConfigSchema } from "@/lib/requests";
import { checkAccess, openHold, release, settle } from "../guard";
import { errorResponse, readJson } from "../http";

export const maxDuration = 120;

export async function POST(req: Request) {
  const refused = checkAccess(req);
  if (refused) return refused;
  const body = await readJson(req, GameConfigSchema);
  if ("error" in body) return body.error;
  const budget = await openHold(req, "prepare");
  if (budget instanceof Response) return budget;
  try {
    const { result, usage, model } = await prepareGame(body.data);
    await settle(budget, usage, model);
    return NextResponse.json({ brief: result });
  } catch (err) {
    if (err instanceof DeclinedError) await settle(budget, err.metered.usage, err.metered.model);
    else await release(budget, err);
    return errorResponse(err);
  }
}
