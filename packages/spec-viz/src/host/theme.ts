import type { LtgThemeVariable, ThemeMode, ThemeOverrides } from '../index.js';

export const themeRootClass = 'ltg-root';
export const themeAttribute = 'data-ltg-theme';

export const themeVariables = [
  '--ltg-bg',
  '--ltg-surface',
  '--ltg-surface-raised',
  '--ltg-border',
  '--ltg-text',
  '--ltg-text-muted',
  '--ltg-accent',
  '--ltg-focus-ring',
  '--ltg-status-pending',
  '--ltg-status-active',
  '--ltg-status-blocked',
  '--ltg-status-done',
  '--ltg-status-failed',
  '--ltg-edge',
  '--ltg-shadow',
  '--ltg-font-family',
  '--ltg-font-mono',
  '--ltg-radius-sm',
  '--ltg-radius-md',
  '--ltg-space-1',
  '--ltg-space-2',
  '--ltg-space-3',
  '--ltg-transition'
] as const satisfies readonly LtgThemeVariable[];

export type ThemeVariableName = (typeof themeVariables)[number];

const sharedVariables = {
  '--ltg-status-pending': '#7a7f8a',
  '--ltg-status-active': '#2f6feb',
  '--ltg-status-blocked': '#c69026',
  '--ltg-status-done': '#2e9e5b',
  '--ltg-status-failed': '#d64545',
  '--ltg-font-family': 'system-ui, sans-serif',
  '--ltg-font-mono': 'ui-monospace, monospace',
  '--ltg-radius-sm': '4px',
  '--ltg-radius-md': '8px',
  '--ltg-space-1': '4px',
  '--ltg-space-2': '8px',
  '--ltg-space-3': '16px',
  '--ltg-transition': '120ms ease'
} as const;

export const darkThemeVariables: Readonly<Record<ThemeVariableName, string>> = {
  ...sharedVariables,
  '--ltg-bg': '#15171c',
  '--ltg-surface': '#1d2027',
  '--ltg-surface-raised': '#252932',
  '--ltg-border': '#363b47',
  '--ltg-text': '#e6e8ec',
  '--ltg-text-muted': '#9aa1ad',
  '--ltg-accent': '#6ea8ff',
  '--ltg-focus-ring': '#8ab4ff',
  '--ltg-edge': '#5a6170',
  '--ltg-shadow': '0 4px 16px rgba(0, 0, 0, 0.45)'
};

export const lightThemeVariables: Readonly<Record<ThemeVariableName, string>> = {
  ...sharedVariables,
  '--ltg-bg': '#f6f7f9',
  '--ltg-surface': '#ffffff',
  '--ltg-surface-raised': '#eef0f4',
  '--ltg-border': '#d4d8e0',
  '--ltg-text': '#1c2028',
  '--ltg-text-muted': '#5c6370',
  '--ltg-accent': '#1f5fd6',
  '--ltg-focus-ring': '#2f6feb',
  '--ltg-edge': '#8a91a0',
  '--ltg-shadow': '0 4px 16px rgba(0, 0, 0, 0.12)'
};

export function resolveThemeMode(mode: ThemeMode, prefersDark = false): 'dark' | 'light' {
  if (mode === 'system') {
    return prefersDark ? 'dark' : 'light';
  }
  return mode;
}

export function resolveThemeVariables(
  mode: ThemeMode,
  overrides: ThemeOverrides = {},
  prefersDark = false
): Readonly<Record<ThemeVariableName, string>> {
  const base = resolveThemeMode(mode, prefersDark) === 'dark' ? darkThemeVariables : lightThemeVariables;
  const variables = { ...base };
  for (const [name, value] of Object.entries(overrides.variables ?? {})) {
    if (typeof value === 'string' && (themeVariables as readonly string[]).includes(name)) {
      variables[name as ThemeVariableName] = value;
    }
  }
  return variables;
}

export function createThemeStyle(
  mode: ThemeMode,
  overrides: ThemeOverrides = {},
  prefersDark = false
): Readonly<Record<LtgThemeVariable, string>> {
  const style: Record<string, string> = {};
  for (const [name, value] of Object.entries(resolveThemeVariables(mode, overrides, prefersDark))) {
    style[name] = value;
  }
  return style as Readonly<Record<LtgThemeVariable, string>>;
}

export function applyTheme(
  element: Pick<HTMLElement, 'setAttribute' | 'style'>,
  mode: ThemeMode,
  overrides: ThemeOverrides = {},
  prefersDark = false
): void {
  element.setAttribute(themeAttribute, mode);
  for (const [name, value] of Object.entries(createThemeStyle(mode, overrides, prefersDark))) {
    element.style.setProperty(name, value);
  }
}
