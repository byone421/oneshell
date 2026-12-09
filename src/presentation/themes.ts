export const themes = ['light', 'dark', 'midnight', 'forest', 'violet', 'amber', 'sage', 'rose', 'clay'] as const;
export type Theme = typeof themes[number];

export function readTheme(): Theme {
  const stored = localStorage.getItem('oneshell-theme');
  return themes.find((theme) => theme === stored) ?? 'light';
}

export function isDarkTheme(theme: Theme): boolean {
  return theme === 'dark' || theme === 'midnight' || theme === 'forest';
}

export const terminalThemeOptions = ['follow-app', 'classic-light', 'classic-dark', 'dracula', 'nord', 'solarized-dark', 'monokai'] as const;
export type TerminalThemeId = typeof terminalThemeOptions[number];
type PresetTerminalThemeId = Exclude<TerminalThemeId, 'follow-app'>;

type AnsiColors = readonly [
  black: string, red: string, green: string, yellow: string, blue: string, magenta: string, cyan: string, white: string,
  brightBlack: string, brightRed: string, brightGreen: string, brightYellow: string,
  brightBlue: string, brightMagenta: string, brightCyan: string, brightWhite: string
];

function createTerminalTheme(background: string, foreground: string, cursor: string, selectionBackground: string, colors: AnsiColors) {
  const [black, red, green, yellow, blue, magenta, cyan, white, brightBlack, brightRed, brightGreen, brightYellow, brightBlue, brightMagenta, brightCyan, brightWhite] = colors;
  return { background, foreground, cursor, selectionBackground, black, red, green, yellow, blue, magenta, cyan, white, brightBlack, brightRed, brightGreen, brightYellow, brightBlue, brightMagenta, brightCyan, brightWhite };
}

const classicColors: AnsiColors = [
  '#000000', '#cd0000', '#00cd00', '#cdcd00', '#0000ee', '#cd00cd', '#00cdcd', '#e5e5e5',
  '#7f7f7f', '#ff0000', '#00ff00', '#ffff00', '#5c5cff', '#ff00ff', '#00ffff', '#ffffff'
];

const classicLight = createTerminalTheme('#ffffff', '#252629', '#475569', '#cbd5e1', classicColors);
const classicDark = createTerminalTheme('#171717', '#ececec', '#e5e5e5', '#4a4a4a', classicColors);

export function readTerminalTheme(): TerminalThemeId {
  const stored = localStorage.getItem('oneshell-terminal-theme');
  return terminalThemeOptions.find((theme) => theme === stored) ?? 'follow-app';
}

export const terminalThemes: Record<PresetTerminalThemeId, ReturnType<typeof createTerminalTheme>> = {
  'classic-light': classicLight,
  'classic-dark': classicDark,
  dracula: createTerminalTheme('#282a36', '#f8f8f2', '#f8f8f2', '#44475a', [
    '#21222c', '#ff5555', '#50fa7b', '#f1fa8c', '#bd93f9', '#ff79c6', '#8be9fd', '#f8f8f2',
    '#6272a4', '#ff6e6e', '#69ff94', '#ffffa5', '#d6acff', '#ff92df', '#a4ffff', '#ffffff'
  ]),
  nord: createTerminalTheme('#2e3440', '#d8dee9', '#88c0d0', '#434c5e', [
    '#3b4252', '#bf616a', '#a3be8c', '#ebcb8b', '#81a1c1', '#b48ead', '#88c0d0', '#e5e9f0',
    '#4c566a', '#bf616a', '#a3be8c', '#ebcb8b', '#81a1c1', '#b48ead', '#8fbcbb', '#eceff4'
  ]),
  'solarized-dark': createTerminalTheme('#002b36', '#839496', '#93a1a1', '#073642', [
    '#073642', '#dc322f', '#859900', '#b58900', '#268bd2', '#d33682', '#2aa198', '#eee8d5',
    '#002b36', '#cb4b16', '#586e75', '#657b83', '#839496', '#6c71c4', '#93a1a1', '#fdf6e3'
  ]),
  monokai: createTerminalTheme('#272822', '#f8f8f2', '#f8f8f2', '#49483e', [
    '#272822', '#f92672', '#a6e22e', '#f4bf75', '#66d9ef', '#ae81ff', '#a1efe4', '#f8f8f2',
    '#75715e', '#f92672', '#a6e22e', '#f4bf75', '#66d9ef', '#ae81ff', '#a1efe4', '#f9f8f5'
  ])
};

const applicationTerminalThemes: Record<Theme, ReturnType<typeof createTerminalTheme>> = {
  light: classicLight,
  dark: classicDark,
  midnight: createTerminalTheme('#111827', '#e5e7eb', '#7dd3fc', '#334155', classicColors),
  forest: createTerminalTheme('#14231d', '#e1eee7', '#86efac', '#315342', classicColors),
  violet: createTerminalTheme('#241f29', '#eee8f1', '#c6a9dc', '#493d52', [
    '#302638', '#d77a83', '#92b98a', '#d9b975', '#a28bc1', '#c18bb8', '#82b9ba', '#e6ddea',
    '#776a82', '#e99198', '#acd0a1', '#e8cb8d', '#b7a2d2', '#d2a1c8', '#9acccd', '#faf5fc'
  ]),
  amber: createTerminalTheme('#282118', '#f5ede0', '#e3b86a', '#51422c', [
    '#31271c', '#cf7060', '#8fb27a', '#e2b95e', '#829eb8', '#b58ca8', '#78aaa8', '#e9ddc9',
    '#766958', '#e48773', '#a6c98b', '#f0cc78', '#9bb8d0', '#c9a3bd', '#91bfbd', '#fff6e6'
  ]),
  sage: createTerminalTheme('#1b251d', '#e7eee3', '#a8c891', '#3d4b40', [
    '#263329', '#cf776b', '#86b58a', '#d8b96c', '#83a8c0', '#b392b0', '#79b7ae', '#dfe9dc',
    '#657568', '#e69282', '#a3cc9d', '#e7ca7f', '#9ac0d8', '#c5a8c2', '#92cec2', '#f5faef'
  ]),
  rose: createTerminalTheme('#281e23', '#f1e5e9', '#e3a0b4', '#49323d', [
    '#34262e', '#d77b84', '#8eb28b', '#d9b66d', '#8ea8c2', '#c184aa', '#7cb2b5', '#eadde2',
    '#776772', '#e99399', '#a6c99f', '#e8ca82', '#a7bed4', '#d39ac0', '#91c8c8', '#fff4f6'
  ]),
  clay: createTerminalTheme('#27211b', '#f1e8da', '#c19a70', '#493b2d', [
    '#30271f', '#cf7665', '#91a67b', '#d4ad62', '#829bb1', '#b18ba0', '#77a8a6', '#e7d9c6',
    '#756759', '#e38d78', '#a9bd8d', '#e6c37b', '#9db3c7', '#c59bb1', '#8fc0bd', '#fbf3e8'
  ])
};

export function resolveTerminalTheme(terminalTheme: TerminalThemeId, applicationTheme: Theme) {
  return terminalTheme === 'follow-app' ? applicationTerminalThemes[applicationTheme] : terminalThemes[terminalTheme];
}
