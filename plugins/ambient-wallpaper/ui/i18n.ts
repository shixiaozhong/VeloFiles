import en from "./locales/en.json";
import zh from "./locales/zh.json";
import { translator } from "../../../sdk/i18n";
export const t = translator(en, zh);
