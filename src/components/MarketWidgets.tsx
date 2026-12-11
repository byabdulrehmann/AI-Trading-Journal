"use client";

import { useSyncExternalStore } from "react";
import { Card, CardHeader } from "@/components/ui";
import { useApp } from "@/lib/client/app-state";
import { tradingViewSrc } from "@/lib/market-widgets";

const darkQuery = "(prefers-color-scheme: dark)";
const subscribeDark = (on: () => void) => {
  const mq = matchMedia(darkQuery);
  mq.addEventListener("change", on);
  return () => mq.removeEventListener("change", on);
};

/** The theme the page is showing: the setting, or the device's own when it's "system". */
function useDark() {
  const { settings } = useApp();
  const systemDark = useSyncExternalStore(subscribeDark, () => matchMedia(darkQuery).matches, () => false);
  return settings?.theme === "dark" || (settings?.theme !== "light" && systemDark);
}

const FRAME = "block w-full rounded-card border border-line";

/** The Market page's live chart. */
export function LiveChart() {
  const dark = useDark();
  return (
    <Card data-testid="market-chart">
      <CardHeader title="Live chart" subtitle="Gold and the major pairs, from TradingView. Pick another market from the chart's own symbol box." />
      <iframe
        key={dark ? "dark" : "light"}
        title="TradingView chart"
        src={tradingViewSrc(dark)}
        className={`${FRAME} h-[520px] max-sm:h-[420px]`}
        loading="lazy"
        referrerPolicy="strict-origin-when-cross-origin"
        sandbox="allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox"
      />
      <p className="mt-2 text-[12px] text-muted">
        <a href="https://www.tradingview.com/" target="_blank" rel="noopener noreferrer nofollow" className="underline underline-offset-2 hover:text-ink">Chart by TradingView</a>
      </p>
    </Card>
  );
}
