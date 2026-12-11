"use client";

import { LiveChart } from "@/components/MarketWidgets";
import { Positioning } from "@/components/Positioning";
import { PageHeader } from "@/components/ui";

export default function MarketPage() {
  return (
    <>
      <PageHeader title="Market context" description="Each pair's latest daily close and bias, built from where large speculators stand in the CFTC's weekly report, macro readings from FRED, your calendar and the pair's own seasonality and trend, with a live TradingView chart." />
      <Positioning />
      <LiveChart />
    </>
  );
}
