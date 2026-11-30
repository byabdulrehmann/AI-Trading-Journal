import type { Metadata } from "next";
import { LegalPlaceholder } from "@/components/site/LegalPlaceholder";
import { BRAND } from "@/lib/brand";

export const metadata: Metadata = { title: "Terms", description: `${BRAND} terms of service (placeholder).`, alternates: { canonical: "/terms" }, robots: { index: false } };

export default function TermsPage() {
  return (
    <LegalPlaceholder
      title="Terms of service"
      facts={[
        { heading: "What the service is", points: [`${BRAND} is software for recording and reviewing your own trades.`, "It gives no investment advice, signals or recommendations, and it never places, changes or closes a trade."] },
        { heading: "Your account", points: ["One account per person, signed in with an email and password.", "You can export everything as JSON at any time, and delete your account and all its data from Settings."] },
        { heading: "AI features", points: ["The AI Coach answers from your own records. Its replies can be wrong and are not advice.", "You choose the AI provider. Some run in your browser; others are third-party services you connect with your own key."] },
      ]}
    />
  );
}
