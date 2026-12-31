export type FontPresetId = 'small' | 'standard' | 'large' | 'xlarge';

export interface FontPreset {
  readonly label: string;
  readonly fontSize: number;
  readonly lineHeight: number;
}

export const FONT_PRESETS: Readonly<Record<FontPresetId, FontPreset>> = {
  small: { label: '小', fontSize: 15, lineHeight: 25 },
  standard: { label: '标准', fontSize: 17, lineHeight: 29 },
  large: { label: '大', fontSize: 20, lineHeight: 34 },
  xlarge: { label: '特大', fontSize: 23, lineHeight: 39 },
};

export const THEME_VARIABLES = {
  '--ld-paper': '#f7f1e5',
  '--ld-sheet': '#fbf8f0',
  '--ld-sheet-raised': '#fffdf8',
  '--ld-ink': '#2d2b25',
  '--ld-ink-soft': '#655e51',
  '--ld-ink-muted': '#857e70',
  '--ld-ink-faint': '#948b7b',
  '--ld-green': '#446f59',
  '--ld-green-deep': '#315d49',
  '--ld-green-soft': '#e5eee3',
  '--ld-rule': '#e5dccb',
  '--ld-border': '#d9cfbc',
  '--ld-media': '#eee7d8',
  '--ld-on-accent': '#fffaf0',
  '--ld-muted-surface': '#e6dfd3',
} as const;

export function buildThemeVariables(): string {
  return Object.entries(THEME_VARIABLES)
    .map(([name, value]) => `${name}: ${value};`)
    .join(' ');
}

export function buildReaderTextStyle(
  fontSize: number,
  lineHeight: number,
  showLines: boolean,
): string {
  const textStyle = `font-size: ${fontSize}px; line-height: ${lineHeight}px;`;
  if (!showLines) {
    return textStyle;
  }
  const rule = THEME_VARIABLES['--ld-rule'];
  return `${textStyle} background-image: linear-gradient(to bottom, transparent ${lineHeight - 1}px, ${rule} ${lineHeight - 1}px, ${rule} ${lineHeight}px); background-size: 100% ${lineHeight}px; background-repeat: repeat-y;`;
}
