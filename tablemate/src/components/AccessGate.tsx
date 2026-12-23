"use client";

import { useCallback, useEffect, useState } from "react";
import { ACCESS_LOST } from "@/lib/api";

type State = "checking" | "in" | "needs-code" | "locked" | "offline";

/** Shows the app once this device has the access code. A game in progress stays saved behind it. */
export function AccessGate({ children }: { children: React.ReactNode }) {
  const [state, setState] = useState<State>("checking");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const check = useCallback(async () => {
    setState("checking");
    try {
      const res = await fetch("/api/access", { cache: "no-store" });
      if (!res.ok) throw new Error();
      setState(((await res.json()) as { state: State }).state);
    } catch {
      setState("offline");
    }
  }, []);

  useEffect(() => {
    void check();
    const lost = () => setState("needs-code");
    window.addEventListener(ACCESS_LOST, lost);
    return () => window.removeEventListener(ACCESS_LOST, lost);
  }, [check]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/access", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ code }),
      });
      if (res.ok) {
        setCode("");
        setState("in");
      } else {
        setError(((await res.json().catch(() => ({}))) as { error?: string }).error ?? "Something went wrong. Try again.");
      }
    } catch {
      setError("Couldn't reach Tablemate. Check your connection.");
    } finally {
      setBusy(false);
    }
  }

  if (state === "in") return children;
  if (state === "checking") return null;

  return (
    <main className="wrap gate">
      <h1>Tablemate</h1>
      {state === "needs-code" ? (
        <form className="card stack" onSubmit={submit}>
          <label className="field">
            Access code
            <input
              type="text"
              value={code}
              onChange={(e) => setCode(e.target.value)}
              autoFocus
              autoComplete="off"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
            />
            <span className="hint">Ask whoever invited you. You only enter it once on this device.</span>
          </label>
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          <button className="btn primary" type="submit" disabled={busy || !code.trim()}>
            {busy ? "Checking…" : "Come in"}
          </button>
        </form>
      ) : (
        <div className="card stack">
          <p>
            {state === "locked"
              ? "This Tablemate isn't set up yet. Its owner needs to finish the configuration."
              : "Couldn't reach Tablemate. Check your connection."}
          </p>
          <button className="btn" onClick={() => void check()}>
            Try again
          </button>
        </div>
      )}
    </main>
  );
}
