import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import * as Localization from 'expo-localization';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { I18nManager } from 'react-native';
import en from '../locales/en/translation.json';

// ── Why the layout is pinned left-to-right ───────────────────────────────────
// Urdu, Arabic, Hebrew and Farsi are written right-to-left, and the obvious
// move is I18nManager.forceRTL. It was here, and on a device it took the app
// apart. forceRTL mirrors the *layout*, not the text, and this UI is not built
// to be mirrored: React Native swaps `left`/`right` in every style
// (swapLeftAndRightInRTL is on by default) while leaving `transform` untouched,
// so anything pinned one way and animated the other comes apart. The nation
// drawer is the clearest case — `position: 'absolute', left: 0` slid in with
// `translateX: -DRAWER_W` — which under RTL anchors to the right edge and then
// animates itself off-screen. Shadow offsets and every hand-placed absolute
// child (the tab badge at `right: -9`) split the same way.
//
// Pinning has to be explicit rather than merely "don't call forceRTL", because
// both platforms turn mirroring on by themselves: isRTL resolves as
// `forced || (allowRTL && the language is RTL)` and **allowRTL defaults to
// true** — RCTI18nUtil.m returns YES when the key is absent, I18nUtil.kt reads
// the pref with `true` as its default. Declaring `ur` in app.json's
// supportedLocales is on its own enough for iOS to mirror the whole app, with
// no JS involved at all.
//
// The text still reads right-to-left: both platforms resolve a paragraph's
// base direction from its first strong character, so Urdu and Arabic shape and
// order correctly inside an LTR layout. What that does not give them is
// alignment, which is handled per string by `contentDirection` in
// utils/textDirection and applied to free-form content only. UI chrome stays
// left-aligned deliberately — right-aligning a label inside a row whose avatar
// is still on the left only detaches the two.
I18nManager.allowRTL(false);
I18nManager.forceRTL(false);

// Both flags are persisted natively (NSUserDefaults / SharedPreferences) and
// read once at startup — `I18nManager.isRTL` is a constant captured at module
// load, not a live value — so writing them cannot un-mirror the session that is
// already running. Anyone whose app is mirrored right now (an Arabic device
// locale was enough) gets one more mirrored launch and is correct from the next
// one. That is what `settings.restartMessage` is for.
export const layoutNeedsRestart = I18nManager.isRTL;

export const SUPPORTED_LANGS = [
  'en', 'ru', 'az', 'zh', 'es', 'ar', 'hi', 'pt', 'fr', 'de',
  'tr', 'ja', 'ko', 'it', 'pl', 'uk', 'id', 'nl', 'vi', 'fa',
  'ro', 'cs', 'sv', 'he', 'th', 'ms', 'bn', 'ur', 'ne',
] as const;
export type AppLang = typeof SUPPORTED_LANGS[number];
export const LANG_STORAGE_KEY = 'app_language';

// Human-readable name and flag for every language, in the order the picker shows
// them. Typed `Record<AppLang, …>` on purpose: this list used to live in
// ProfileScreen as a second, hand-maintained copy of the language set, and
// forgetting to extend it produced a language that loaded correctly but could
// not be chosen anywhere (finding H4). Now the compiler refuses a language with
// no label, instead of a user discovering it.
export const LANGUAGE_LABELS: Record<AppLang, { label: string; flag: string }> = {
  en: { label: 'English', flag: '🇬🇧' },
  ru: { label: 'Русский', flag: '🇷🇺' },
  az: { label: 'Azərbaycan', flag: '🇦🇿' },
  zh: { label: '中文', flag: '🇨🇳' },
  es: { label: 'Español', flag: '🇪🇸' },
  ar: { label: 'العربية', flag: '🇸🇦' },
  hi: { label: 'हिन्दी', flag: '🇮🇳' },
  pt: { label: 'Português', flag: '🇧🇷' },
  fr: { label: 'Français', flag: '🇫🇷' },
  de: { label: 'Deutsch', flag: '🇩🇪' },
  tr: { label: 'Türkçe', flag: '🇹🇷' },
  ja: { label: '日本語', flag: '🇯🇵' },
  ko: { label: '한국어', flag: '🇰🇷' },
  it: { label: 'Italiano', flag: '🇮🇹' },
  pl: { label: 'Polski', flag: '🇵🇱' },
  uk: { label: 'Українська', flag: '🇺🇦' },
  id: { label: 'Indonesia', flag: '🇮🇩' },
  nl: { label: 'Nederlands', flag: '🇳🇱' },
  vi: { label: 'Tiếng Việt', flag: '🇻🇳' },
  fa: { label: 'فارسی', flag: '🇮🇷' },
  ro: { label: 'Română', flag: '🇷🇴' },
  cs: { label: 'Čeština', flag: '🇨🇿' },
  sv: { label: 'Svenska', flag: '🇸🇪' },
  he: { label: 'עברית', flag: '🇮🇱' },
  th: { label: 'ภาษาไทย', flag: '🇹🇭' },
  ms: { label: 'Melayu', flag: '🇲🇾' },
  bn: { label: 'বাংলা', flag: '🇧🇩' },
  ur: { label: 'اردو', flag: '🇵🇰' },
  ne: { label: 'नेपाली', flag: '🇳🇵' },
};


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
  if (saved && SUPPORTED_LANGS.includes(saved as AppLang)) {
    ensureLoaded(saved as AppLang);
    await i18n.changeLanguage(saved as AppLang);
  }
}

// No restart to report: the layout direction is pinned at module load and never
// depends on the chosen language, so switching to Urdu re-renders in place like
// every other language.
export async function setAppLanguage(lang: AppLang): Promise<void> {
  ensureLoaded(lang);
  await i18n.changeLanguage(lang);
  await AsyncStorage.setItem(LANG_STORAGE_KEY, lang);
}

export default i18n;
