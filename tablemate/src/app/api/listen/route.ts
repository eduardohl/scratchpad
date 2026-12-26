import { NextResponse } from "next/server";
import { listen } from "@/lib/ai";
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
    const heard = await listen(body.data);
    await settle(budget, heard, ...(heard.review ? [heard.review] : []));
    return NextResponse.json(heard.result);
  } catch (err) {
    await release(budget, err);
    return errorResponse(err);
  }
}
