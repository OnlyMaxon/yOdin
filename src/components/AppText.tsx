import React, { useMemo } from 'react';
import { Text as RNText, StyleSheet, TextProps, TextStyle } from 'react-native';
import { isRtlText, RTL_TEXT_STYLE } from '../utils/textDirection';

// Custom fonts don't derive their own weights, so each Inter weight is a
// separate family. Map the style's fontWeight to the matching Inter cut.
const FAMILY: Record<string, string> = {
  '400': 'Inter_400Regular',
  '500': 'Inter_500Medium',
  '600': 'Inter_600SemiBold',
  '700': 'Inter_700Bold',
  normal: 'Inter_400Regular',
  bold: 'Inter_700Bold',
};

// Body text defaults to Medium, not Regular. Nothing in the app sets a weight
// for ordinary copy -- post bodies, comments, captions all fall through to this
// default -- and Inter Regular is light enough at 13-15px that the UI read as
// thin next to apps like Instagram, whose body face is considerably denser.
// 500 is the closest Inter gets to that without touching the 600/700 tiers
// above it, which still carry the hierarchy.
const DEFAULT_WEIGHT = '500';

type AppTextProps = TextProps & {
  // Marks this node as carrying text a *user* wrote rather than interface copy,
  // which makes its direction follow the text instead of the layout. See
  // utils/textDirection for why only content is realigned: the layout is pinned
  // left-to-right, so right-aligning chrome would detach labels from the rows
  // they belong to.
  userContent?: boolean;
};

// Drop-in replacement for react-native's Text that renders in Inter. Import this
// instead of RN Text; existing `fontWeight` styles keep working and pick the
// right cut. fontWeight is stripped from the flattened style so the platform
// doesn't also synthesize a fake-bold on top of the already-weighted family.
//
// Both the flatten and the component are memoised, because this is the text
// node of the whole app: a feed of fifteen cards holds well over a hundred of
// them, and every one of them was running StyleSheet.flatten and allocating a
// fresh style array on every render of the screen above it. The flatten is
// keyed on `style`, so the common `style={styles.x}` case — a stable
// StyleSheet reference — now computes once instead of per render.
function Text({ style, userContent, children, ...props }: AppTextProps) {
  const resolved = useMemo(() => {
    const flat = (StyleSheet.flatten(style) ?? {}) as TextStyle;
    const weight = flat.fontWeight != null ? String(flat.fontWeight) : DEFAULT_WEIGHT;
    const { fontWeight: _drop, ...rest } = flat;
    return {
      base: [rest, { fontFamily: FAMILY[weight] ?? FAMILY[DEFAULT_WEIGHT] }],
      // An explicit alignment is a deliberate choice by the caller (centred
      // empty states, the right-aligned character counters) and outranks the
      // automatic one.
      hasOwnAlign: flat.textAlign != null,
    };
  }, [style]);

  // RTL_TEXT_STYLE is a single shared reference, so `composed` keeps a stable
  // identity across renders and the flatten above stays memoised.
  const rtl = userContent === true && !resolved.hasOwnAlign && isRtlText(children);
  const composed = useMemo(
    () => (rtl ? [resolved.base, RTL_TEXT_STYLE] : resolved.base),
    [resolved, rtl],
  );

  return <RNText {...props} style={composed}>{children}</RNText>;
}

export default React.memo(Text);
