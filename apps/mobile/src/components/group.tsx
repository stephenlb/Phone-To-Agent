import { Children, Fragment, type ReactNode } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useTheme } from '../lib/theme';

/** Rows that belong together, on one card with thin lines in between. */
export function Group({ title, children }: { title?: string; children: ReactNode }) {
  const theme = useTheme();
  const rows = Children.toArray(children);
  if (rows.length === 0) return null;
  return (
    <View style={styles.group}>
      {title && <Text accessibilityRole="header" style={[styles.title, { color: theme.muted }]}>{title}</Text>}
      <View style={[styles.card, { backgroundColor: theme.card, borderColor: theme.border }]}>
        {rows.map((row, index) => (
          <Fragment key={index}>
            {index > 0 && <View style={[styles.line, { backgroundColor: theme.border }]} />}
            {row}
          </Fragment>
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  group: { gap: 8 },
  title: { fontSize: 13, fontWeight: '600', paddingHorizontal: 4 },
  card: { borderWidth: 1, borderRadius: 16, overflow: 'hidden' },
  line: { height: StyleSheet.hairlineWidth, marginLeft: 64 },
});
