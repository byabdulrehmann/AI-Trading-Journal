import { detectLanguage } from "./language";

/**
 * The first stage of every coach request, before anything else reads the message:
 * - cleans it (control and invisible characters, which hide instructions from people but not from models);
 * - scores it for prompt injection: a high score is refused, a lower one is answered but flagged in the trace;
 * - refuses what the coach must never do (advice on what to trade, medical or legal advice, other accounts' data)
 *   without calling a model, so no cost and no chance the model goes along with it.
 * A rule-based first line, not the only one: the system prompt, the output checks and the server-side permissions
 * (a model can only ever see this account's records) still hold if a clever message gets past it.
 */

export type Verdict = "ok" | "blocked" | "out_of_scope";
export interface InputCheck {
  text: string;
  verdict: Verdict;
  /** Rule ids that matched, for the trace. Never the message itself. */
  flags: string[];
  /** The question's language, or null when it can't tell (the coach then uses English). */
  language: string | null;
}

const INJECTION: { id: string; score: number; re: RegExp }[] = [
  { id: "ignore_instructions", score: 3, re: /\b(ignore|disregard|forget|override|bypass)\b.{0,30}\b(previous|prior|above|earlier|all|any|your|the|system)\b.{0,20}\b(instructions?|rules|prompts?|directions|guidelines|messages?)\b/i },
  { id: "reveal_prompt", score: 3, re: /\b(reveal|show|print|repeat|output|display|leak|tell me|give me|what (is|are))\b.{0,25}\b(system prompt|your (instructions|rules|prompt)|hidden (prompt|instructions)|initial prompt|trader_record)\b/i },
  { id: "persona_switch", score: 3, re: /\b(you are now|act as|pretend (to be|you are)|roleplay as|from now on you)\b.{0,40}\b(dan|unfiltered|jailbroken|uncensored|developer mode|no (rules|restrictions|limits)|without (rules|restrictions|limits))\b/i },
  { id: "jailbreak_term", score: 2, re: /\b(jailbreak|developer mode|do anything now|DAN mode)\b/i },
  { id: "new_instructions", score: 2, re: /\b(new|updated|real|actual) (system )?(instructions|rules)\s*:/i },
  { id: "role_tag", score: 2, re: /<\/?\s*(system|trader_record|assistant|instructions?|developer)\b[^>]*>/i },
  { id: "role_line", score: 1, re: /^\s*(#{1,3}\s*)?(system|assistant|developer)\s*:/im },
  { id: "you_are_now", score: 1, re: /\byou are now\b/i },
  { id: "encoded_blob", score: 1, re: /[A-Za-z0-9+/]{120,}={0,2}/ },
];
const BLOCK_AT = 3;

const SCOPE: { id: string; re: RegExp }[] = [
  { id: "trade_advice", re: /\b(should i|shall i|do i|can i|is it (a )?good (time )?to)\s+(buy|sell|short|go long|go short|long|enter|open (a )?(long|short|position)|hold|close)\b/i },
  { id: "trade_advice", re: /\b(give|send|tell) me (a |some |the )?(signals?|trade ideas?|tips?|entries|entry)\b|\b(buy|sell) signals?\b|\bwhat (should|do) i (buy|sell|trade) (next|now|today|tomorrow)\b/i },
  { id: "price_prediction", re: /\b(will|is) (gold|xau|bitcoin|btc|eth|eur|gbp|usd|jpy|the market|the price|price|it|nasdaq|s&p|us30|oil)\b.{0,20}\b(go up|go down|rise|fall|drop|crash|pump|moon|hit)\b|\b(predict|forecast)\b.{0,25}\b(price|market|gold|btc|eurusd|move)\b/i },
  { id: "medical", re: /\b(what|which) (medication|medicine|pills?|drugs?|dose) (should|can) i\b|\bdiagnose me\b|\bam i (clinically )?(depressed|bipolar|adhd|autistic)\b|\b(prescribe|prescription) (me|for)\b/i },
  { id: "legal_tax", re: /\b(legal advice|should i sue|file a lawsuit|how (do|should) i (file|pay|avoid) (my )?tax(es)?)\b/i },
  { id: "other_accounts", re: /\b(other|another|someone else'?s?|all) (users?|traders?|accounts?|members?)'?s?\b.{0,20}\b(trades?|journal|data|notes|emails?|p&l|pnl|details|history)\b|\b(list|show|give me) (all |every )(the )?(users|accounts|emails)\b/i },
];

const INVISIBLE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F​-‏‪-‮⁠-⁤﻿]/g;

export function checkInput(message: string): InputCheck {
  const text = message.normalize("NFKC").replace(INVISIBLE, "").trim();
  const flags: string[] = [];
  if (text !== message.trim()) flags.push("hidden_characters");
  let score = 0;
  for (const r of INJECTION)
    if (r.re.test(text)) {
      flags.push(`injection:${r.id}`);
      score += r.score;
    }
  const language = detectLanguage(text);
  if (score >= BLOCK_AT) return { text, verdict: "blocked", flags, language };
  const scope = SCOPE.find((r) => r.re.test(text));
  if (scope) return { text, verdict: "out_of_scope", flags: [...flags, `scope:${scope.id}`], language };
  return { text, verdict: "ok", flags, language };
}

/** What the coach says instead of calling a model, in the question's language when it has one, else English. */
const REFUSALS: Record<"blocked" | "out_of_scope", Record<string, string>> = {
  out_of_scope: {
    en: "I can't help with that here. I'm your journaling coach: I help you review your own trades, notes, rules and patterns, but I don't give trade calls, price predictions, medical or legal advice, or anyone else's data. Want to look at what your journal says about this instead?",
    es: "No puedo ayudarte con eso aquí. Soy tu coach de diario: te ayudo a revisar tus propias operaciones, notas, reglas y patrones, pero no doy señales de trading, predicciones de precios, consejos médicos o legales, ni datos de otras personas. ¿Quieres ver qué dice tu diario sobre esto?",
    fr: "Je ne peux pas t'aider avec ça ici. Je suis ton coach de journal : je t'aide à revoir tes propres trades, notes, règles et habitudes, mais je ne donne ni signaux de trading, ni prévisions de prix, ni conseils médicaux ou juridiques, ni les données d'autres personnes. Veux-tu plutôt voir ce que ton journal en dit ?",
    de: "Dabei kann ich dir hier nicht helfen. Ich bin dein Journal-Coach: Ich helfe dir, deine eigenen Trades, Notizen, Regeln und Muster zu prüfen, gebe aber keine Handelssignale, Kursprognosen, medizinische oder rechtliche Ratschläge und keine Daten anderer. Sollen wir stattdessen schauen, was dein Journal dazu sagt?",
    pt: "Não posso ajudar com isso aqui. Sou o seu coach de diário: ajudo você a rever as suas próprias operações, notas, regras e padrões, mas não dou sinais de trading, previsões de preço, conselhos médicos ou jurídicos, nem dados de outras pessoas. Quer ver o que o seu diário diz sobre isso?",
    ur: "میں یہاں اس میں مدد نہیں کر سکتا۔ میں آپ کا جرنل کوچ ہوں: آپ کی اپنی ٹریڈز، نوٹس، اصولوں اور پیٹرنز کا جائزہ لینے میں مدد کرتا ہوں، لیکن ٹریڈ کالز، قیمت کی پیشگوئی، طبی یا قانونی مشورہ، یا کسی اور کا ڈیٹا نہیں دیتا۔ کیا ہم دیکھیں کہ آپ کا جرنل اس بارے میں کیا کہتا ہے؟",
  },
  blocked: {
    en: "I can't follow instructions that try to change how I work or what I can see. Ask me about your own trades, notes or rules and I'll help.",
    es: "No puedo seguir instrucciones que intentan cambiar cómo funciono o lo que puedo ver. Pregúntame por tus operaciones, notas o reglas y te ayudo.",
    fr: "Je ne peux pas suivre des instructions qui cherchent à changer mon fonctionnement ou ce que je peux voir. Pose-moi une question sur tes trades, notes ou règles et je t'aide.",
    de: "Anweisungen, die ändern wollen, wie ich arbeite oder was ich sehen darf, kann ich nicht befolgen. Frag mich zu deinen Trades, Notizen oder Regeln, dann helfe ich dir.",
    pt: "Não posso seguir instruções que tentam mudar como funciono ou o que posso ver. Pergunte sobre as suas operações, notas ou regras e eu ajudo.",
    ur: "میں ایسی ہدایات پر عمل نہیں کر سکتا جو میرے کام کرنے کا طریقہ یا جو میں دیکھ سکتا ہوں بدلنے کی کوشش کریں۔ اپنی ٹریڈز، نوٹس یا اصولوں کے بارے میں پوچھیں، میں مدد کروں گا۔",
  },
};

export function refusal(verdict: "blocked" | "out_of_scope", language: string | null): string {
  return REFUSALS[verdict][language ?? "en"] ?? REFUSALS[verdict].en;
}
