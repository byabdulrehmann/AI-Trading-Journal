import "server-only";
import type { Settings } from "@/lib/domain/types";
import { anthropicProvider } from "./providers/anthropic";
import { BROWSER_MODELS, browserProvider } from "./providers/browser";
import { geminiProvider, groqProvider } from "./providers/free-key";
import { ProviderError, type JarvisProvider, type ModelInfo } from "./types";

/** Add a provider by implementing JarvisProvider and listing it here. */
export const PROVIDERS: JarvisProvider[] = [browserProvider, geminiProvider, groqProvider, anthropicProvider];

export function getProvider(id: string): JarvisProvider | undefined {
  return PROVIDERS.find((p) => p.id === id);
}

export interface ActiveModel {
  provider: JarvisProvider;
  model: string;
  /** Set when the saved choice couldn't be used and the in-browser model stepped in. */
  fallbackReason?: string;
}

export function resolveActive(settings: Settings): ActiveModel {
  // "demo" was the old offline stand-in, possibly still saved in settings: the in-browser model replaces it.
  if (settings.jarvis.provider === "demo") return { provider: browserProvider, model: browserProvider.defaultModel };
  const fallback = (reason: string): ActiveModel => ({ provider: browserProvider, model: browserProvider.defaultModel, fallbackReason: reason });
  const wanted = getProvider(settings.jarvis.provider);
  if (!wanted) return fallback(`Unknown provider "${settings.jarvis.provider}".`);
  const status = wanted.status();
  if (!status.configured) return fallback(`${wanted.label} isn't configured: ${status.reason}`);
  // A saved in-browser model that's no longer offered (dropped for its licence) gives way to the default.
  if (wanted === browserProvider && settings.jarvis.model && !BROWSER_MODELS.some((m) => m.id === settings.jarvis.model)) return { provider: wanted, model: wanted.defaultModel };
  return { provider: wanted, model: settings.jarvis.model || wanted.defaultModel };
}

export interface SwitchResult {
  ok: boolean;
  provider?: string;
  model?: string;
  message: string;
  candidates?: ModelInfo[];
}

/**
 * Validates a provider/model choice against what the provider actually
 * reports, so Jarvis never claims access to a model it can't reach.
 */
export async function validateChoice(providerId: string, modelId: string | null): Promise<SwitchResult> {
  const provider = getProvider(providerId);
  if (!provider) return { ok: false, message: `There's no provider called "${providerId}". Available: ${PROVIDERS.map((p) => p.id).join(", ")}.` };
  const status = provider.status();
  if (!status.configured)
    return { ok: false, message: `${provider.label} isn't configured. ${status.reason} The in-browser model stays available meanwhile.` };
  let models: ModelInfo[];
  try {
    models = await provider.listModels();
  } catch (err) {
    const msg = err instanceof ProviderError ? err.message : "Couldn't list models.";
    return { ok: false, message: `${msg} Your previous model is unchanged.` };
  }
  const model = modelId ?? provider.defaultModel;
  if (!models.some((m) => m.id === model))
    return { ok: false, message: `"${model}" isn't in ${provider.label}'s model list for this key.`, candidates: models };
  return { ok: true, provider: provider.id, model, message: `Switched to ${provider.label} · ${model}.` };
}

/** Finds models matching a loose user phrase like "sonnet" or "opus 5.5". */
export async function findModels(phrase: string): Promise<{ provider: string; model: ModelInfo }[]> {
  const needle = phrase.toLowerCase().replace(/[^a-z0-9]+/g, "");
  const out: { provider: string; model: ModelInfo }[] = [];
  for (const p of PROVIDERS) {
    if (!p.status().configured) continue;
    let models: ModelInfo[] = [];
    try {
      models = await p.listModels();
    } catch {
      continue;
    }
    for (const m of models) {
      const hay = (m.id + m.displayName).toLowerCase().replace(/[^a-z0-9]+/g, "");
      if (needle && hay.includes(needle)) out.push({ provider: p.id, model: m });
    }
  }
  return out;
}
