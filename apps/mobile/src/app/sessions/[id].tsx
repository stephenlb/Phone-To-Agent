import type { SessionInfo } from '@phone-to-agent/protocol';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useState } from 'react';
import { ActivityIndicator, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AgentIcon } from '../../components/agent-icon';
import { Row } from '../../components/row';
import { listSessions, openSession, useStore } from '../../lib/store';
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
        {items.map((session) => {
          const agent = computer?.agents.find((candidate) => candidate.id === session.agentId);
          if (!agent) return null;
          return (
            <Row
              key={session.id}
              icon={<AgentIcon type={agent.type} name={agent.name} />}
              title={session.title}
              idleText={`${session.folder} · ${timeAgo(session.updatedAt)}`}
              activeText={`${session.folder} · Working…`}
              activity={session.state === 'working' ? 'working' : 'idle'}
              onPress={() => router.push({ pathname: '/chat/[id]', params: { id: openSession(id, agent, session) } })}
            />
          );
        })}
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

function timeAgo(time: number): string {
  const minutes = Math.floor((Date.now() - time) / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.floor(hours / 24);
  return days === 1 ? 'yesterday' : `${days} days ago`;
}

const styles = StyleSheet.create({
  list: { padding: 16, gap: 28 },
  section: { gap: 8 },
  sectionTitle: { fontSize: 14, fontWeight: '600' },
  text: { fontSize: 16, lineHeight: 23 },
});
