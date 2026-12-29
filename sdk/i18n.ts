import { locale } from "nsh";
import { commonEn, commonZh } from "./messages";

type Catalog = Record<string, string>;
export function translator(en: Catalog, zh: Catalog, fallback?: (key: string, args?: Record<string, string | number>) => string) {
  return (key: string, args?: Record<string, string | number>): string => {
    const chinese = locale().toLowerCase().startsWith("zh");
    const local = (chinese ? zh[key] : undefined) ?? en[key];
    if (typeof local !== "string" && fallback) return fallback(key, args);
    const text = local ?? (chinese ? commonZh[key] : commonEn[key]) ?? key;
    return text.replace(/%\{([^}]+)\}/g, (token, name) => String(args?.[name] ?? token));
  };
}
