import "server-only";
import { createHash } from "node:crypto";
import { deleteSetting, getSetting, now, putSetting } from "./db";
import { audit } from "./repo/audit";
import { getFile, putFile, removeFiles } from "./storage";
import type { User } from "./auth";

/**
 * The coach's own voice: one recording, uploaded by an administrator, gives the voice service (services/voice,
 * OpenVoice v2) the tone colour every account hears. The recording is stored like an upload and is only ever sent to
 * the voice service; nobody can download it back. Until an administrator approves a preview, only administrators hear it.
 * Without VOICE_SERVICE_URL the coach reads aloud with the browser's own voice.
 */

const REFERENCE = "voice:reference";
const APPROVED = "voice:approved";
const MIN_BYTES = 30 * 1024;
// Under the proxy's 11 MB request limit; a minute of stereo WAV fits.
export const MAX_REFERENCE_BYTES = 10 * 1024 * 1024;
export const MAX_SPEAK_CHARS = 1000;

interface Reference {
  name: string;
  sha: string;
  uploadedAt: string;
  uploadedBy: number;
}

/** Audio the voice service can read, by its first bytes: never by the name or the type the browser claimed. */
export function sniffAudio(b: Uint8Array): "wav" | "mp3" | "ogg" | "webm" | "m4a" | null {
  const ascii = (from: number, to: number) => String.fromCharCode(...b.subarray(from, to));
  if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WAVE") return "wav";
  if (ascii(0, 3) === "ID3" || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0)) return "mp3";
  if (ascii(0, 4) === "OggS") return "ogg";
  if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return "webm";
  if (ascii(4, 8) === "ftyp") return "m4a";
  return null;
}

const service = () => {
  const url = process.env.VOICE_SERVICE_URL;
  const token = process.env.VOICE_SERVICE_TOKEN;
  return url && token ? { url: url.replace(/\/$/, ""), token } : null;
};

/** Checked at startup: a service address without its token would quietly mean no voice. */
export function checkVoiceConfig() {
  if (process.env.VOICE_SERVICE_URL && !process.env.VOICE_SERVICE_TOKEN) throw new Error("VOICE_SERVICE_URL is set without VOICE_SERVICE_TOKEN.");
}

async function reference(): Promise<Reference | null> {
  const raw = await getSetting(REFERENCE);
  return raw ? (JSON.parse(raw) as Reference) : null;
}

export interface VoiceStatus {
  /** The site has a voice service. */
  service: boolean;
  /** This account hears the coach's own voice when reading aloud. */
  available: boolean;
  /** For administrators: what's set up. */
  admin: { reference: { uploadedAt: string } | null; approvedAt: string | null } | null;
}

export async function voiceStatus(user: User): Promise<VoiceStatus> {
  const [ref, approvedAt] = [await reference(), await getSetting(APPROVED)];
  const hasService = !!service();
  return {
    service: hasService,
    available: hasService && !!ref && (!!approvedAt || user.isAdmin),
    admin: user.isAdmin ? { reference: ref ? { uploadedAt: ref.uploadedAt } : null, approvedAt } : null,
  };
}

/** A new recording replaces the old one, and needs approving again. */
export async function saveReference(admin: User, bytes: Uint8Array): Promise<{ ok: true } | { ok: false; reason: string }> {
  if (bytes.length < MIN_BYTES) return { ok: false, reason: "That recording is too short. Record at least 15 seconds of clear speech." };
  if (bytes.length > MAX_REFERENCE_BYTES) return { ok: false, reason: "Recordings over 10 MB aren't supported. A minute of speech is plenty." };
  const kind = sniffAudio(bytes);
  if (!kind) return { ok: false, reason: "That isn't a recording the voice service can read. Use WAV, MP3, OGG, WebM or M4A." };
  const sha = createHash("sha256").update(bytes).digest("hex");
  const name = `reference-${sha}.${kind}`;
  const old = await reference();
  try {
    await putFile("voice", name, bytes);
  } catch (err) {
    if (old?.sha !== sha) throw err; // the same recording again is already stored
  }
  await putSetting(REFERENCE, JSON.stringify({ name, sha, uploadedAt: now(), uploadedBy: admin.id } satisfies Reference));
  await deleteSetting(APPROVED);
  if (old && old.name !== name) await removeFiles("voice", [old.name]);
  await audit(admin.id, "voice.reference_uploaded");
  return { ok: true };
}

export async function removeReference(admin: User) {
  const old = await reference();
  await deleteSetting(REFERENCE);
  await deleteSetting(APPROVED);
  if (old) await removeFiles("voice", [old.name]);
  await audit(admin.id, "voice.reference_removed");
}

export async function setApproved(admin: User, approved: boolean): Promise<boolean> {
  if (approved && !(await reference())) return false;
  if (approved) await putSetting(APPROVED, now());
  else await deleteSetting(APPROVED);
  await audit(admin.id, approved ? "voice.approved" : "voice.withdrawn");
  return true;
}

export type Spoken = { ok: true; audio: Response } | { ok: false; status: number; reason: string };

/**
 * A reply in the coach's voice, as the service's own response (audio/wav) to pass straight on. If the service has
 * forgotten the recording (a restart, a new instance), it gets it again once.
 */
export async function speak(user: User, text: string): Promise<Spoken> {
  const svc = service();
  const ref = await reference();
  if (!svc || !ref || !(await voiceStatus(user)).available) return { ok: false, status: 404, reason: "The coach's own voice isn't set up." };
  const auth = { authorization: `Bearer ${svc.token}` };
  const ask = () => fetch(`${svc.url}/speak`, { method: "POST", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify({ text, reference: ref.sha }), signal: AbortSignal.timeout(60_000) });
  try {
    let res = await ask();
    if (res.status === 404) {
      const bytes = await getFile("voice", ref.name);
      if (!bytes) return { ok: false, status: 503, reason: "The voice recording is missing. An administrator needs to upload it again." };
      const put = await fetch(`${svc.url}/references/${ref.sha}`, { method: "PUT", headers: { ...auth, "content-type": "application/octet-stream" }, body: new Uint8Array(bytes), signal: AbortSignal.timeout(120_000) });
      if (!put.ok) return { ok: false, status: 502, reason: put.status === 422 ? "The voice service found no clear speech in the recording." : "The voice service didn't accept the recording." };
      res = await ask();
    }
    if (!res.ok || !res.body) return { ok: false, status: 502, reason: "The voice service didn't answer properly." };
    return { ok: true, audio: res };
  } catch {
    return { ok: false, status: 504, reason: "The voice service didn't answer in time." };
  }
}
