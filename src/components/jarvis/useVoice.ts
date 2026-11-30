"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { api } from "@/lib/client/api";

/**
 * The coach's voice. Listening is the browser's SpeechRecognition; in Chrome and Edge that goes through the browser
 * maker's speech service, which the chat says next to the mic. Reading aloud uses the coach's own synthetic voice when
 * the site has one (/api/voice), and the browser's speechSynthesis otherwise, or whenever the voice service fails.
 */
interface Recognition {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  start(): void;
  stop(): void;
  abort(): void;
  onresult: ((e: { resultIndex: number; results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
}

type RecognitionCtor = new () => Recognition;
const noop = () => () => {};
const recognitionCtor = () => {
  const w = window as unknown as { SpeechRecognition?: RecognitionCtor; webkitSpeechRecognition?: RecognitionCtor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition;
};

const ERRORS: Record<string, string> = {
  "not-allowed": "Microphone access is blocked. Allow it in your browser's site settings to speak to the coach.",
  "service-not-allowed": "This browser's speech service isn't available here.",
  "no-speech": "I didn't hear anything. Try again a little closer to the mic.",
  "audio-capture": "No microphone was found.",
  network: "Your browser's speech service couldn't be reached.",
};

/** A reply as it should sound: no markdown, and "[#12]" read as "trade 12". */
export function toSpeech(markdown: string): string {
  return markdown
    .replace(/\[#(\d+)\]/g, "trade $1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/[*`#>]+/g, "")
    .replace(/(^|\s)_+|_+(?=[\s.,!?]|$)/g, "$1")
    .replace(/^\s*[-•]\s+/gm, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function useVoice(onFinal: (text: string) => void, onError: (message: string) => void) {
  const canListen = useSyncExternalStore(noop, () => Boolean(recognitionCtor()), () => false);
  const browserVoice = useSyncExternalStore(noop, () => "speechSynthesis" in window, () => false);
  const [listening, setListening] = useState(false);
  const [heard, setHeard] = useState("");
  const [ownVoice, setOwnVoice] = useState(false);
  const rec = useRef<Recognition | null>(null);
  const playing = useRef<{ audio: HTMLAudioElement; url: string } | null>(null);
  const request = useRef<AbortController | null>(null);
  const canSpeak = browserVoice || ownVoice;

  useEffect(() => {
    let live = true;
    api<{ available: boolean }>("/api/voice").then((r) => live && setOwnVoice(r.available), () => {});
    return () => {
      live = false;
    };
  }, []);

  const stopAudio = useCallback(() => {
    request.current?.abort();
    request.current = null;
    if (playing.current) {
      playing.current.audio.pause();
      URL.revokeObjectURL(playing.current.url);
      playing.current = null;
    }
    if ("speechSynthesis" in window) speechSynthesis.cancel();
  }, []);

  const listen = useCallback(() => {
    const Ctor = recognitionCtor();
    if (!Ctor || rec.current) return;
    stopAudio(); // don't transcribe the coach's own voice
    const r = new Ctor();
    r.lang = navigator.language || "en-US";
    r.interimResults = true;
    r.continuous = false;
    r.onresult = (e) => {
      let text = "";
      let final = false;
      for (let i = 0; i < e.results.length; i++) {
        text += e.results[i][0].transcript;
        final ||= e.results[i].isFinal;
      }
      setHeard(text);
      if (final && text.trim()) onFinal(text.trim());
    };
    r.onerror = (e) => {
      if (e.error !== "aborted") onError(ERRORS[e.error] ?? "Voice input stopped unexpectedly.");
    };
    r.onend = () => {
      rec.current = null;
      setListening(false);
      setHeard("");
    };
    rec.current = r;
    setListening(true);
    r.start();
  }, [onFinal, onError, stopAudio]);

  const stopListening = useCallback(() => rec.current?.stop(), []);

  const browserSpeak = useCallback((text: string) => {
    if (!("speechSynthesis" in window)) return;
    const u = new SpeechSynthesisUtterance(text);
    u.lang = navigator.language || "en-US";
    speechSynthesis.speak(u);
  }, []);

  const speak = useCallback(
    (markdown: string) => {
      stopAudio();
      const text = toSpeech(markdown);
      if (!text) return;
      if (!ownVoice) return browserSpeak(text);
      const ctrl = new AbortController();
      request.current = ctrl;
      fetch("/api/voice/speak", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text }), signal: ctrl.signal })
        .then(async (res) => {
          if (!res.ok) throw new Error(String(res.status));
          const url = URL.createObjectURL(await res.blob());
          if (ctrl.signal.aborted) return URL.revokeObjectURL(url);
          const audio = new Audio(url);
          playing.current = { audio, url };
          audio.onended = () => stopAudio();
          await audio.play();
        })
        .catch(() => {
          // Hushed or replaced: nothing to say. Anything else: the browser's voice reads it instead.
          if (!ctrl.signal.aborted) browserSpeak(text);
        });
    },
    [ownVoice, browserSpeak, stopAudio],
  );

  const hush = useCallback(() => stopAudio(), [stopAudio]);

  useEffect(
    () => () => {
      rec.current?.abort();
      stopAudio();
    },
    [stopAudio],
  );

  return { canListen, canSpeak, ownVoice, listening, heard, listen, stopListening, speak, hush };
}
