// The chart runs in a sandboxed frame on TradingView's own site, never as a script on this page, so it can't read anyone's
// journal. The security policy allows exactly this frame origin (src/proxy.ts) and the component is in components/MarketWidgets.tsx; its data never reaches our server.
export const TRADINGVIEW_ORIGIN = "https://www.tradingview-widget.com";

/** TradingView's free Advanced Chart widget: its own embed script builds this same address, settings in the hash. */
export function tradingViewSrc(dark: boolean) {
  const settings = {
    symbol: "OANDA:XAUUSD",
    interval: "D",
    timezone: "Etc/UTC",
    theme: dark ? "dark" : "light",
    style: "1",
    locale: "en",
    allow_symbol_change: true,
    watchlist: ["OANDA:XAUUSD", "FX:EURUSD", "FX:GBPUSD", "FX:USDJPY", "FX:AUDUSD", "FX:USDCAD", "FX:USDCHF", "FX:NZDUSD"],
    support_host: "https://www.tradingview.com",
  };
  return `${TRADINGVIEW_ORIGIN}/embed-widget/advanced-chart/?locale=en#${encodeURIComponent(JSON.stringify(settings))}`;
}
