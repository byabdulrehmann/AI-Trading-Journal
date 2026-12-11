import type { Metadata } from "next";
import { LegalPlaceholder } from "@/components/site/LegalPlaceholder";
import { BRAND } from "@/lib/brand";

export const metadata: Metadata = { title: "Cookies", description: `${BRAND} cookie policy (placeholder).`, alternates: { canonical: "/cookies" }, robots: { index: false } };

export default function CookiesPage() {
  return (
    <LegalPlaceholder
      title="Cookie policy"
      facts={[
        { heading: "Cookies", points: ["One cookie, set only when you sign in: it keeps you signed in. It is strictly necessary and is never used for tracking.", "No advertising or analytics cookies of our own.", "The Market page embeds a TradingView chart. It runs on TradingView's own site and may set cookies there under TradingView's policies."] },
        { heading: "Storage in your browser", points: ["Display preferences such as the theme, the site's sound and read-aloud are kept in your browser's own storage, not sent to the server."] },
      ]}
    />
  );
}
