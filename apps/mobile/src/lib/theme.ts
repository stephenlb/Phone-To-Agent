import { useColorScheme, useWindowDimensions } from 'react-native';

// The colors of blocks.ai, in its light and dark themes.
const light = {
  background: '#f6f6f8',
  card: '#ffffff',
  /** On top of a card: pressed rows, quiet buttons, and code. */
  raised: '#eceef2',
  text: '#121117',
  muted: '#5c5a66',
  border: '#e4e3ea',
  accent: '#7448e0',
  onAccent: '#ffffff',
  /** The accent for text, which needs more contrast in the dark. */
  link: '#7448e0',
  danger: '#c12f31',
  attention: '#8a5600',
  online: '#148f47',
};

const dark: typeof light = {
  background: '#0d0c11',
  card: '#14131a',
  raised: '#25232c',
  text: '#efeef3',
  muted: '#a3a0ae',
  border: '#25232c',
  accent: '#7448e0',
  onAccent: '#ffffff',
  link: '#a587f7',
  danger: '#f06a5c',
  attention: '#ffbf6e',
  online: '#4ade80',
};

export const useTheme = () => (useColorScheme() === 'dark' ? dark : light);

/** Keeps lines readable on tablets and computers. */
export const column = { width: '100%', maxWidth: 720, alignSelf: 'center' } as const;

/** From this width on, the list stays visible next to the chat. Also on tablets, if they are wide enough. */
const WIDE = 1024;

export const useIsWide = () => useWindowDimensions().width >= WIDE;
