import { aiStudio as enAiStudio } from './resources/en/aistudio';
import { content as enContent } from './resources/en/content';
import { aiStudio as zhAiStudio, type AiStudioMessages } from './resources/zh-CN/aistudio';
import { content as zhContent } from './resources/zh-CN/content';
import {
  createTranslatorIn,
  getLocaleArrayKeysIn,
  getLocaleStringKeysIn,
  resolveMessageArrayIn,
  resolveMessageIn,
  translateArrayIn,
  translateIn,
  type LocaleResourceSet,
} from './runtime';
import {
  type ArrayLeafPaths,
  type LocaleSchema,
  type MessageParams,
  type ResolvedMessage,
  type ResolvedMessageArray,
  type StringLeafPaths,
  type SupportedLocale,
} from './types';
import type { LocaleMessages } from './resources/zh-CN';

export {
  DEFAULT_LOCALE,
  DEFAULT_LOCALE_PREFERENCE,
  LOCALE_PREFERENCES,
  SUPPORTED_LOCALES,
  type ArrayLeafPaths,
  type LocalePreference,
  type LocaleResourceTree,
  type LocaleSchema,
  type MessageParams,
  type MessageParamValue,
  type ResolvedLocale,
  type ResolvedLocaleState,
  type ResolvedMessage,
  type ResolvedMessageArray,
  type StringLeafPaths,
  type SupportedLocale,
} from './types';

export {
  formatMessage,
  getBrowserLanguageCandidates,
  isLocalePreference,
  isSupportedLocale,
  normalizeLocalePreference,
  normalizeSupportedLocale,
  resolveLocalePreference,
  resolveSupportedLocale,
} from './runtime';

/**
 * AI Studio overlay locale slice: keeps AI Studio content-script overlay copy
 * out of the sidepanel initial-shell and background service-worker bundles,
 * mirroring the slim `core/i18n/background` slice pattern.
 */
export type AiStudioLocaleMessages = {
  content: LocaleSchema<LocaleMessages['content']> & {
    aiStudio: AiStudioMessages;
  };
};

export type LocaleMessageKey = StringLeafPaths<AiStudioLocaleMessages>;
export type LocaleArrayKey = ArrayLeafPaths<AiStudioLocaleMessages>;

export const aiStudioLocaleResources: Record<SupportedLocale, AiStudioLocaleMessages> = {
  en: {
    content: {
      ...enContent,
      aiStudio: enAiStudio,
    },
  },
  'zh-CN': {
    content: {
      ...zhContent,
      aiStudio: zhAiStudio,
    },
  },
};

export function translate(
  localeInput: unknown,
  key: LocaleMessageKey,
  params?: MessageParams,
): string {
  return translateIn(aiStudioLocaleResources, localeInput, key, params);
}

export function translateArray(localeInput: unknown, key: LocaleArrayKey): readonly string[] {
  return translateArrayIn(aiStudioLocaleResources, localeInput, key);
}

export function createTranslator(localeInput: unknown): {
  locale: SupportedLocale;
  fallback: boolean;
  t: (key: LocaleMessageKey, params?: MessageParams) => string;
  ta: (key: LocaleArrayKey) => readonly string[];
} {
  return createTranslatorIn(aiStudioLocaleResources, localeInput);
}

export function resolveMessage(
  localeInput: unknown,
  key: LocaleMessageKey,
  params?: MessageParams,
): ResolvedMessage {
  return resolveMessageIn(aiStudioLocaleResources, localeInput, key, params);
}

export function resolveMessageArray(
  localeInput: unknown,
  key: LocaleArrayKey,
): ResolvedMessageArray {
  return resolveMessageArrayIn(aiStudioLocaleResources, localeInput, key);
}

export function getLocaleStringKeys(locale: SupportedLocale = 'zh-CN'): string[] {
  return getLocaleStringKeysIn(aiStudioLocaleResources, locale);
}

export function getLocaleArrayKeys(locale: SupportedLocale = 'zh-CN'): string[] {
  return getLocaleArrayKeysIn(aiStudioLocaleResources, locale);
}

export type { LocaleResourceSet };
