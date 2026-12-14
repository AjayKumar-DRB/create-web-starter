import { z } from 'zod';

export const HexColorSchema = z
  .string()
  .regex(/^#[0-9a-fA-F]{6}$/, 'Color must be a 6-digit hex code like #5e6ad2')
  .transform((val) => val.toLowerCase());

export const FontFamilyKeySchema = z.enum([
  'space-grotesk',
  'inter',
  'dm-sans',
  'ibm-plex-mono',
  'jetbrains-mono',
]);

export type FontFamilyKey = z.infer<typeof FontFamilyKeySchema>;

export const ThemeColorsSchema = z.object({
  primary: HexColorSchema,
  secondary: HexColorSchema,
  accent: HexColorSchema,
  background: HexColorSchema,
  foreground: HexColorSchema,
  surface: HexColorSchema,
  card: HexColorSchema,
  border: HexColorSchema,
  muted: HexColorSchema,
  success: HexColorSchema,
  warning: HexColorSchema,
  error: HexColorSchema,
});

export type ThemeColors = z.infer<typeof ThemeColorsSchema>;

export const ThemeTypographySchema = z.object({
  primaryFont: FontFamilyKeySchema,
  secondaryFont: FontFamilyKeySchema,
  baseFontSize: z.number().min(13).max(18),
  headingScale: z.number().min(1.15).max(1.5),
  headingWeight: z.enum(['500', '600', '700']),
  bodyWeight: z.enum(['400', '500']),
  bodyLineHeight: z.number().min(1.35).max(1.8),
});

export const ThemeLayoutSchema = z.object({
  defaultRadius: z.number().int().min(0).max(16),
  buttonRadius: z.number().int().min(0).max(16),
  cardRadius: z.number().int().min(0).max(20),
  inputRadius: z.number().int().min(0).max(16),
  spacingUnit: z.number().int().min(4).max(8),
  containerWidth: z.number().int().min(960).max(1440),
  shadowPreset: z.enum(['none', 'subtle', 'elevated']),
  buttonStyle: z.enum(['solid', 'outline', 'soft']),
  inputStyle: z.enum(['bordered', 'filled']),
  cardStyle: z.enum(['bordered', 'elevated', 'flat']),
});

export const ThemePresetIdSchema = z.enum(['basis', 'slate', 'emerald', 'custom']);
export type ThemePresetId = z.infer<typeof ThemePresetIdSchema>;

export const ThemeConfigSchema = z.object({
  activePreset: ThemePresetIdSchema,
  defaultMode: z.enum(['light', 'dark', 'system']),
  light: ThemeColorsSchema,
  dark: ThemeColorsSchema,
  typography: ThemeTypographySchema,
  layout: ThemeLayoutSchema,
  updatedAt: z.string().optional(),
});

export type ThemeConfig = z.infer<typeof ThemeConfigSchema>;

export const UpdateThemeSchema = ThemeConfigSchema.omit({ updatedAt: true }).partial();
export type UpdateThemeInput = z.infer<typeof UpdateThemeSchema>;

/**
 * Basis v1.0 Default Theme Preset (decoupled standalone seed config).
 */
export const DEFAULT_THEME_CONFIG: ThemeConfig = {
  activePreset: 'basis',
  defaultMode: 'light',
  light: {
    primary: '#5e6ad2',
    secondary: '#ecebff',
    accent: '#5e6ad2',
    background: '#ffffff',
    foreground: '#101014',
    surface: '#fafafb',
    card: '#ffffff',
    border: '#e8e8ec',
    muted: '#f1f1f4',
    success: '#178a4c',
    warning: '#b7791f',
    error: '#d13438',
  },
  dark: {
    primary: '#5e6ad2',
    secondary: '#252847',
    accent: '#c7c9ff',
    background: '#15161a',
    foreground: '#ffffff',
    surface: '#1a1b20',
    card: '#1e1f25',
    border: '#2d2f39',
    muted: '#262730',
    success: '#22a35d',
    warning: '#d9962b',
    error: '#e5484d',
  },
  typography: {
    primaryFont: 'space-grotesk',
    secondaryFont: 'ibm-plex-mono',
    baseFontSize: 16,
    headingScale: 1.25,
    headingWeight: '500',
    bodyWeight: '400',
    bodyLineHeight: 1.5,
  },
  layout: {
    defaultRadius: 6,
    buttonRadius: 6,
    cardRadius: 10,
    inputRadius: 6,
    spacingUnit: 4,
    containerWidth: 1160,
    shadowPreset: 'none',
    buttonStyle: 'solid',
    inputStyle: 'bordered',
    cardStyle: 'bordered',
  },
};

export const THEME_PRESETS: Record<Exclude<ThemePresetId, 'custom'>, ThemeConfig> = {
  basis: DEFAULT_THEME_CONFIG,
  slate: {
    ...DEFAULT_THEME_CONFIG,
    activePreset: 'slate',
    light: {
      ...DEFAULT_THEME_CONFIG.light,
      primary: '#2563eb',
      secondary: '#eff6ff',
      accent: '#2563eb',
    },
    dark: {
      ...DEFAULT_THEME_CONFIG.dark,
      primary: '#3b82f6',
      secondary: '#1e293b',
      accent: '#93c5fd',
    },
    typography: {
      ...DEFAULT_THEME_CONFIG.typography,
      primaryFont: 'inter',
      secondaryFont: 'jetbrains-mono',
    },
  },
  emerald: {
    ...DEFAULT_THEME_CONFIG,
    activePreset: 'emerald',
    light: {
      ...DEFAULT_THEME_CONFIG.light,
      primary: '#0f766e',
      secondary: '#f0fdfa',
      accent: '#0f766e',
    },
    dark: {
      ...DEFAULT_THEME_CONFIG.dark,
      primary: '#14b8a6',
      secondary: '#132a27',
      accent: '#5eead4',
    },
    typography: {
      ...DEFAULT_THEME_CONFIG.typography,
      primaryFont: 'dm-sans',
      secondaryFont: 'ibm-plex-mono',
    },
    layout: {
      ...DEFAULT_THEME_CONFIG.layout,
      buttonRadius: 10,
      cardRadius: 14,
      shadowPreset: 'subtle',
    },
  },
};
