import type { ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import type { Activity } from '../lib/store';
import { useTheme } from '../lib/theme';
import { Dots } from './motion';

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
  /** What a tap does: open something that exists, or start something new. */
  action?: 'open' | 'new';
  /** It is open next to the list. */
  isSelected?: boolean;
  onPress: () => void;
  onLongPress?: () => void;
}

export function Row({ icon, title, idleText, activity, count = 1, activeText, action = 'open', isSelected = false, onPress, onLongPress }: RowProps) {
  const theme = useTheme();
  const inChats = count > 1 ? ` in ${count} chats` : '';
  const subtitle = { idle: idleText, working: activeText ?? `Working${inChats}`, permission: activeText ?? 'Needs your permission' }[activity];
  return (
    <Pressable
      accessibilityRole="button"
      aria-current={isSelected ? 'page' : undefined}
      onPress={onPress}
      onLongPress={onLongPress}
      style={({ pressed }) => [styles.row, (pressed || isSelected) && { backgroundColor: theme.raised }]}
    >
      {icon}
      <View style={styles.rowText}>
        <Text numberOfLines={1} style={[styles.rowTitle, { color: theme.text }]}>{title}</Text>
        <Text numberOfLines={1} style={[styles.subtitle, { color: activity === 'permission' ? theme.attention : theme.muted }]}>{subtitle}</Text>
      </View>
      {activity === 'working' && <Dots color={theme.link} />}
      {activity === 'permission' && <View aria-hidden style={[styles.badge, { backgroundColor: theme.attention }]} />}
      {activity === 'idle' && (
        <Text aria-hidden style={[styles.action, { color: action === 'new' ? theme.link : theme.muted }]}>{action === 'new' ? '+' : '›'}</Text>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', minHeight: 64, paddingHorizontal: 12, paddingVertical: 10, gap: 12 },
  rowText: { flex: 1, gap: 2 },
  rowTitle: { fontSize: 16, fontWeight: '600' },
  subtitle: { fontSize: 14 },
  badge: { width: 10, height: 10, borderRadius: 5, marginRight: 4 },
  action: { width: 20, fontSize: 22, lineHeight: 24, textAlign: 'center' },
});
