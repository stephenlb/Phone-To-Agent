import type { SessionInfo } from '@phone-to-agent/protocol';
import { useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useState } from 'react';
import { ActivityIndicator, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { SessionRow } from '../../components/session-row';
import { listSessions, useStore } from '../../lib/store';
import { useTheme } from '../../lib/theme';

/** Sessions that were started on the computer, to follow and continue here. */
export default function Sessions() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const { id } = useLocalSearchParams<{ id: string }>();
  const { computers } = useStore();
  const computer = computers.find((candidate) => candidate.id === id);
  const [sessions, setSessions] = useState<SessionInfo[]>();
  const [error, setError] = useState('');
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    try {
      setSessions(await listSessions(id));
      setError('');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }, [id]);
  useFocusEffect(useCallback(() => void load(), [load]));

  const refresh = async () => {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  };

  const list = (title: string, items: SessionInfo[]) =>
    items.length > 0 && (
      <View style={styles.section}>
        <Text style={[styles.sectionTitle, { color: theme.muted }]}>{title}</Text>
        {items.map((session) => (
          <SessionRow key={session.id} computerId={id} agents={computer?.agents ?? []} session={session} />
        ))}
      </View>
    );

  return (
    <ScrollView
      contentContainerStyle={[styles.list, { paddingBottom: insets.bottom + 24 }]}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={theme.muted} />}
    >
      {error !== '' && <Text accessibilityRole="alert" style={[styles.text, { color: theme.danger }]}>{error}</Text>}
      {!sessions && !error && <ActivityIndicator accessibilityLabel="Loading" color={theme.muted} />}
      {sessions?.length === 0 && (
        <Text style={[styles.text, { color: theme.muted }]}>No Claude or Codex sessions from the last two weeks.</Text>
      )}
      {sessions && list('Open now', sessions.filter((session) => session.state !== 'closed'))}
      {sessions && list('Recent', sessions.filter((session) => session.state === 'closed'))}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  list: { padding: 16, gap: 28 },
  section: { gap: 8 },
  sectionTitle: { fontSize: 14, fontWeight: '600' },
  text: { fontSize: 16, lineHeight: 23 },
});
