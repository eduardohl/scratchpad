import { NextResponse } from "next/server";
import { listen } from "@/lib/claude";
import { ListenRequestSchema } from "@/lib/requests";
import { checkAccess, openHold, release, settle } from "../guard";
import { errorResponse, readJson } from "../http";

export const maxDuration = 60;

export async function POST(req: Request) {
  const refused = checkAccess(req);
  if (refused) return refused;
  const body = await readJson(req, ListenRequestSchema);
  if ("error" in body) return body.error;
  const budget = await openHold(req, "listen");
  if (budget instanceof Response) return budget;
  try {
    const { result, usage, model } = await listen(body.data);
    await settle(budget, usage, model);
    return NextResponse.json(result);
  } catch (err) {
    await release(budget, err);
    return errorResponse(err);
  }
}
