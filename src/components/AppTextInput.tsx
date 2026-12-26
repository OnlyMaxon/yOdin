import React, { useMemo } from 'react';
import { TextInput as RNTextInput, StyleSheet, TextInputProps, TextStyle } from 'react-native';
import { isRtlText, RTL_TEXT_STYLE } from '../utils/textDirection';

// Same Inter weight→family map as AppText, for input fields so typed text and
// placeholders match the rest of the app instead of falling back to the system
// font. Import this instead of RN TextInput. forwardRef so callers can still
// focus the field (e.g. reply/comment composers).
const FAMILY: Record<string, string> = {
  '400': 'Inter_400Regular',
  '500': 'Inter_500Medium',
  '600': 'Inter_600SemiBold',
  '700': 'Inter_700Bold',
  normal: 'Inter_400Regular',
  bold: 'Inter_700Bold',
};

// Matches AppText's default: typed text sits next to body copy, so it has to
// carry the same weight or the composer looks lighter than the thread above it.
const DEFAULT_WEIGHT = '500';

// Memoised the same way AppText is, and for the same reason — a composer
// re-renders its screen on every keystroke, and the flatten was running again
// on each one.
type AppTextInputProps = TextInputProps & {
  // Same meaning as AppText's prop: this field holds text the user writes, so
  // it follows the direction of what has actually been typed. The field starts
  // left-to-right while empty and turns around at the first Urdu or Arabic
  // letter, which is how a native composer behaves.
  userContent?: boolean;
};

const AppTextInput = React.forwardRef<RNTextInput, AppTextInputProps>(
  ({ style, userContent, ...props }, ref) => {
    const resolved = useMemo(() => {
      const flat = (StyleSheet.flatten(style) ?? {}) as TextStyle;
      const weight = flat.fontWeight != null ? String(flat.fontWeight) : DEFAULT_WEIGHT;
      const { fontWeight: _drop, ...rest } = flat;
      return {
        base: [rest, { fontFamily: FAMILY[weight] ?? FAMILY[DEFAULT_WEIGHT] }],
        hasOwnAlign: flat.textAlign != null,
      };
    }, [style]);

    const rtl = userContent === true && !resolved.hasOwnAlign && isRtlText(props.value);
    const composed = useMemo(
      () => (rtl ? [resolved.base, RTL_TEXT_STYLE] : resolved.base),
      [resolved, rtl],
    );

    return <RNTextInput ref={ref} {...props} style={composed} />;
  },
);
AppTextInput.displayName = 'AppTextInput';

export default React.memo(AppTextInput);
