import type { Metadata } from "next";
import { LegalPlaceholder } from "@/components/site/LegalPlaceholder";
import { BRAND } from "@/lib/brand";

export const metadata: Metadata = { title: "Privacy", description: `${BRAND} privacy policy (placeholder).`, alternates: { canonical: "/privacy" }, robots: { index: false } };

export default function PrivacyPage() {
  return (
    <LegalPlaceholder
      title="Privacy policy"
      facts={[
        { heading: "What is stored", points: ["Your email, name and a salted hash of your password (never the password itself).", "What you put in your journal: trades, notes, plans, tags, screenshots and imported statements.", "Keys you save for AI providers or market data, encrypted.", "If you run the MetaTrader connector, your broker's daily prices for the Market page's markets, and the Market page's daily scores. Both are kept for your account only, are in your data export, and are deleted with your data.", "A security log of sign-ins and account changes, kept without your password or journal content."] },
        { heading: "Who handles it", points: ["The database host and the file storage provider that run the service.", "The email provider, which sends account emails: confirming your address, resetting your password and new sign-in alerts.", "An AI provider only when you use the AI Coach with one, and only what you allow under Privacy in Settings.", "TradingView, whose chart is embedded on the Market page. Opening that page loads it from TradingView's own site, which sees your browser's request as any website would. It receives nothing from your journal."] },
        { heading: "Your choices", points: ["Export everything as JSON from Settings, at any time.", "Delete all data, or your whole account, from Settings. Deleting the account removes its data and files.", "Choose how much the AI Coach may read, under Privacy in Settings."] },
      ]}
    />
  );
}
