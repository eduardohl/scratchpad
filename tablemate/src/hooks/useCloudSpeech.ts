"use client";

// Streams the mic to Soniox for transcription with speaker labels. Audio goes straight from
// the browser to Soniox, opened with a short-lived key from /api/stt-token.

import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, post } from "@/lib/api";
import { SegmentAssembler, SONIOX_URL, sonioxConfig } from "@/lib/soniox";
import type { Segment, SonioxMessage } from "@/lib/soniox";
import type { Session } from "@/lib/session";

const MAX_FAILURES = 4;
/** Audio held while the connection is (re)opening, in ~100 ms chunks. */
const MAX_BACKLOG = 100;

export interface CloudSpeechOptions {
  onSegment: (segment: Segment) => void;
  /** Cloud transcription can't be used (not configured, or it keeps failing). */
  onUnavailable: (reason: string) => void;
  sessionRef: React.RefObject<Session>;
  /** While true the mic is replaced by silence, so Tablemate doesn't transcribe itself. */
  mutedRef: React.RefObject<boolean>;
}

interface Mic {
  stream: MediaStream;
  context: AudioContext;
}

async function openMic(onChunk: (pcm: ArrayBuffer) => void): Promise<Mic> {
  const stream = await navigator.mediaDevices.getUserMedia({
    // Noise suppression is tuned for one close talker and tends to erase people across the table.
    audio: { echoCancellation: true, noiseSuppression: false, autoGainControl: true, channelCount: 1 },
  });
  let context = new AudioContext({ sampleRate: 16_000 });
  try {
    let source: MediaStreamAudioSourceNode;
    try {
      source = context.createMediaStreamSource(stream);
    } catch {
      // Firefox won't resample a mic; use the device's own rate instead.
      await context.close();
      context = new AudioContext();
      source = context.createMediaStreamSource(stream);
    }
    await context.audioWorklet.addModule("/pcm-worklet.js");
    const node = new AudioWorkletNode(context, "pcm-worklet", { numberOfOutputs: 0 });
    node.port.onmessage = (e: MessageEvent<ArrayBuffer>) => onChunk(e.data);
    source.connect(node);
    await context.resume();
    return { stream, context };
  } catch (err) {
    stream.getTracks().forEach((t) => t.stop());
    void context.close().catch(() => {});
    throw err;
  }
}

function closeMic(mic: Mic | null) {
  mic?.stream.getTracks().forEach((t) => t.stop());
  void mic?.context.close().catch(() => {});
}

export function useCloudSpeech({ onSegment, onUnavailable, sessionRef, mutedRef }: CloudSpeechOptions) {
  const [listening, setListening] = useState(false);
  const [interim, setInterim] = useState("");
  const [error, setError] = useState<string | null>(null);

  const wantRef = useRef(false);
  const micRef = useRef<Mic | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const readyRef = useRef(false);
  const backlogRef = useRef<ArrayBuffer[]>([]);
  const failuresRef = useRef(0);
  const retryRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastSpeechAtRef = useRef(0);
  const callbacks = useRef({ onSegment, onUnavailable });
  callbacks.current = { onSegment, onUnavailable };

  const stop = useCallback(() => {
    wantRef.current = false;
    if (retryRef.current) clearTimeout(retryRef.current);
    closeMic(micRef.current);
    micRef.current = null;
    backlogRef.current = [];
    readyRef.current = false;
    const ws = wsRef.current;
    wsRef.current = null;
    if (ws?.readyState === WebSocket.OPEN) {
      ws.send(""); // end of audio: Soniox returns the last words, then closes
      setTimeout(() => ws.close(), 3000);
    } else {
      ws?.close();
    }
    setListening(false);
    setInterim("");
  }, []);

  const connect = useCallback(async () => {
    const fail = (reason: string) => {
      if (!wantRef.current) return;
      readyRef.current = false;
      failuresRef.current++;
      if (failuresRef.current >= MAX_FAILURES) {
        stop();
        callbacks.current.onUnavailable(reason);
        return;
      }
      setError("Lost the transcriber for a moment. Reconnecting…");
      retryRef.current = setTimeout(() => void connect(), 500 * 2 ** failuresRef.current);
    };

    let apiKey: string;
    try {
      apiKey = ((await (await post("/api/stt-token", {})).json()) as { apiKey: string }).apiKey;
    } catch (err) {
      if (err instanceof ApiError && err.failure === "access") return stop(); // the code screen takes over
      // Not configured, or out of streams for today: retrying won't help.
      if (err instanceof ApiError && (err.status === 501 || err.status === 402)) {
        stop();
        callbacks.current.onUnavailable(err.message);
        return;
      }
      return fail(err instanceof Error ? err.message : String(err));
    }
    if (!wantRef.current || !micRef.current) return;

    // Soniox numbers speakers from 1 on every stream, so scope labels to this one. Otherwise
    // "1" after a reconnect would inherit whoever was "1" before.
    const streamId = Date.now().toString(36);
    const assembler = new SegmentAssembler();
    const emit = (segments: Segment[]) =>
      segments.forEach((s) => callbacks.current.onSegment({ ...s, speaker: s.speaker && `${streamId}:${s.speaker}` }));

    const ws = new WebSocket(SONIOX_URL, ["soniox-api-key", apiKey]);
    wsRef.current = ws;
    let over = false;

    ws.onopen = () => {
      if (!micRef.current) return ws.close();
      ws.send(JSON.stringify(sonioxConfig(sessionRef.current, micRef.current.context.sampleRate)));
      backlogRef.current.forEach((c) => ws.send(c));
      backlogRef.current = [];
      readyRef.current = true;
    };
    ws.onmessage = (e) => {
      const msg = JSON.parse(e.data as string) as SonioxMessage;
      if (msg.error_code) {
        console.warn("Soniox:", msg.error_code, msg.error_message);
        return ws.close();
      }
      const { segments, interim: heard } = assembler.push(msg.tokens ?? []);
      if (msg.tokens?.length) {
        failuresRef.current = 0;
        lastSpeechAtRef.current = Date.now();
        setError(null);
      }
      emit(segments);
      if (wsRef.current === ws) setInterim(heard);
      if (msg.finished) ws.close();
    };
    ws.onclose = () => {
      if (over) return;
      over = true;
      emit(assembler.flush());
      if (wsRef.current !== ws) return; // stopped on purpose, or already replaced
      wsRef.current = null;
      setInterim("");
      fail("connection closed");
    };
  }, [sessionRef, stop]);

  const start = useCallback(async () => {
    if (wantRef.current) return;
    wantRef.current = true;
    failuresRef.current = 0;
    setError(null);
    try {
      const mic = await openMic((pcm) => {
        const chunk = mutedRef.current ? new ArrayBuffer(pcm.byteLength) : pcm;
        const ws = wsRef.current;
        if (readyRef.current && ws?.readyState === WebSocket.OPEN) ws.send(chunk);
        else backlogRef.current = [...backlogRef.current, chunk].slice(-MAX_BACKLOG);
      });
      if (!wantRef.current) return closeMic(mic);
      micRef.current = mic;
    } catch (err) {
      stop();
      if (err instanceof DOMException && err.name === "NotAllowedError") {
        setError("Microphone access was blocked. Allow it in the browser to let Tablemate listen.");
      } else {
        callbacks.current.onUnavailable(err instanceof Error ? err.message : String(err));
      }
      return;
    }
    setListening(true);
    void connect();
  }, [connect, mutedRef, stop]);

  // Phones suspend audio when the screen locks or another app takes over; pick back up after.
  useEffect(() => {
    const resume = () => {
      if (document.visibilityState === "visible") void micRef.current?.context.resume();
    };
    document.addEventListener("visibilitychange", resume);
    return () => document.removeEventListener("visibilitychange", resume);
  }, []);

  useEffect(() => stop, [stop]);

  return { listening, interim, error, start, stop, lastSpeechAtRef };
}
