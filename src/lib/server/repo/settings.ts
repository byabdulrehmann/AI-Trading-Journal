import "server-only";
import { one, run } from "../db";
import { Settings } from "@/lib/domain/types";

const key = (userId: number) => `app:${userId}`;

export async function getSettings(userId: number): Promise<Settings> {
  const row = (await one("SELECT value FROM settings WHERE key = ?", key(userId))) as { value: string } | undefined;
  const parsed = Settings.safeParse(row ? JSON.parse(row.value) : {});
  return parsed.success ? parsed.data : Settings.parse({});
}

/** Shallow-merges top-level keys and the nested `jarvis` object. */
export type SettingsPatch = Partial<Omit<Settings, "jarvis">> & { jarvis?: Partial<Settings["jarvis"]> };

export async function updateSettings(userId: number, patch: SettingsPatch): Promise<Settings> {
  const current = await getSettings(userId);
  const next = Settings.parse({
    ...current,
    ...patch,
    jarvis: { ...current.jarvis, ...(patch.jarvis ?? {}) },
  });
  await run("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", key(userId), JSON.stringify(next));
  return next;
}
