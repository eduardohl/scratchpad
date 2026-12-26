// Playbooks this device has already prepared, so replaying a game is instant and free.

import type { GameBrief, GameConfig } from "./types";

const KEY = "tablemate:library:v1";
const MAX_GAMES = 30;

/** What a playbook depends on. Player names don't matter; how many there are does. */
export function libraryKey(c: GameConfig): string | null {
  if (c.rulebook.kind === "file") return null; // uploads expire
  const rules = c.rulebook.kind === "text" ? c.rulebook.text : "";
  return JSON.stringify([c.gameName.trim().toLowerCase(), c.players.length, c.experience, c.language ?? "en", rules]);
}

function read(): [string, GameBrief][] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(saved) ? (saved as [string, GameBrief][]) : [];
  } catch {
    return [];
  }
}

export function savedBrief(c: GameConfig): GameBrief | null {
  const key = libraryKey(c);
  return (key && read().find(([k]) => k === key)?.[1]) || null;
}

export function saveBrief(c: GameConfig, brief: GameBrief) {
  const key = libraryKey(c);
  if (!key) return;
  try {
    localStorage.setItem(KEY, JSON.stringify([[key, brief], ...read().filter(([k]) => k !== key)].slice(0, MAX_GAMES)));
  } catch {
    // storage full or blocked; it just gets prepared again next time
  }
}
