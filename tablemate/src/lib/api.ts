// Browser-side calls to our API, with the failures the app reacts to made explicit.

export type ApiFailure = "access" | "game-limit" | "day-limit" | "other";

export class ApiError extends Error {
  constructor(
    message: string,
    readonly failure: ApiFailure,
    readonly status: number,
  ) {
    super(message);
  }
}

/** Fired when the server no longer accepts this device's access code. */
export const ACCESS_LOST = "tablemate:access-lost";

export async function post(path: string, body: unknown, game?: number): Promise<Response> {
  const form = body instanceof FormData;
  const res = await fetch(path, {
    method: "POST",
    headers: {
      ...(form ? {} : { "content-type": "application/json" }),
      ...(game ? { "x-tablemate-game": String(game) } : {}),
    },
    body: form ? body : JSON.stringify(body),
  });
  if (res.ok) return res;

  const info = (await res.json().catch(() => ({}))) as { error?: string; code?: string };
  const failure: ApiFailure =
    info.code === "access" || info.code === "game-limit" || info.code === "day-limit" ? info.code : "other";
  if (failure === "access") window.dispatchEvent(new Event(ACCESS_LOST));
  throw new ApiError(info.error ?? "Something went wrong. Try again.", failure, res.status);
}
