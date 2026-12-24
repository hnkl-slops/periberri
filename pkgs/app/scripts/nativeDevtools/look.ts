export const FONT_SIZE = 12;
export const ROW_HEIGHT = 20;
/** Between the text and the ends of the panel. */
export const PADDING = 16;
export const SELECTION_RADIUS = 10;

const LIGHT = {
  canvas: '#ffffff',
  bar: '#e8f7f7',
  /** The middle one of the three levels of the World tab, between `bar` and `canvas`. */
  middle: '#f4fcfc',
  rule: '#c0dcdd',
  aside: '#fef2f6',
  text: '#362a2e',
  secondary: '#615056',
  muted: '#716167',
  heading: '#362a2e',
  caption: '#716167',
  disabled: '#b8aeb1',
  /** For text and marks of what is slow. */
  slow: '#9d3a67',
  slowBar: '#e6acc1',
  slowArea: '#f8d2df',
  onSlowBar: '#571e38',
  error: '#be2132',
  changed: '#006c70',
  star: '#006c70',
  selected: '#fce6ee',
  tab: '#ffffff',
  onTab: '#362a2e',
  tabValue: '#716167',
  tabError: '#be2132',
  filter: '#fce6ee',
  onFilter: '#362a2e',
  grip: '#b8aeb1',
  timeBar: '#aadcde',
  graphLine: '#85ced1',
  graphArea: '#cfedee',
  dimLine: '#c8e9eb',
  dimArea: '#e3f4f5',
  /** Spans of a trace, by how deep they are. */
  spans: ['#d8f1f2', '#c0e7e8', '#addddf'],
};

/** Every look is given here, because the theme of the game fills in what is left open. */
export type Palette = Readonly<typeof LIGHT>;

const DARK: Palette = {
  canvas: '#110f10',
  bar: '#211c20',
  middle: '#191619',
  rule: '#5e595d',
  aside: '#23181c',
  text: '#faf6f2',
  secondary: '#d9d1d8',
  muted: '#b9a9c0',
  heading: '#dcb0bb',
  caption: '#dcb0bb',
  disabled: '#68606a',
  slow: '#fbbdcf',
  slowBar: '#f4a7c0',
  slowArea: '#763449',
  onSlowBar: '#270b17',
  error: '#ff7c7c',
  changed: '#a1dde4',
  star: '#c6c3c6',
  selected: '#572233',
  tab: '#c797a3',
  onTab: '#270b17',
  tabValue: '#270b17',
  tabError: '#270b17',
  filter: '#c797a3',
  onFilter: '#270b17',
  grip: '#c6c3c6',
  timeBar: '#937284',
  graphLine: '#c39fb2',
  graphArea: '#3e2a37',
  dimLine: '#615059',
  dimArea: '#2a1d27',
  spans: ['#352e33', '#493d45', '#5e4c58'],
};

/** The Studio names its theme in this variable when it starts a game. */
export function choosePalette(theme = process.env['PERIBERRI_STUDIO_THEME']): Palette {
  return theme === 'light' ? LIGHT : DARK;
}

/** The font of macOS goes by the first name. Other systems take the next one that they have. */
export const TEXT = {
  fontFamily: '".SF NS", "Segoe UI", system-ui',
  fontSize: FONT_SIZE,
  lineHeight: ROW_HEIGHT,
  tabularNums: true,
  nowrap: true,
};
