import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import * as Localization from 'expo-localization';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { I18nManager } from 'react-native';
import en from '../locales/en/translation.json';

const RTL_LANGS: readonly string[] = ['ar', 'he', 'fa', 'ur'];

export const SUPPORTED_LANGS = [
  'en', 'ru', 'az', 'zh', 'es', 'ar', 'hi', 'pt', 'fr', 'de',
  'tr', 'ja', 'ko', 'it', 'pl', 'uk', 'id', 'nl', 'vi', 'fa',
  'ro', 'cs', 'sv', 'he', 'th', 'ms', 'bn', 'ur', 'ne',
] as const;
export type AppLang = typeof SUPPORTED_LANGS[number];
export const LANG_STORAGE_KEY = 'app_language';

// ── Why the other 26 languages are not imported at the top ───────────────────
// They used to be: twenty-seven static imports, 476 KB of JSON, every one of
// them parsed into a JS object on every cold start so that one of them could be
// shown. On a low-end Android that is pure launch latency, and it grew with
// every language added — a cost paid by everyone, including the people who will
// never see the language they are paying for.
//
// The laziness here comes from *where* the require sits, not from any build
// flag: Metro registers each module as a factory and only runs it when `require`
// is called, so a top-level `import` runs at module-eval time while a `require`
// inside a function runs at call time. No bundler configuration is involved, and
// the bundle does not get smaller — what disappears is the parse at startup.
//
// English is the one exception and stays static, because it is `fallbackLng`:
// any key missing from another language is read from it, so it has to be present
// no matter which language is active or whether its load succeeded.
const LAZY: Record<Exclude<AppLang, 'en'>, () => object> = {
  ru: () => require('../locales/ru/translation.json'),
  az: () => require('../locales/az/translation.json'),
  zh: () => require('../locales/zh/translation.json'),
  es: () => require('../locales/es/translation.json'),
  ar: () => require('../locales/ar/translation.json'),
  hi: () => require('../locales/hi/translation.json'),
  pt: () => require('../locales/pt/translation.json'),
  fr: () => require('../locales/fr/translation.json'),
  de: () => require('../locales/de/translation.json'),
  tr: () => require('../locales/tr/translation.json'),
  ja: () => require('../locales/ja/translation.json'),
  ko: () => require('../locales/ko/translation.json'),
  it: () => require('../locales/it/translation.json'),
  pl: () => require('../locales/pl/translation.json'),
  uk: () => require('../locales/uk/translation.json'),
  id: () => require('../locales/id/translation.json'),
  nl: () => require('../locales/nl/translation.json'),
  vi: () => require('../locales/vi/translation.json'),
  fa: () => require('../locales/fa/translation.json'),
  ro: () => require('../locales/ro/translation.json'),
  cs: () => require('../locales/cs/translation.json'),
  sv: () => require('../locales/sv/translation.json'),
  he: () => require('../locales/he/translation.json'),
  th: () => require('../locales/th/translation.json'),
  ms: () => require('../locales/ms/translation.json'),
  bn: () => require('../locales/bn/translation.json'),
  ur: () => require('../locales/ur/translation.json'),
  ne: () => require('../locales/ne/translation.json'),
};

// Registers a language's strings if they are not already in. Synchronous on
// purpose: `changeLanguage` must never run before the bundle is there, or
// i18next silently answers from the English fallback and the whole UI stays in
// English until the next launch.
function ensureLoaded(lang: AppLang): void {
  if (lang === 'en' || i18n.hasResourceBundle(lang, 'translation')) return;
  const load = LAZY[lang as Exclude<AppLang, 'en'>];
  if (!load) return;
  i18n.addResourceBundle(lang, 'translation', load(), true, true);
}

const deviceLang = Localization.getLocales()[0]?.languageCode ?? 'en';
const defaultLng: AppLang = SUPPORTED_LANGS.includes(deviceLang as AppLang) ? (deviceLang as AppLang) : 'en';

// The device's language is loaded here rather than through ensureLoaded, so the
// very first render already has it — going through i18n after init would show
// one frame of English on a non-English phone.
const resources: Record<string, { translation: object }> = { en: { translation: en } };
if (defaultLng !== 'en') resources[defaultLng] = { translation: LAZY[defaultLng]() };

i18n.use(initReactI18next).init({
  resources,
  lng: defaultLng,
  fallbackLng: 'en',
  interpolation: { escapeValue: false },
  react: {
    useSuspense: false,
    bindI18n: 'languageChanged',
  },
});

export async function initLanguage(): Promise<void> {
  const saved = await AsyncStorage.getItem(LANG_STORAGE_KEY);
  const activeLang = (saved && SUPPORTED_LANGS.includes(saved as AppLang))
    ? (saved as AppLang)
    : (i18n.language as AppLang);
  if (saved && SUPPORTED_LANGS.includes(saved as AppLang)) {
    ensureLoaded(activeLang);
    await i18n.changeLanguage(activeLang);
  }
  const isRTL = RTL_LANGS.includes(activeLang);
  I18nManager.allowRTL(isRTL);
  I18nManager.forceRTL(isRTL);
}

export async function setAppLanguage(lang: AppLang): Promise<boolean> {
  const wasRTL = I18nManager.isRTL;
  const willBeRTL = RTL_LANGS.includes(lang);
  ensureLoaded(lang);
  await i18n.changeLanguage(lang);
  await AsyncStorage.setItem(LANG_STORAGE_KEY, lang);
  I18nManager.allowRTL(willBeRTL);
  I18nManager.forceRTL(willBeRTL);
  return wasRTL !== willBeRTL;
}

export default i18n;
