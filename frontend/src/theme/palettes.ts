export type ThemeMode = 'light' | 'dark' | 'system';
export type ResolvedThemeMode = 'light' | 'dark';

export type PaletteCategory = 'all' | 'studio' | 'clear-white' | 'corporate' | 'tech' | 'vibrant' | 'warm' | 'minimal';

/**
 * Corner style for cards / panels / inputs — a 4-step matrix rather than a
 * binary switch, matching the radius ladder high-end dashboards expose:
 *
 *   squared       0–4px   dense manufacturing grids, print-like chrome
 *   compact         6px   tight but soft, information-dense lists
 *   standard       12px   the everyday look (previous "rounded")
 *   super-rounded  18px   airy, consumer-grade presentation
 *
 * Each step carries its own `--ui-radius-*` ladder AND the antd `borderRadius`
 * token, so one selection re-rounds both the CSS and the component layers.
 */
export type CornerStyle = 'squared' | 'compact' | 'standard' | 'super-rounded';

/** Radius ladder for one corner step. Mirrors `--ui-radius-*` in styles/erp-redesign.css. */
export interface CornerScale {
  xs: string;
  sm: string;
  md: string;
  /** Card / panel radius — the headline px value named by the step. */
  lg: string;
  xl: string;
  /** antd `borderRadius` token (px) applied to Button, Input, Select, Modal, Tag… */
  antd: number;
}

/** One entry of the Corner Style matrix shown in the customizer. */
export interface CornerStyleOption {
  id: CornerStyle;
  label: string;
  /** Range shown under the label, e.g. `0–4px`. */
  range: string;
  /** px value used by the live preview tile. */
  preview: number;
}

export interface ThemePrefs {
  mode: ThemeMode;
  paletteId: string;
  /** Corner step applied across the ERP shell. Missing in v1/v2 prefs — defaults to `standard`. */
  cornerStyle: CornerStyle;
  /** Glassmorphism (translucent + blurred surfaces) for header/sider/cards. Missing in v1 prefs — defaults to off. */
  glass: boolean;
  /** Backdrop blur strength in px, 0–24. Missing before v3 — defaults to `GLASS_BLUR.default`. */
  glassBlur: number;
  /** Alpha of the glass tint, 0.1–0.9. Missing before v3 — defaults to `GLASS_OPACITY.default`. */
  glassOpacity: number;
  /**
   * Custom accent hex that replaces the palette's four roles (derived with
   * WCAG guards by `deriveRolesFromAccent`). `null` = follow the palette.
   * Missing before v3 — defaults to `null`.
   */
  customAccent: string | null;
}

export interface PaletteRoles {
  /** Keep light canvas, surfaces and ink independent of the selected accent. */
  clearWhite?: boolean;
  primary: string;
  surface: string;
  accent: string;
  background: string;
  /** Hover shade of `accent`; derived by lightening it when omitted. */
  accentHover?: string;
  /** Set only by the 3-Color Studio Palettes. */
  studio?: StudioRoles;
}

/** One 2027 Dashboard hero card: its fill, text, chart line and off-day bars. */
export interface StudioHero {
  background: string;
  ink: string;
  line: string;
  offDay: string;
}

/** Extra colours of a 3-Color Studio Palette, replacing the shared white and slate. */
export interface StudioRoles {
  /** Text and border ink. */
  ink: string;
  /** Hovered and selected rows; a wash of `accent` when omitted. */
  highlight?: string;
  /** Badges, neutral tags and info states; `accent` or neutral when omitted. */
  badge?: string;
  heroAccent: StudioHero;
  heroContrast: StudioHero;
  /**
   * Chart colours in fixed order: actual, target, then further categories.
   * Dark and bright tones alternate so neighbouring segments stay distinct.
   */
  chart: [string, string, string, string, string];
}

export interface PaletteDef {
  id: string;
  name: string;
  tag: string;
  category: Exclude<PaletteCategory, 'all'>;
  light: PaletteRoles;
  dark: PaletteRoles;
  /** The three named colours, for the selector's dots. */
  swatch?: [string, string, string];
  /** Mode this palette is designed for; choosing the palette switches to it. */
  nativeMode?: ResolvedThemeMode;
}

const clearWhite = (id: string, name: string, accent: string, darkAccent: string): PaletteDef => ({
  id: `clear-white-${id}`,
  name: `Clear White · ${name}`,
  category: 'clear-white',
  tag: 'Light',
  nativeMode: 'light',
  swatch: ['#FFFFFF', accent, '#0F172A'],
  light: { clearWhite: true, primary: '#0F172A', surface: '#FFFFFF', background: '#F8FAFC', accent },
  dark: { primary: '#0F172A', surface: '#1E293B', background: '#020617', accent: darkAccent },
});

export const CLEAR_WHITE_PALETTES = [
  clearWhite('royal-blue', 'Royal Blue', '#1D4ED8', '#60A5FA'),
  clearWhite('emerald-green', 'Emerald Green', '#059669', '#34D399'),
  clearWhite('warm-orange', 'Warm Orange', '#D97706', '#FBBF24'),
  clearWhite('deep-indigo', 'Deep Indigo', '#4F46E5', '#A5B4FC'),
  clearWhite('crimson-rose', 'Crimson Rose', '#DC2626', '#F87171'),
  clearWhite('teal-cyan', 'Teal Cyan', '#0891B2', '#22D3EE'),
];

export const PALETTES: PaletteDef[] = [
  // ── Default: warm off-white + lime (light), charcoal + coral (dark) ──
  {
    id: 'lime-coral',
    name: 'Lime & Coral',
    tag: 'Default',
    category: 'vibrant',
    light: { primary: '#365314', surface: '#ffffff', accent: '#65a30d', accentHover: '#84cc16', background: '#f7f7f5' },
    dark: { primary: '#12161d', surface: '#171c24', accent: '#f97316', accentHover: '#fb8c3c', background: '#0e1117' },
  },
  // ── 3-Color Studio Palettes: designed for one mode, with a matching other one ──
  {
    id: 'nova-warm-glass',
    name: 'Nova Warm Glass',
    tag: 'Light',
    category: 'studio',
    swatch: ['#F8F4EA', '#1B6B50', '#FFFFFF'],
    nativeMode: 'light',
    light: {
      primary: '#20342D', surface: '#FFFFFF', accent: '#1B6B50', accentHover: '#195D47', background: '#F8F4EA',
      studio: {
        ink: '#192D26',
        heroAccent: { background: '#1B6B50', ink: '#FFFFFF', line: '#FFFFFF', offDay: '#F2C681' },
        heroContrast: { background: '#20342D', ink: '#FFFFFF', line: '#99DDC0', offDay: '#F2C681' },
        chart: ['#1B6B50', '#D99D52', '#20342D', '#78B79B', '#98613D'],
      },
    },
    dark: {
      primary: '#14251F', surface: '#1E302A', accent: '#89DBB7', background: '#101B17',
      studio: {
        ink: '#F8F4EA',
        heroAccent: { background: '#1B6B50', ink: '#FFFFFF', line: '#FFFFFF', offDay: '#F2C681' },
        heroContrast: { background: '#F8F4EA', ink: '#192D26', line: '#1B6B50', offDay: '#98613D' },
        chart: ['#89DBB7', '#F2C681', '#F8F4EA', '#48B492', '#DC9670'],
      },
    },
  },
  {
    id: 'studio-cream-electric',
    name: 'Cream · Charcoal · Electric Blue',
    tag: 'Light',
    category: 'studio',
    swatch: ['#F5EFE3', '#222222', '#2344FF'],
    nativeMode: 'light',
    light: {
      primary: '#222222', surface: '#FCFBF7', accent: '#2344FF', background: '#F5EFE3',
      studio: {
        ink: '#222222',
        heroAccent: { background: '#2344FF', ink: '#FFFFFF', line: '#FFFFFF', offDay: '#FFB020' },
        heroContrast: { background: '#222222', ink: '#FCFBF7', line: '#F5EFE3', offDay: '#FFC24B' },
        chart: ['#2344FF', '#FFB020', '#222222', '#8FA0FF', '#A8926B'],
      },
    },
    dark: {
      primary: '#1B1B1B', surface: '#222222', accent: '#8F9FFF', background: '#151515',
      studio: {
        ink: '#F5EFE3',
        heroAccent: { background: '#2344FF', ink: '#FFFFFF', line: '#FFFFFF', offDay: '#FFB020' },
        heroContrast: { background: '#F5EFE3', ink: '#222222', line: '#2344FF', offDay: '#B45309' },
        chart: ['#8F9FFF', '#FFB020', '#F5EFE3', '#4F63E6', '#A89F8C'],
      },
    },
  },
  {
    id: 'studio-ink-lava',
    name: 'Ink · Lilac · Lava Orange',
    tag: 'Dark',
    category: 'studio',
    swatch: ['#0A0910', '#C9A9FF', '#FF5B37'],
    nativeMode: 'dark',
    light: {
      primary: '#14121E', surface: '#FDFCFF', accent: '#BF2F0D', background: '#F3EEFC',
      studio: {
        ink: '#14121E',
        highlight: '#C9A9FF',
        badge: '#6B3FC0',
        heroAccent: { background: '#FF5B37', ink: '#0A0910', line: '#0A0910', offDay: '#FFFFFF' },
        heroContrast: { background: '#14121E', ink: '#F4F0FC', line: '#C9A9FF', offDay: '#FF5B37' },
        chart: ['#BF2F0D', '#9B6BF0', '#14121E', '#FF8F73', '#6B3FC0'],
      },
    },
    dark: {
      primary: '#0F0D17', surface: '#14121E', accent: '#FF5B37', background: '#0A0910',
      studio: {
        ink: '#F4F0FC',
        highlight: '#C9A9FF',
        badge: '#C9A9FF',
        heroAccent: { background: '#FF5B37', ink: '#0A0910', line: '#0A0910', offDay: '#FFFFFF' },
        heroContrast: { background: '#C9A9FF', ink: '#0A0910', line: '#0A0910', offDay: '#A3260A' },
        chart: ['#FF5B37', '#C9A9FF', '#8B5CF6', '#F4F0FC', '#FFA38A'],
      },
    },
  },
  {
    id: 'studio-butter-cobalt',
    name: 'Butter · Espresso · Cobalt',
    tag: 'Warm Light',
    category: 'studio',
    swatch: ['#FDE152', '#2B1A12', '#234BFF'],
    nativeMode: 'light',
    light: {
      primary: '#2B1A12', surface: '#FFFEFA', accent: '#234BFF', background: '#FDFBF2',
      studio: {
        ink: '#2B1A12',
        highlight: '#FDE152',
        heroAccent: { background: '#234BFF', ink: '#FFFFFF', line: '#FFFFFF', offDay: '#FFC233' },
        heroContrast: { background: '#2B1A12', ink: '#FDFBF2', line: '#FDE152', offDay: '#FDE152' },
        chart: ['#234BFF', '#F2C200', '#2B1A12', '#8FA5FF', '#B08968'],
      },
    },
    dark: {
      primary: '#20130D', surface: '#2B1A12', accent: '#93A8FF', background: '#190F0A',
      studio: {
        ink: '#FDFBF2',
        highlight: '#FDE152',
        heroAccent: { background: '#234BFF', ink: '#FFFFFF', line: '#FFFFFF', offDay: '#FFC233' },
        heroContrast: { background: '#FDE152', ink: '#2B1A12', line: '#2B1A12', offDay: '#234BFF' },
        chart: ['#93A8FF', '#FDE152', '#5B74F0', '#FDFBF2', '#B08968'],
      },
    },
  },
  {
    id: 'studio-forest-coral',
    name: 'Forest · Charcoal · Coral',
    tag: 'Warm Light',
    category: 'studio',
    swatch: ['#064E3B', '#18181B', '#F97316'],
    nativeMode: 'light',
    light: {
      primary: '#18181B', surface: '#FFFDF9', accent: '#064E3B', background: '#FAF6EF',
      studio: {
        ink: '#18181B',
        highlight: '#FBD9A5',
        badge: '#9A3412',
        heroAccent: { background: '#064E3B', ink: '#FFFFFF', line: '#FFFFFF', offDay: '#F59E0B' },
        heroContrast: { background: '#18181B', ink: '#FAF6EF', line: '#F97316', offDay: '#F59E0B' },
        chart: ['#064E3B', '#F97316', '#18181B', '#F59E0B', '#6B9E8C'],
      },
    },
    dark: {
      primary: '#0F1311', surface: '#18181B', accent: '#34D399', background: '#0E0E10',
      studio: {
        ink: '#FAF6EF',
        highlight: '#F59E0B',
        badge: '#FDBA74',
        heroAccent: { background: '#064E3B', ink: '#FFFFFF', line: '#FFFFFF', offDay: '#F59E0B' },
        heroContrast: { background: '#F97316', ink: '#0F0F11', line: '#0F0F11', offDay: '#064E3B' },
        chart: ['#34D399', '#F97316', '#E7E5E4', '#F59E0B', '#4B8B78'],
      },
    },
  },
  // ── 1. Corporate & SaaS ─────────────────────────────────────────────
  {
    id: 'indigo',
    name: 'Indigo Night',
    tag: 'UI v01',
    category: 'corporate',
    light: { primary: '#3f51b5', surface: '#f7f8fd', accent: '#4f46e5', background: '#f3f5fa' },
    dark: { primary: '#2f3a8f', surface: '#181c33', accent: '#818cf8', background: '#0d1022' },
  },
  {
    id: 'ink-violet',
    name: 'Ink & Violet',
    tag: 'UI v02',
    category: 'corporate',
    light: { primary: '#1e1b4b', surface: '#f8f7ff', accent: '#7c3aed', background: '#f1effa' },
    dark: { primary: '#18153d', surface: '#13112c', accent: '#9061f9', background: '#0c0a1d' },
  },
  {
    id: 'slate-rose',
    name: 'Slate & Rose',
    tag: 'UI v03',
    category: 'corporate',
    light: { primary: '#1e293b', surface: '#fff1f2', accent: '#e11d48', background: '#f8fafc' },
    dark: { primary: '#0f172a', surface: '#1e1b24', accent: '#fb7185', background: '#0b0f19' },
  },
  {
    id: 'stone-amber',
    name: 'Stone & Amber',
    tag: 'UI v04',
    category: 'corporate',
    light: { primary: '#292524', surface: '#fffbeb', accent: '#d97706', background: '#f5f5f4' },
    dark: { primary: '#1c1917', surface: '#1c1914', accent: '#f59e0b', background: '#0c0a09' },
  },
  {
    id: 'mineral-teal',
    name: 'Mineral Teal',
    tag: 'UI v05',
    category: 'corporate',
    light: { primary: '#134e4a', surface: '#f0fdfa', accent: '#0d9488', background: '#e6f7f5' },
    dark: { primary: '#0f3d3a', surface: '#0d1e1c', accent: '#14b8a6', background: '#071211' },
  },
  {
    id: 'cloud-indigo',
    name: 'Cloud & Indigo Soft',
    tag: 'UI v08',
    category: 'corporate',
    light: { primary: '#4338ca', surface: '#eef2ff', accent: '#6366f1', background: '#e6ebfa' },
    dark: { primary: '#312e81', surface: '#15182e', accent: '#818cf8', background: '#0b0d1a' },
  },
  {
    id: 'soft-coral',
    name: 'Soft Coral SaaS',
    tag: 'UI v11',
    category: 'corporate',
    light: { primary: '#334155', surface: '#fff1f2', accent: '#f43f5e', background: '#f1f5f9' },
    dark: { primary: '#1e293b', surface: '#20151a', accent: '#fb7185', background: '#0f172a' },
  },
  {
    id: 'signal-blue',
    name: 'Signal Blue Tech',
    tag: 'UI v29',
    category: 'corporate',
    light: { primary: '#172554', surface: '#eff6ff', accent: '#2563eb', background: '#dbeafe' },
    dark: { primary: '#0e1735', surface: '#0e1830', accent: '#3b82f6', background: '#060b19' },
  },
  {
    id: 'fintech-blurple',
    name: 'Fintech Blurple',
    tag: 'UI v31',
    category: 'corporate',
    light: { primary: '#1e1e38', surface: '#f0f1ff', accent: '#4f46e5', background: '#e6e8ff' },
    dark: { primary: '#131326', surface: '#151630', accent: '#5865f2', background: '#0a0a19' },
  },
  {
    id: 'emerald-sovereign',
    name: 'Emerald Sovereign',
    tag: 'UI v35',
    category: 'corporate',
    light: { primary: '#064e3b', surface: '#f0fdf4', accent: '#059669', background: '#ecfdf5' },
    dark: { primary: '#043629', surface: '#0a1c15', accent: '#10b981', background: '#03140e' },
  },
  {
    id: 'blue',
    name: 'Classic Blue',
    tag: 'UI v36',
    category: 'corporate',
    light: { primary: '#1d4ed8', surface: '#f5f8ff', accent: '#2563eb', background: '#f2f6fc' },
    dark: { primary: '#1e3a8a', surface: '#12182b', accent: '#60a5fa', background: '#0a0f1d' },
  },
  {
    id: 'navy',
    name: 'Navy Corporate',
    tag: 'UI v37',
    category: 'corporate',
    light: { primary: '#16325c', surface: '#f4f7fb', accent: '#205295', background: '#f0f4f9' },
    dark: { primary: '#122748', surface: '#10182a', accent: '#6ea8fe', background: '#080d18' },
  },

  // ── 2. Tech & Cyber ────────────────────────────────────────────────
  {
    id: 'obsidian-mint',
    name: 'Obsidian & Mint',
    tag: 'UI v07',
    category: 'tech',
    light: { primary: '#18181b', surface: '#f0fdf4', accent: '#059669', background: '#f4f4f5' },
    dark: { primary: '#09090b', surface: '#101915', accent: '#10b981', background: '#050907' },
  },
  {
    id: 'midnight-neon',
    name: 'Midnight Neon',
    tag: 'UI v10',
    category: 'tech',
    light: { primary: '#0f172a', surface: '#ecfeff', accent: '#0891b2', background: '#f0f9ff' },
    dark: { primary: '#020617', surface: '#0b1520', accent: '#06b6d4', background: '#030712' },
  },
  {
    id: 'arctic-frost',
    name: 'Arctic Frost',
    tag: 'UI v12',
    category: 'tech',
    light: { primary: '#0c4a6e', surface: '#f0f9ff', accent: '#0284c7', background: '#e0f2fe' },
    dark: { primary: '#082f49', surface: '#091b28', accent: '#38bdf8', background: '#04131d' },
  },
  {
    id: 'carbon-electric',
    name: 'Carbon Electric',
    tag: 'UI v16',
    category: 'tech',
    light: { primary: '#171717', surface: '#eff6ff', accent: '#2563eb', background: '#f5f5f5' },
    dark: { primary: '#0a0a0a', surface: '#0d1527', accent: '#3b82f6', background: '#040710' },
  },
  {
    id: 'ocean-deep',
    name: 'Ocean Deep',
    tag: 'UI v18',
    category: 'tech',
    light: { primary: '#082f49', surface: '#f0fdfa', accent: '#0284c7', background: '#e0f2fe' },
    dark: { primary: '#041c2c', surface: '#081a24', accent: '#38bdf8', background: '#020e14' },
  },
  {
    id: 'mood-cyan',
    name: 'Mood Mode Cyan',
    tag: 'UI v21',
    category: 'tech',
    light: { primary: '#0f172a', surface: '#ecfeff', accent: '#0891b2', background: '#e0f2fe' },
    dark: { primary: '#020617', surface: '#081923', accent: '#00e5ff', background: '#020a10' },
  },
  {
    id: 'holo-lilac',
    name: 'Holo Lilac AI',
    tag: 'UI v24',
    category: 'tech',
    light: { primary: '#2e1065', surface: '#faf5ff', accent: '#7c3aed', background: '#ede9fe' },
    dark: { primary: '#1d0a40', surface: '#150a26', accent: '#c084fc', background: '#0b0417' },
  },
  {
    id: 'plasma-teal',
    name: 'Plasma Teal',
    tag: 'UI v25',
    category: 'tech',
    light: { primary: '#042f2e', surface: '#f0fdfa', accent: '#0f766e', background: '#ccfbf1' },
    dark: { primary: '#021a19', surface: '#071a19', accent: '#2dd4bf', background: '#010c0b' },
  },

  // ── 3. Bold & Vibrant ──────────────────────────────────────────────
  {
    id: 'aurora-violet',
    name: 'Aurora Violet',
    tag: 'UI v09',
    category: 'vibrant',
    light: { primary: '#3b0764', surface: '#faf5ff', accent: '#9333ea', background: '#f3e8ff' },
    dark: { primary: '#290546', surface: '#170a24', accent: '#c084fc', background: '#0e0417' },
  },
  {
    id: 'ink-lime',
    name: 'Ink & Lime',
    tag: 'UI v14',
    category: 'vibrant',
    light: { primary: '#18181b', surface: '#f7fee7', accent: '#65a30d', background: '#f4f4f5' },
    dark: { primary: '#09090b', surface: '#141a0d', accent: '#84cc16', background: '#050803' },
  },
  {
    id: 'rose-quartz',
    name: 'Rose Quartz',
    tag: 'UI v15',
    category: 'vibrant',
    light: { primary: '#4c0519', surface: '#fdf2f8', accent: '#db2777', background: '#fce7f3' },
    dark: { primary: '#310411', surface: '#1e0813', accent: '#f472b6', background: '#12020a' },
  },
  {
    id: 'neon-lime',
    name: 'Neon Lime Pop',
    tag: 'UI v22',
    category: 'vibrant',
    light: { primary: '#09090b', surface: '#f7fee7', accent: '#4d7c0f', background: '#f4f4f5' },
    dark: { primary: '#000000', surface: '#0e1805', accent: '#a3e635', background: '#040801' },
  },
  {
    id: 'laser-magenta',
    name: 'Laser Magenta',
    tag: 'UI v23',
    category: 'vibrant',
    light: { primary: '#18181b', surface: '#fdf4ff', accent: '#c026d3', background: '#fae8ff' },
    dark: { primary: '#09090b', surface: '#1b0a1d', accent: '#d946ef', background: '#0b030d' },
  },
  {
    id: 'fiery-coral',
    name: 'Fiery Coral Ruby',
    tag: 'UI v28',
    category: 'vibrant',
    light: { primary: '#450a0a', surface: '#fff1f2', accent: '#dc2626', background: '#ffe4e6' },
    dark: { primary: '#2b0606', surface: '#200a0d', accent: '#ef4444', background: '#120204' },
  },
  {
    id: 'violet-flow',
    name: 'Violet Flow',
    tag: 'UI v32',
    category: 'vibrant',
    light: { primary: '#2e1065', surface: '#f5f3ff', accent: '#7c3aed', background: '#ede9fe' },
    dark: { primary: '#1e0843', surface: '#180e2f', accent: '#8b5cf6', background: '#0c041c' },
  },

  // ── 4. Warm & Earthy ───────────────────────────────────────────────
  {
    id: 'paper-copper',
    name: 'Paper & Copper',
    tag: 'UI v06',
    category: 'warm',
    light: { primary: '#3c2a21', surface: '#fdf8f5', accent: '#c26d38', background: '#f7f0ea' },
    dark: { primary: '#2c1e17', surface: '#1b130e', accent: '#e0854d', background: '#100a07' },
  },
  {
    id: 'quiet-olive',
    name: 'Quiet Olive',
    tag: 'UI v13',
    category: 'warm',
    light: { primary: '#283618', surface: '#f7f8f4', accent: '#606c38', background: '#edf0e8' },
    dark: { primary: '#1c2611', surface: '#14180f', accent: '#a3b18a', background: '#0b0e08' },
  },
  {
    id: 'warm-terracotta',
    name: 'Warm Terracotta',
    tag: 'UI v17',
    category: 'warm',
    light: { primary: '#431407', surface: '#fff7ed', accent: '#c2410c', background: '#ffedd5' },
    dark: { primary: '#2c0d05', surface: '#1f100a', accent: '#ea580c', background: '#120603' },
  },
  {
    id: 'soft-ember',
    name: 'Soft Ember Glow',
    tag: 'UI v20',
    category: 'warm',
    light: { primary: '#312e81', surface: '#fff7ed', accent: '#ea580c', background: '#f3f4f6' },
    dark: { primary: '#1e1b4b', surface: '#1c1522', accent: '#f97316', background: '#0d0b1a' },
  },
  {
    id: 'eco-digital',
    name: 'Eco Digital',
    tag: 'UI v26',
    category: 'warm',
    light: { primary: '#052e16', surface: '#f0fdf4', accent: '#15803d', background: '#dcfce7' },
    dark: { primary: '#021b0d', surface: '#081a10', accent: '#22c55e', background: '#010d06' },
  },
  {
    id: 'warm-mahogany',
    name: 'Warm Mahogany',
    tag: 'UI v27',
    category: 'warm',
    light: { primary: '#422006', surface: '#fefce8', accent: '#b45309', background: '#fef3c7' },
    dark: { primary: '#281303', surface: '#1c1206', accent: '#d97706', background: '#0e0802' },
  },
  {
    id: 'fig-pear',
    name: 'Fig & Pear',
    tag: 'UI v30',
    category: 'warm',
    light: { primary: '#3b1f2b', surface: '#f7fee7', accent: '#65a30d', background: '#f3f0f2' },
    dark: { primary: '#26141c', surface: '#1c1016', accent: '#84cc16', background: '#10070c' },
  },
  {
    id: 'warm-analytics',
    name: 'Warm Analytics',
    tag: 'UI v34',
    category: 'warm',
    light: { primary: '#4a2511', surface: '#fff7ed', accent: '#ea580c', background: '#ffedd5' },
    dark: { primary: '#2d160a', surface: '#1f1107', accent: '#f97316', background: '#120a04' },
  },

  // ── 5. Minimal & Monochrome ─────────────────────────────────────────
  {
    id: 'mono-pro',
    name: 'Mono Pro',
    tag: 'UI v33',
    category: 'minimal',
    light: { primary: '#09090b', surface: '#ffffff', accent: '#27272a', background: '#f4f4f5' },
    dark: { primary: '#000000', surface: '#141417', accent: '#71717a', background: '#09090b' },
  },
  {
    id: 'cloud-dancer',
    name: 'Cloud Dancer',
    tag: 'UI v19',
    category: 'minimal',
    light: { primary: '#334155', surface: '#f8fafc', accent: '#64748b', background: '#f1f5f9' },
    dark: { primary: '#1e293b', surface: '#171f2c', accent: '#94a3b8', background: '#0f172a' },
  },
  {
    id: 'graphite',
    name: 'Graphite Mono',
    tag: 'UI v38',
    category: 'minimal',
    light: { primary: '#1f2937', surface: '#f7f8f9', accent: '#374151', background: '#f3f4f6' },
    dark: { primary: '#111827', surface: '#14161a', accent: '#9ca3af', background: '#0b0c0e' },
  },
  {
    // Requested preset: a gentle, low-saturation pastel scheme. Light mode
    // leans on a powder-blue accent over near-white surfaces; dark mode is a
    // muted slate-lilac so the glass/blur layer has a soft backdrop to sample.
    id: 'soft-pastel',
    name: 'Soft Pastel',
    tag: 'UI v39',
    category: 'minimal',
    light: { primary: '#64748b', surface: '#f8fbff', accent: '#7fa6c9', background: '#eef4fa' },
    dark: { primary: '#3b4a63', surface: '#1c2433', accent: '#9db8d6', background: '#12171f' },
  },
  ...CLEAR_WHITE_PALETTES,
];

export const DEFAULT_PALETTE_ID = 'lime-coral';

/** Backdrop blur range for the Glassmorphism panel (px). */
export const GLASS_BLUR = { min: 0, max: 24, step: 1, default: 16 } as const;

/** Glass tint opacity range — the alpha channel of `--glass-tint`. */
export const GLASS_OPACITY = { min: 0.1, max: 0.9, step: 0.05, default: 0.6 } as const;

export const DEFAULT_CORNER_STYLE: CornerStyle = 'standard';

/** Radius scale per corner step, plus the antd `borderRadius` token it maps to. */
export const CORNER_RADIUS_SCALE: Record<CornerStyle, CornerScale> = {
  squared: { xs: '0px', sm: '2px', md: '3px', lg: '4px', xl: '6px', antd: 3 },
  compact: { xs: '2px', sm: '4px', md: '6px', lg: '6px', xl: '8px', antd: 6 },
  standard: { xs: '4px', sm: '6px', md: '8px', lg: '12px', xl: '16px', antd: 10 },
  'super-rounded': { xs: '8px', sm: '12px', md: '16px', lg: '18px', xl: '24px', antd: 16 },
};

/** The Corner Style matrix, in the order the customizer renders it. */
export const CORNER_STYLE_MATRIX: CornerStyleOption[] = [
  { id: 'squared', label: 'Squared', range: '0–4px', preview: 4 },
  { id: 'compact', label: 'Compact', range: '6px', preview: 6 },
  { id: 'standard', label: 'Standard', range: '12px', preview: 12 },
  { id: 'super-rounded', label: 'Super Rounded', range: '18px', preview: 18 },
];

const CORNER_STYLE_IDS: Record<string, CornerStyle> = {
  squared: 'squared',
  compact: 'compact',
  standard: 'standard',
  'super-rounded': 'super-rounded',
  // v1/v2 shipped a 2-step `rounded | squared` matrix. `rounded` (cards ~14px)
  // lands on the new `standard` step (12px), the closest match.
  rounded: 'standard',
};

/** Normalises any persisted corner value — legacy shapes included — to a valid step. */
export const migrateCornerStyle = (value: unknown): CornerStyle =>
  (typeof value === 'string' ? CORNER_STYLE_IDS[value] : undefined) ??
  DEFAULT_CORNER_STYLE;

export const clampGlassBlur = (value: unknown): number => {
  const parsed = typeof value === 'number' ? value : NaN;
  if (Number.isNaN(parsed)) return GLASS_BLUR.default;
  return Math.max(GLASS_BLUR.min, Math.min(GLASS_BLUR.max, Math.round(parsed)));
};

export const clampGlassOpacity = (value: unknown): number => {
  const parsed = typeof value === 'number' ? value : NaN;
  if (Number.isNaN(parsed)) return GLASS_OPACITY.default;
  const clamped = Math.max(
    GLASS_OPACITY.min,
    Math.min(GLASS_OPACITY.max, parsed)
  );
  return Math.round(clamped * 100) / 100;
};

export const DEFAULT_THEME_PREFS: ThemePrefs = {
  mode: 'light',
  paletteId: DEFAULT_PALETTE_ID,
  cornerStyle: DEFAULT_CORNER_STYLE,
  glass: false,
  glassBlur: GLASS_BLUR.default,
  glassOpacity: GLASS_OPACITY.default,
  customAccent: null,
};

/**
 * Curated subset shown as one-tap swatches in the Theme Customizer's
 * "Theme Color" section. These ids must exist in PALETTES — `FEATURED_PRESETS`
 * is filtered at render time so a typo degrades to fewer chips rather than
 * a crash. The full palette library stays one click away via
 * "More theme options" (Theme Studio modal).
 */
export const FEATURED_PRESET_IDS: string[] = [
  'lime-coral', // Lime & Coral (default)
  'navy', // Navy Corporate
  'emerald-sovereign', // Emerald Sovereign
  'soft-pastel', // Soft Pastel
  'blue', // Classic Blue
  'indigo', // Indigo Night
  'mineral-teal', // Mineral Teal
  'obsidian-mint', // Obsidian & Mint
  'mono-pro', // Mono Pro
];

/** The 3-Color Studio Palettes, listed first in every selector. */
export const STUDIO_PALETTES: PaletteDef[] = PALETTES.filter((p) => p.category === 'studio');

export const PALETTE_GROUPS = [
  { label: '3-Color Studio Palettes', palettes: STUDIO_PALETTES },
  { label: 'Clear White', palettes: CLEAR_WHITE_PALETTES },
  {
    label: 'More Palettes',
    palettes: FEATURED_PRESET_IDS.map(id => PALETTES.find(p => p.id === id)).filter((p): p is PaletteDef => !!p),
  },
];

/** Three dots for the selector: the named colours, or navigation, accent and canvas. */
export const paletteSwatch = (palette: PaletteDef, mode: ThemeMode): [string, string, string] => {
  if (palette.swatch) return palette.swatch;
  const roles = resolveRoles(palette, mode);
  return [roles.primary, roles.accent, roles.background];
};

export const findPalette = (paletteId: string): PaletteDef => {
  return PALETTES.find((p) => p.id === paletteId) ?? PALETTES[0];
};

export const getOsPrefersDark = (): boolean =>
  typeof window !== 'undefined' &&
  typeof window.matchMedia === 'function' &&
  window.matchMedia('(prefers-color-scheme: dark)').matches;

export const resolveThemeMode = (
  mode: ThemeMode,
  osPrefersDark: boolean = getOsPrefersDark(),
): ResolvedThemeMode => {
  if (mode === 'system') return osPrefersDark ? 'dark' : 'light';
  return mode === 'dark' ? 'dark' : 'light';
};

export const resolveRoles = (
  palette: PaletteDef,
  mode: ThemeMode,
  osPrefersDark?: boolean,
): PaletteRoles => {
  return resolveThemeMode(mode, osPrefersDark) === 'dark' ? palette.dark : palette.light;
};

export const isKnownPaletteId = (paletteId: unknown): paletteId is string => {
  return typeof paletteId === 'string' && PALETTES.some((p) => p.id === paletteId);
};
