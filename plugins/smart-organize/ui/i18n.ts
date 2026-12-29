import en from "./locales/en.json";
import zh from "./locales/zh.json";
import { translator } from "../../../sdk/i18n";
import { t as ruleText } from "../../../shared/rules/i18n";
export const t = translator(en, zh, ruleText);
