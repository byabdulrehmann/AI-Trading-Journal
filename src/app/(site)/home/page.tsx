import type { Metadata } from "next";
import { Home } from "@/components/site/home/Home";
import { BRAND } from "@/lib/brand";

export const metadata: Metadata = {
  title: { absolute: `${BRAND}: trading intelligence from your own record` },
  alternates: { canonical: "/home" },
};

const jsonLd = {
  "@context": "https://schema.org",
  "@type": "SoftwareApplication",
  name: `${BRAND}`,
  applicationCategory: "FinanceApplication",
  operatingSystem: "Windows",
  description: "A private trading journal and performance platform, with read-only MT5 sync.",
};

export default function WelcomePage() {
  return (
    <>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }} />
      <Home />
    </>
  );
}
