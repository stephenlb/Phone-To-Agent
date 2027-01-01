import { ActivityIndicator, StyleSheet, Text } from 'react-native';
import { useTheme } from '../lib/theme';
import { Springy } from './motion';

interface Props {
  title: string;
  onPress: () => void;
  busy?: boolean;
  disabled?: boolean;
  secondary?: boolean;
}

export function Button({ title, onPress, busy, disabled, secondary }: Props) {
  const theme = useTheme();
  const color = secondary ? theme.text : theme.onAccent;
  return (
    <Springy
      disabled={busy || disabled}
      onPress={onPress}
      style={[styles.button, { backgroundColor: secondary ? theme.raised : theme.accent, opacity: disabled ? 0.4 : 1 }]}
    >
      {busy ? <ActivityIndicator color={color} /> : <Text style={[styles.title, { color }]}>{title}</Text>}
    </Springy>
  );
}

const styles = StyleSheet.create({
  button: { minHeight: 50, borderRadius: 14, paddingHorizontal: 20, alignItems: 'center', justifyContent: 'center' },
  title: { fontSize: 16, fontWeight: '600' },
});
