import type { TextStyle } from 'react-native';

// ── Direction for text the user wrote, as opposed to the UI around it ─────────
// The layout is pinned left-to-right (see services/i18n.ts for why mirroring it
// took the app apart), so Urdu, Arabic, Hebrew and Farsi need their direction
// at the level of the text itself. Both platforms already get the hard part
// right: glyphs shape and order per the Unicode bidi algorithm whichever way
// the layout runs. What is missing is alignment — an Urdu paragraph in an LTR
// box hugs the left edge, which is the wrong margin to start reading from.
//
// The direction is taken from the string, not from the interface language, and
// that is deliberate: an Arabic post should read right-to-left for an English
// reader, and an English post should read left-to-right for an Urdu one. The
// author of a sentence decides its direction; the reader's menu language does
// not.
//
// This applies to free-form content only — post bodies, questions, replies,
// bios. UI chrome keeps its left alignment, because in a layout that is not
// mirrored, right-aligning a name inside a row whose avatar is still on the
// left only pulls the two apart.

// Characters of bidi class R or AL — the scripts written right-to-left. Urdu
// and Farsi use Arabic script, so they fall in the Arabic ranges rather than
// having any of their own. Written as escapes, not as literal characters, so
// the ranges can be read and checked without a font that renders them.
const RTL_CHAR = new RegExp(
  '['
  + '\u0590-\u05FF'   // Hebrew
  + '\u0600-\u06FF'   // Arabic - also Urdu and Farsi
  + '\u0700-\u074F'   // Syriac
  + '\u0750-\u077F'   // Arabic Supplement
  + '\u0780-\u07BF'   // Thaana
  + '\u07C0-\u07FF'   // NKo
  + '\u0800-\u083F'   // Samaritan
  + '\u0840-\u085F'   // Mandaic
  + '\u0860-\u086F'   // Syriac Supplement
  + '\u0870-\u089F'   // Arabic Extended-B
  + '\u08A0-\u08FF'   // Arabic Extended-A
  + '\uFB1D-\uFDFF'   // Hebrew and Arabic presentation forms-A
  + '\uFE70-\uFEFF'   // Arabic presentation forms-B
  + ']',
);

// Strongly left-to-right letters. Rather than enumerate every such script, this
// covers the writing systems the app actually ships in — Latin, Greek,
// Cyrillic, Devanagari (Hindi, Nepali), Bengali, Thai, Hangul, Kana, Han —
// which is what decides the common mixed case of a Latin word opening an Urdu
// line.
const LTR_CHAR = new RegExp(
  '['
  + 'A-Za-z'
  + '\u00C0-\u024F'   // Latin-1 Supplement, Latin Extended-A and B
  + '\u0370-\u03FF'   // Greek
  + '\u0400-\u04FF'   // Cyrillic
  + '\u0900-\u097F'   // Devanagari - Hindi, Nepali
  + '\u0980-\u09FF'   // Bengali
  + '\u0E00-\u0E7F'   // Thai
  + '\u1100-\u11FF'   // Hangul Jamo
  + '\u3040-\u30FF'   // Hiragana and Katakana
  + '\u3400-\u4DBF'   // CJK Extension A
  + '\u4E00-\u9FFF'   // CJK Unified Ideographs
  + '\uAC00-\uD7AF'   // Hangul syllables
  + ']',
);

/**
 * First-strong direction detection — the same rule both platforms apply when
 * resolving a paragraph: the first character that carries a direction decides
 * it, and digits, punctuation, emoji and whitespace carry none. A string with
 * no directional character at all ("2026", an emoji, an empty bio) is left
 * alone rather than guessed at.
 *
 * Takes `unknown` because it is fed a React child, which is only sometimes the
 * plain string this can answer for.
 */
export function isRtlText(value: unknown): boolean {
  if (typeof value !== 'string' || value.length === 0) return false;
  for (let i = 0; i < value.length; i++) {
    const ch = value[i];
    if (RTL_CHAR.test(ch)) return true;
    if (LTR_CHAR.test(ch)) return false;
  }
  return false;
}

/**
 * One frozen style object, exported as a single shared reference on purpose:
 * AppText memoises on style identity, so handing it a freshly built object on
 * every render would quietly undo that for every card in the feed.
 *
 * `writingDirection` is iOS-only — React Native 0.86 types it under
 * TextStyleIOS and ships no Android implementation of it — so `textAlign`
 * carries the change on both platforms and the writing direction is an iOS-only
 * improvement on top, fixing the base direction of lines that open with a Latin
 * word or a number, where first-strong resolution would otherwise put the
 * trailing punctuation on the wrong side.
 */
export const RTL_TEXT_STYLE: TextStyle = { textAlign: 'right', writingDirection: 'rtl' };
