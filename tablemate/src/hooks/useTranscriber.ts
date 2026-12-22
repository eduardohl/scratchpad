"use client";

// One way to listen, whichever engine is available: Soniox (knows voices apart) first,
// the browser's own recognition as the fallback.

import { useCallback, useEffect, useRef, useState } from "react";
import type { Segment } from "@/lib/soniox";
import type { Session } from "@/lib/session";
import { useCloudSpeech } from "./useCloudSpeech";
import { useSpeech } from "./useSpeech";

interface TranscriberOptions {
  onSegment: (segment: Segment) => void;
  sessionRef: React.RefObject<Session>;
  mutedRef: React.RefObject<boolean>;
  lang: string;
}

export function useTranscriber({ onSegment, sessionRef, mutedRef, lang }: TranscriberOptions) {
  const [engine, setEngine] = useState<"cloud" | "browser">("cloud");
  const [notice, setNotice] = useState<string | null>(null);
  const [micSupported, setMicSupported] = useState(false);
  useEffect(() => setMicSupported(Boolean(navigator.mediaDevices?.getUserMedia)), []);

  const browser = useSpeech({ onFinal: (text) => onSegment({ text, speaker: null }), mutedRef, lang });
  const browserRef = useRef(browser);
  browserRef.current = browser;

  const cloud = useCloudSpeech({
    onSegment,
    sessionRef,
    mutedRef,
    onUnavailable: (reason) => {
      console.warn("Cloud transcription unavailable:", reason);
      setEngine("browser");
      if (browserRef.current.supported) {
        setNotice("Using this browser's speech recognition, which can't tell voices apart.");
        browserRef.current.start();
      } else {
        setNotice("Transcription isn't available right now. You can still type below.");
      }
    },
  });

  const active = engine === "cloud" ? cloud : browser;

  // Keep the screen on while listening: phones cut the mic when they lock.
  useEffect(() => {
    if (!active.listening || !("wakeLock" in navigator)) return;
    let lock: WakeLockSentinel | null = null;
    let done = false;
    const acquire = async () => {
      if (document.visibilityState !== "visible") return;
      try {
        const next = await navigator.wakeLock.request("screen");
        if (done) void next.release();
        else lock = next;
      } catch {
        // e.g. battery saver; listening still works until the phone locks
      }
    };
    void acquire();
    document.addEventListener("visibilitychange", acquire); // the lock drops when hidden
    return () => {
      done = true;
      document.removeEventListener("visibilitychange", acquire);
      void lock?.release();
    };
  }, [active.listening]);

  const start = useCallback(() => {
    setNotice(null);
    setEngine("cloud"); // always retry the better engine first
    void cloud.start();
  }, [cloud.start]);

  return {
    engine,
    notice,
    supported: micSupported || browser.supported,
    listening: active.listening,
    interim: active.interim,
    error: active.error,
    start,
    stop: active.stop,
    lastSpeechAtRef: active.lastSpeechAtRef,
  };
}
