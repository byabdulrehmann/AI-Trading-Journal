/**
 * Which language a message is in, on this server: by script for most of the world's languages, and by common words
 * for the Latin-script ones the coach's users write in. Null when it can't tell (a short "why?", a list of symbols):
 * the coach then answers in English.
 *
 * shortcut: word lists for 8 Latin-script languages; add a list (or a small language-ID model) when traces show
 * questions in another one getting English answers.
 */

const SCRIPTS: [RegExp, string][] = [
  [/[؀-ۿ]/g, "ar"],
  [/[ऀ-ॿ]/g, "hi"],
  [/[Ѐ-ӿ]/g, "ru"],
  [/[぀-ヿ]/g, "ja"],
  [/[一-鿿]/g, "zh"],
  [/[가-힯]/g, "ko"],
  [/[Ͱ-Ͽ]/g, "el"],
  [/[֐-׿]/g, "he"],
  [/[฀-๿]/g, "th"],
];
// Letters Urdu uses and Arabic doesn't.
const URDU = /[ٹڈڑںےہکگیھ]/;

const WORDS: Record<string, string[]> = {
  en: "the and is are was were what why how my i you to of in on for with this that did do does not have has trade trades".split(" "),
  es: "el la los las es son por qué que cómo mi mis yo de en con para una un fue operación operaciones no tengo".split(" "),
  fr: "le la les est sont pourquoi que comment mon ma mes je de en avec pour une un été pas ai trade".split(" "),
  de: "der die das ist sind warum was wie mein meine ich und zu mit für ein eine nicht habe hat war".split(" "),
  pt: "o a os as é são por que como meu minha eu de em com para uma um foi não tenho operação".split(" "),
  it: "il lo la gli le è sono perché che come mio mia io di in con per una un non ho".split(" "),
  nl: "de het een is zijn waarom wat hoe mijn ik en met voor niet heb".split(" "),
  // Urdu written in Latin letters, as many traders in Pakistan type it.
  ur: "kya hai hain mera meri mujhe kyun kyon nahi nahin aur main tha thi ye yeh wo woh ka ki ko se".split(" "),
};
const LOOKUP = new Map<string, string[]>();
for (const [lang, words] of Object.entries(WORDS)) for (const w of words) LOOKUP.set(w, [...(LOOKUP.get(w) ?? []), lang]);

export function detectLanguage(text: string): string | null {
  const letters = text.replace(/[^\p{L}]/gu, "");
  if (letters.length < 2) return null;
  for (const [re, lang] of SCRIPTS) {
    const n = text.match(re)?.length ?? 0;
    if (n / letters.length > 0.3) return lang === "ar" && URDU.test(text) ? "ur" : lang;
  }
  const score = new Map<string, number>();
  for (const w of text.toLowerCase().match(/\p{L}+/gu) ?? []) for (const lang of LOOKUP.get(w) ?? []) score.set(lang, (score.get(lang) ?? 0) + 1);
  const [best, second] = [...score].sort((a, b) => b[1] - a[1]);
  if (!best || best[1] < 2 || (second && second[1] === best[1])) return null;
  return best[0];
}

export const LANGUAGE_NAMES: Record<string, string> = {
  en: "English", es: "Spanish", fr: "French", de: "German", pt: "Portuguese", it: "Italian", nl: "Dutch", ur: "Urdu",
  ar: "Arabic", hi: "Hindi", ru: "Russian", ja: "Japanese", zh: "Chinese", ko: "Korean", el: "Greek", he: "Hebrew", th: "Thai",
};
