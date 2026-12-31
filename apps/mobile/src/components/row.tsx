import type { ReactNode } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import type { Activity } from '../lib/store';
import { useTheme } from '../lib/theme';

interface RowProps {
  icon: ReactNode;
  title: string;
  /** Shown while nothing is going on. */
  idleText: string;
  activity: Activity;
  /** Number of active chats. */
  count?: number;
  /** Shown while it is active, instead of the usual text. */
  activeText?: string;
  onPress: () => void;
  onLongPress?: () => void;
}

export function Row({ icon, title, idleText, activity, count = 1, activeText, onPress, onLongPress }: RowProps) {
  const theme = useTheme();
  const inChats = count > 1 ? ` in ${count} chats` : '';
  const subtitle = { idle: idleText, working: activeText ?? `Working${inChats}…`, permission: activeText ?? 'Needs your permission' }[activity];
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      onLongPress={onLongPress}
      style={({ pressed }) => [styles.row, { backgroundColor: theme.card, opacity: pressed ? 0.7 : 1 }]}
    >
      {icon}
      <View style={styles.rowText}>
        <Text numberOfLines={1} style={[styles.rowTitle, { color: theme.text }]}>{title}</Text>
        <Text numberOfLines={1} style={{ color: activity === 'permission' ? theme.attention : theme.muted }}>{subtitle}</Text>
      </View>
      {activity === 'working' && <ActivityIndicator size="small" color={theme.accent} />}
      {activity === 'permission' && <View aria-hidden style={[styles.badge, { backgroundColor: theme.attention }]} />}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10, gap: 12 },
  rowText: { flex: 1, gap: 2 },
  rowTitle: { fontSize: 17, fontWeight: '500' },
  badge: { width: 12, height: 12, borderRadius: 6 },
});
