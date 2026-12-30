import { useColorScheme } from 'react-native';

const light = {
  background: '#ffffff',
  card: '#f2f3f5',
  text: '#15171a',
  muted: '#62676f',
  border: '#dcdfe4',
  accent: '#0a66d8',
  onAccent: '#ffffff',
  danger: '#c02626',
  attention: '#a35a00',
  online: '#1f8a4c',
};

const dark: typeof light = {
  background: '#0e1013',
  card: '#1b1e23',
  text: '#eceef1',
  muted: '#9aa1ab',
  border: '#2c3038',
  accent: '#3b8cf5',
  onAccent: '#ffffff',
  danger: '#ff7070',
  attention: '#f0a030',
  online: '#4cc27d',
};

export const useTheme = () => (useColorScheme() === 'dark' ? dark : light);
