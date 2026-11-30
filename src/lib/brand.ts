/**
 * The product's public name. Set NEXT_PUBLIC_BRAND_NAME at build time to launch under another name; "Jarvis" is the
 * development default. Internal identifiers (routes like /jarvis, settings keys) keep their names.
 */
export const BRAND = process.env.NEXT_PUBLIC_BRAND_NAME || "Jarvis";
