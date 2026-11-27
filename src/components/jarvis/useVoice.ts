"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";

/**
 * Free, built-in voice for the coach: the browser's SpeechRecognition to listen and speechSynthesis
 * to read replies. Speech synthesis runs on the device; recognition in Chrome and Edge goes through
 * the browser maker's speech service, which the chat says next to the mic.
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
  const canSpeak = useSyncExternalStore(noop, () => "speechSynthesis" in window, () => false);
  const [listening, setListening] = useState(false);
  const [heard, setHeard] = useState("");
  const rec = useRef<Recognition | null>(null);

  const listen = useCallback(() => {
    const Ctor = recognitionCtor();
    if (!Ctor || rec.current) return;
    if ("speechSynthesis" in window) speechSynthesis.cancel(); // don't transcribe the coach's own voice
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
  }, [onFinal, onError]);

  const stopListening = useCallback(() => rec.current?.stop(), []);

  const speak = useCallback(
    (markdown: string) => {
      if (!canSpeak) return;
      speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(toSpeech(markdown));
      u.lang = navigator.language || "en-US";
      speechSynthesis.speak(u);
    },
    [canSpeak],
  );

  const hush = useCallback(() => {
    if (canSpeak) speechSynthesis.cancel();
  }, [canSpeak]);

  useEffect(
    () => () => {
      rec.current?.abort();
      if ("speechSynthesis" in window) speechSynthesis.cancel();
    },
    [],
  );

  return { canListen, canSpeak, listening, heard, listen, stopListening, speak, hush };
}
