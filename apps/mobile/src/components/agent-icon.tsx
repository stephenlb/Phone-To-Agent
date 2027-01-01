import { StyleSheet, Text, View } from 'react-native';

/** Own symbols rather than logos, which are trademarks of their makers. */
const icons: Record<string, { symbol: string; color: string }> = {
  claude: { symbol: 'C', color: '#b8552f' },
  codex: { symbol: '>_', color: '#17806a' },
  opencode: { symbol: '{ }', color: '#4b5563' },
  pi: { symbol: 'π', color: '#6d4bd0' },
  omp: { symbol: 'Ω', color: '#a8327e' },
  freebuff: { symbol: 'F', color: '#3f7d20' },
};

const customColors = ['#0b6e99', '#8a6100', '#a03a4a', '#3a5bc7', '#5f6b1c'];

/** Custom agents get the first letter of their name and a color that stays the same. */
function customIcon(name: string) {
  const sum = [...name].reduce((total, char) => total + char.codePointAt(0)!, 0);
  return { symbol: ([...name.trim()][0] ?? '?').toUpperCase(), color: customColors[sum % customColors.length]! };
}

export function AgentIcon({ type, name, large }: { type?: string; name: string; large?: boolean }) {
  const { symbol, color } = (type && icons[type]) || customIcon(name);
  return (
    <View aria-hidden style={[styles.icon, large && styles.largeIcon, { backgroundColor: color }]}>
      <Text allowFontScaling={false} style={[styles.symbol, symbol.length > 1 && styles.small, large && styles.largeSymbol]}>{symbol}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  icon: { width: 40, height: 40, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  symbol: { color: '#ffffff', fontSize: 20, fontWeight: '700' },
  small: { fontSize: 15 },
  largeIcon: { width: 72, height: 72, borderRadius: 22 },
  largeSymbol: { fontSize: 30 },
});
