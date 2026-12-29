import { PostCategory } from '../types';

export type ColorPalette = typeof LightColors;

// Palette locked to the Figma design kit (yOdin Social App UI Kit) 1:1.
// Light = index.css :root, Dark = index.css .dark. Brand accents mirror the kit's
// DesignSystem tokens: violet (primary), coral (accent), emerald (success),
// amber (lifestyle / warning).
// The two brand violets, declared once. Both palettes below use them, and so
// does the brand chrome that is deliberately the same in either theme — the
// create button's gradient, which was written out as ['#6C35DE', '#8B5CF6'] in
// TabNavigator and is exactly these two values by hand (finding H1).
//
// Values unchanged: the palette is locked to the Figma kit 1:1, so this names
// the hexes rather than touching them.
const VIOLET = '#6C35DE';
const VIOLET_LIGHT = '#8B5CF6';

export const LightColors = {
  primary: VIOLET,
  // Figma --secondary: the soft violet tint used for active / highlighted rows.
  primaryLight: '#EDE8F9',
  // Figma --secondary-foreground: text/icon colour sitting ON a secondary
  // (primaryLight) surface. Equals primary in light; a lighter lavender in dark.
  secondaryText: VIOLET,
  // Figma --muted: the quiet grey-violet fill behind inactive chips / pills.
  muted: '#E8E3F5',
  accent: '#FF6B6B',
  amber: '#F59E0B',
  pink: '#EC4899',
  background: '#F3F0FB',
  surface: '#FFFFFF',
  // Figma --foreground / --muted-foreground / --border.
  textPrimary: '#18132A',
  textSecondary: '#7B6FA0',
  border: '#E2DCF3',
  success: '#10B981',
  successTint: '#ECFDF5',
  notification: '#EF4444',
  tabBar: '#FFFFFF',
  tabBarActive: VIOLET,
  // Figma nav bar: inactive tabs use --muted-foreground, not a neutral grey.
  tabBarInactive: '#7B6FA0',
};

export const DarkColors: ColorPalette = {
  primary: VIOLET_LIGHT,
  primaryLight: '#2A2040',
  secondaryText: '#C4B5F7',
  muted: '#231A3A',
  accent: '#FF6B6B',
  amber: '#F59E0B',
  pink: '#F472B6',
  background: '#0F0A1E',
  surface: '#1C1530',
  textPrimary: '#F0ECF9',
  textSecondary: '#9B8FC4',
  border: '#2E2248',
  success: '#10B981',
  successTint: '#17251F',
  notification: '#EF4444',
  tabBar: '#1C1530',
  tabBarActive: VIOLET_LIGHT,
  tabBarInactive: '#9B8FC4',
};

// Per-category emoji + accent colour, mirroring the Figma DesignSystem badge
// config (news = indigo, events = coral, places = emerald, lifestyle = amber).
// Shared by the Feed filter chips, the Feed/PostDetail category badges, and the
// New Post creation chips so every category surface stays in sync.
// Brand chrome that belongs to neither palette, because it is identical in both.
// These were literals at their use sites, which is what finding H1 was about in
// an app whose whole point is that it is token-driven.
export const Brand = {
  // Dark brand violet → light brand violet. The create button keeps this
  // gradient in both themes on purpose: it is the one piece of chrome that is
  // brand-coloured rather than theme-coloured.
  createGradient: [VIOLET, VIOLET_LIGHT] as readonly [string, string],
  // The mascot's pupil. Brand violet rather than black — the `#fff` and `#000`
  // elsewhere in WanderingEye really are plain white and black, this one was
  // the only brand value in the file and had no token at all.
  eyePupil: '#1A0060',
} as const;

export const CATEGORY_META: Record<PostCategory, { emoji: string; color: string }> = {
  news: { emoji: '📰', color: '#4F46E5' },
  events: { emoji: '🎉', color: '#FF6B6B' },
  places: { emoji: '📍', color: '#10B981' },
  lifestyle: { emoji: '✨', color: '#F59E0B' },
};
