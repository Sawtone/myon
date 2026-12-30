import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import type { LocalePref } from "@myon/shared";
import { en } from "./en";
import { zhCN, type TranslationKey } from "./zh-CN";

export type { LocalePref, TranslationKey };
export type ResolvedLocale = "zh-CN" | "en";

const DICTIONARIES: Record<ResolvedLocale, Record<TranslationKey, string>> = {
  "zh-CN": zhCN,
  en,
};

export function resolveLocale(pref?: LocalePref, systemLang?: string): ResolvedLocale {
  if (pref === "zh-CN" || pref === "en") return pref;
  const raw =
    systemLang ??
    (typeof navigator !== "undefined" ? navigator.language || navigator.languages?.[0] || "" : "");
  return raw.toLowerCase().startsWith("zh") ? "zh-CN" : "en";
}

export function translate(
  locale: ResolvedLocale,
  key: TranslationKey,
  params?: Record<string, string | number>
): string {
  const template = DICTIONARIES[locale]?.[key] ?? zhCN[key] ?? key;
  if (!params) return template;
  return template.replace(/\{\{(\w+)\}\}/g, (match, token: string) => {
    const value = params[token];
    return value === undefined || value === null ? match : String(value);
  });
}

export function formatRelTimeForLocale(
  locale: ResolvedLocale,
  iso: string,
  nowMs = Date.now()
): string {
  const diff = nowMs - Date.parse(iso);
  if (Number.isNaN(diff) || diff < 60_000) return translate(locale, "time.justNow");
  if (diff < 3_600_000) {
    return translate(locale, "time.minutesAgo", { count: Math.floor(diff / 60_000) });
  }
  if (diff < 86_400_000) {
    return translate(locale, "time.hoursAgo", { count: Math.floor(diff / 3_600_000) });
  }
  return translate(locale, "time.daysAgo", { count: Math.floor(diff / 86_400_000) });
}

export function formatCompactTime(iso: string, nowMs = Date.now()): string {
  const diff = nowMs - Date.parse(iso);
  if (Number.isNaN(diff) || diff < 60_000) return "<1m";
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h`;
  return `${Math.floor(diff / 86_400_000)}d`;
}

export function formatClockLabelForLocale(
  locale: ResolvedLocale,
  iso: string,
  nowDate = new Date()
): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  const time = `${hh}:${mm}`;
  const sameDay =
    d.getFullYear() === nowDate.getFullYear() &&
    d.getMonth() === nowDate.getMonth() &&
    d.getDate() === nowDate.getDate();
  if (sameDay) return translate(locale, "time.todayAt", { time });
  const yesterday = new Date(nowDate);
  yesterday.setDate(nowDate.getDate() - 1);
  const isYesterday =
    d.getFullYear() === yesterday.getFullYear() &&
    d.getMonth() === yesterday.getMonth() &&
    d.getDate() === yesterday.getDate();
  if (isYesterday) return translate(locale, "time.yesterdayAt", { time });
  const mo = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${mo}-${day} ${time}`;
}

export interface I18nContextValue {
  locale: ResolvedLocale;
  localePref: LocalePref;
  t: (key: TranslationKey, params?: Record<string, string | number>) => string;
  formatRelTime: (iso: string) => string;
  formatCompactTime: (iso: string) => string;
  formatClockLabel: (iso: string) => string;
}

function createContextValue(localePref: LocalePref, locale: ResolvedLocale): I18nContextValue {
  return {
    locale,
    localePref,
    t: (key, params) => translate(locale, key, params),
    formatRelTime: (iso) => formatRelTimeForLocale(locale, iso),
    formatCompactTime: (iso) => formatCompactTime(iso),
    formatClockLabel: (iso) => formatClockLabelForLocale(locale, iso),
  };
}

const DEFAULT_LOCALE = resolveLocale("auto");
const I18nContext = createContext<I18nContextValue>(createContextValue("auto", DEFAULT_LOCALE));
const LocaleSyncContext = createContext<((pref: LocalePref) => void) | null>(null);

export function I18nProvider({
  localePref: controlledLocalePref,
  children,
}: {
  localePref?: LocalePref;
  children: ReactNode;
}) {
  const [syncedLocalePref, setSyncedLocalePref] = useState<LocalePref>("auto");
  const [systemLangTick, setSystemLangTick] = useState(0);

  const localePref: LocalePref = controlledLocalePref ?? syncedLocalePref;

  useEffect(() => {
    if (localePref !== "auto" || typeof window === "undefined") return;
    const onLanguageChange = () => setSystemLangTick((n) => n + 1);
    window.addEventListener("languagechange", onLanguageChange);
    return () => window.removeEventListener("languagechange", onLanguageChange);
  }, [localePref]);

  const locale = useMemo(() => {
    void systemLangTick;
    return resolveLocale(localePref);
  }, [localePref, systemLangTick]);

  useEffect(() => {
    if (typeof document !== "undefined") {
      document.documentElement.lang = locale;
    }
  }, [locale]);

  const value = useMemo<I18nContextValue>(
    () => createContextValue(localePref, locale),
    [localePref, locale]
  );

  return (
    <LocaleSyncContext.Provider value={setSyncedLocalePref}>
      <I18nContext.Provider value={value}>{children}</I18nContext.Provider>
    </LocaleSyncContext.Provider>
  );
}

/**
 * Syncs persisted `prefs.locale` from inside the app tree up to the root `I18nProvider`
 * when `I18nProvider` is mounted above `MyonStoreProvider` in `main.tsx`.
 */
export function useSyncLocalePref(pref?: LocalePref): void {
  const setSyncedLocalePref = useContext(LocaleSyncContext);
  useEffect(() => {
    if (!setSyncedLocalePref) return;
    setSyncedLocalePref(pref ?? "auto");
  }, [setSyncedLocalePref, pref]);
}

export function useI18n(): I18nContextValue {
  return useContext(I18nContext);
}
