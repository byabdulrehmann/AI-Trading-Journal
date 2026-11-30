import type { Metadata } from "next";
import { JetBrains_Mono, Manrope, Unbounded } from "next/font/google";
import { SiteChrome } from "@/components/site/SiteChrome";
import "./site.css";
import { BRAND } from "@/lib/brand";

// Unbounded: a wide, engineered display face for headlines; Manrope for reading; JetBrains Mono for figures and labels.
const display = Unbounded({ variable: "--font-site-display", subsets: ["latin"], weight: ["400", "500", "600"] });
const text = Manrope({ variable: "--font-site-text", subsets: ["latin"], weight: ["400", "500", "600", "700"] });
const mono = JetBrains_Mono({ variable: "--font-site-mono", subsets: ["latin"], weight: ["400", "500", "600"] });

const description = `${BRAND} is a private trading journal and performance platform for forex and gold traders. MT5 sync through a read-only connector, and honest analytics from your own trades.`;

export const metadata: Metadata = {
  metadataBase: new URL(process.env.SITE_URL || "http://localhost:3100"),
  title: { default: `${BRAND}: trading intelligence from your own record`, template: `%s · ${BRAND}` },
  description,
  applicationName: `${BRAND}`,
  robots: { index: true, follow: true },
  openGraph: {
    type: "website",
    siteName: `${BRAND}`,
    title: `${BRAND}: trading intelligence from your own record`,
    description,
  },
  // The preview image is src/app/(site)/opengraph-image.tsx, which Next attaches to every site page.
  twitter: { card: "summary_large_image", title: `${BRAND}: trading intelligence from your own record`, description },
};

export default function SiteLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className={`site ${display.variable} ${text.variable} ${mono.variable}`}>
      <SiteChrome>{children}</SiteChrome>
    </div>
  );
}
