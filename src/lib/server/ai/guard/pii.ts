/**
 * Personal data the AI Coach must not send to a model, nor show in a reply: each match becomes a placeholder such as
 * [EMAIL_1]. Placeholders are never turned back into the real value: the mapping lives for one request only, so
 * nothing personal is stored or reaches a provider. Runs on the question, the history and the whole trader record.
 *
 * Patterns, not a model: fast and predictable, at the cost of missing personal data written in prose ("I live on
 * Mall Road"). shortcut: regexes only, add a named-entity model if prose leaks show up in the traces' output flags.
 */

export type PiiKind = "EMAIL" | "CARD" | "IBAN" | "PHONE" | "IP" | "NATIONAL_ID" | "ACCOUNT" | "SECRET";

/** Order matters: longer, more specific patterns first, so a card number isn't half-eaten by the phone pattern. */
const PATTERNS: { kind: PiiKind; re: RegExp; check?: (m: string) => boolean; group?: number }[] = [
  { kind: "SECRET", re: /\b(?:sk-[A-Za-z0-9_-]{16,}|AIza[0-9A-Za-z_-]{30,}|gsk_[A-Za-z0-9]{20,}|xox[abp]-[A-Za-z0-9-]{10,}|gh[pousr]_[A-Za-z0-9]{30,})\b/g },
  { kind: "EMAIL", re: /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)*\.\p{L}{2,}/gu },
  { kind: "IBAN", re: /\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,3})?\b/g },
  { kind: "CARD", re: /\b\d(?:[ -]?\d){12,18}\b/g, check: luhn },
  { kind: "NATIONAL_ID", re: /\b\d{3}-\d{2}-\d{4}\b|\b\d{5}-\d{7}-\d\b/g },
  { kind: "IP", re: /\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\b/g },
  { kind: "PHONE", re: /(?<![\w+])\+\d{1,3}[\s.-]?(?:\(\d{1,4}\)[\s.-]?)?\d{2,4}(?:[\s.-]?\d{2,4}){2,4}\b|\(?\b\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}\b/g },
  // Broker account and login numbers: only the digits after the word, so "account 12345678" keeps its meaning.
  { kind: "ACCOUNT", re: /\b(?:account|acct|a\/c|login|mt[45] login|investor)(?:\s*(?:number|no\.?|#|id))?\s*[:#]?\s*(\d{5,})/gi, group: 1 },
];

function luhn(m: string): boolean {
  const digits = m.replace(/\D/g, "");
  if (digits.length < 13 || digits.length > 19) return false;
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2) d = d * 2 > 9 ? d * 2 - 9 : d * 2;
    sum += d;
  }
  return sum % 10 === 0;
}

/**
 * A masker for one request: the same value gets the same placeholder everywhere (question, history, record), so the
 * model can still tell that two mentions are the same email.
 */
export function createMasker() {
  const seen = new Map<string, string>();
  const counts = new Map<PiiKind, number>();
  const found = new Set<PiiKind>();
  const placeholder = (kind: PiiKind, value: string) => {
    const key = `${kind}:${value}`;
    let p = seen.get(key);
    if (!p) {
      const n = (counts.get(kind) ?? 0) + 1;
      counts.set(kind, n);
      p = `[${kind}_${n}]`;
      seen.set(key, p);
    }
    found.add(kind);
    return p;
  };
  const mask = (text: string): string => {
    let out = text;
    for (const { kind, re, check, group } of PATTERNS)
      out = out.replace(re, (m: string, ...rest: unknown[]) => {
        if (check && !check(m)) return m;
        if (group) {
          const part = rest[group - 1] as string;
          return m.slice(0, m.lastIndexOf(part)) + placeholder(kind, part);
        }
        return placeholder(kind, m);
      });
    return out;
  };
  return { mask, found: () => [...found].sort() };
}

/** The kinds of personal data in a text, for checking a reply. */
export function findPii(text: string): PiiKind[] {
  const m = createMasker();
  m.mask(text);
  return m.found();
}
