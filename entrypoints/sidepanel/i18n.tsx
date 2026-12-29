import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  createSingleLocaleTranslator,
  DEFAULT_LOCALE,
  DEFAULT_LOCALE_PREFERENCE,
  resolveLocalePreference,
} from '../../core/i18n/runtime';
import type {
  LocaleArrayKey,
  LocaleMessageKey,
  LocalePreference,
  MessageParams,
  SupportedLocale,
} from '../../core/i18n';
import type { LocaleMessages } from '../../core/i18n/resources/zh-CN';
import {
  getLocalePreference,
  saveLocalePreference,
  watchLocalePreference,
} from '../../core/i18n/store';

interface I18nContextValue {
  locale: SupportedLocale;
  preference: LocalePreference;
  fallback: boolean;
  ready: boolean;
  t: (key: LocaleMessageKey, params?: MessageParams) => string;
  ta: (key: LocaleArrayKey) => readonly string[];
  setPreference: (preference: LocalePreference) => Promise<void>;
}

const localeCatalogCache = new Map<SupportedLocale, LocaleMessages>();

export function primeLocaleCatalog(locale: SupportedLocale, messages: LocaleMessages): void {
  localeCatalogCache.set(locale, messages);
}

export function resetLocaleCatalogCacheForTests(): void {
  localeCatalogCache.clear();
}

async function loadLocaleCatalog(locale: SupportedLocale): Promise<LocaleMessages> {
  const cached = localeCatalogCache.get(locale);
  if (cached) return cached;

  const messages =
    locale === 'en'
      ? (await import('../../core/i18n/resources/en')).en
      : (await import('../../core/i18n/resources/zh-CN')).zhCN;
  localeCatalogCache.set(locale, messages);
  return messages;
}

function buildTranslator(locale: SupportedLocale, messages: LocaleMessages, fallback = false) {
  const translator = createSingleLocaleTranslator(locale, messages, fallback);
  return {
    t: (key: LocaleMessageKey, params?: MessageParams) => translator.t(key, params),
    ta: (key: LocaleArrayKey) => translator.ta(key),
  };
}

const defaultContextValue: I18nContextValue = {
  locale: DEFAULT_LOCALE,
  preference: DEFAULT_LOCALE_PREFERENCE,
  fallback: false,
  ready: false,
  t(key, params) {
    const cached = localeCatalogCache.get(DEFAULT_LOCALE);
    if (cached) return buildTranslator(DEFAULT_LOCALE, cached).t(key, params);
    return key;
  },
  ta(key) {
    const cached = localeCatalogCache.get(DEFAULT_LOCALE);
    if (cached) return buildTranslator(DEFAULT_LOCALE, cached).ta(key);
    return [];
  },
  async setPreference() {},
};

const I18nContext = createContext<I18nContextValue>(defaultContextValue);

interface ActiveCatalogState {
  locale: SupportedLocale;
  fallback: boolean;
  messages: LocaleMessages;
}

export function I18nProvider({ children }: { children: ReactNode }) {
  const [preference, setPreferenceState] = useState<LocalePreference>(DEFAULT_LOCALE_PREFERENCE);
  const [preferenceLoaded, setPreferenceLoaded] = useState(false);
  const [catalogState, setCatalogState] = useState<ActiveCatalogState | null>(() => {
    const initial = resolveLocalePreference(DEFAULT_LOCALE_PREFERENCE);
    const cached = localeCatalogCache.get(initial.locale);
    return cached ? { locale: initial.locale, fallback: initial.fallback, messages: cached } : null;
  });
  const loadGenerationRef = useRef(0);

  const resolved = useMemo(() => resolveLocalePreference(preference), [preference]);

  useEffect(() => {
    let cancelled = false;
    getLocalePreference()
      .then((nextPreference) => {
        if (!cancelled) setPreferenceState(nextPreference);
      })
      .catch(() => {
        // Fall back to default preference when storage is unavailable.
      })
      .finally(() => {
        if (!cancelled) setPreferenceLoaded(true);
      });

    const unsubscribe = watchLocalePreference((nextPreference) => {
      setPreferenceState(nextPreference);
    });

    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    if (!preferenceLoaded) return;
    const targetLocale = resolved.locale;
    const targetFallback = resolved.fallback;
    const cached = localeCatalogCache.get(targetLocale);
    if (cached) {
      setCatalogState((prev) =>
        prev &&
        prev.locale === targetLocale &&
        prev.fallback === targetFallback &&
        prev.messages === cached
          ? prev
          : { locale: targetLocale, fallback: targetFallback, messages: cached },
      );
      return;
    }

    const generation = ++loadGenerationRef.current;
    void loadLocaleCatalog(targetLocale).then((messages) => {
      if (loadGenerationRef.current !== generation) return;
      setCatalogState({ locale: targetLocale, fallback: targetFallback, messages });
    });
  }, [preferenceLoaded, resolved.fallback, resolved.locale]);

  const setPreference = useCallback(async (nextPreference: LocalePreference) => {
    const normalized = await saveLocalePreference(nextPreference);
    setPreferenceState(normalized);
  }, []);

  const translator = useMemo(() => {
    if (!catalogState) return null;
    return buildTranslator(catalogState.locale, catalogState.messages, catalogState.fallback);
  }, [catalogState]);

  const ready =
    preferenceLoaded && catalogState !== null && catalogState.locale === resolved.locale;

  const value = useMemo<I18nContextValue>(
    () => ({
      locale: catalogState?.locale ?? resolved.locale,
      preference,
      fallback: catalogState?.fallback ?? resolved.fallback,
      ready,
      t: translator?.t ?? defaultContextValue.t,
      ta: translator?.ta ?? defaultContextValue.ta,
      setPreference,
    }),
    [
      catalogState?.fallback,
      catalogState?.locale,
      preference,
      ready,
      resolved.fallback,
      resolved.locale,
      setPreference,
      translator,
    ],
  );

  if (!catalogState) return null;

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nContextValue {
  return useContext(I18nContext);
}
