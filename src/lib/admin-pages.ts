/** The admin portal's pages, in sidebar order: each has its own folder under src/app/admin. */
export const ADMIN_PAGES = [
  { slug: "status", label: "System status" },
  { slug: "ai-cost", label: "AI cost" },
  { slug: "errors", label: "Errors" },
  { slug: "users", label: "Users" },
  { slug: "activity", label: "Admin activity" },
  { slug: "signups", label: "New accounts" },
  { slug: "market-data", label: "Market data" },
  { slug: "coach-voice", label: "Coach voice" },
  { slug: "early-access", label: "Early access" },
] as const;

export type AdminSlug = (typeof ADMIN_PAGES)[number]["slug"];
