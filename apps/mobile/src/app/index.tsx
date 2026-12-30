import { router, Stack } from 'expo-router';
import { type ReactNode, useState } from 'react';
import { ActivityIndicator, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AgentIcon } from '../components/agent-icon';
import { Button } from '../components/button';
import { confirm, showError } from '../lib/dialogs';
import { type Activity, type Chat, chatActivity, createChat, deleteChat, refreshComputer, removeComputer, useStore } from '../lib/store';
import { useTheme } from '../lib/theme';

export default function Home() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const { computers, chats, online } = useStore();
  const [refreshing, setRefreshing] = useState(false);
  const recent = Object.values(chats)
    .filter((chat) => chat.messages.length > 0)
    .sort((a, b) => b.updatedAt - a.updatedAt);

  const refresh = async () => {
    setRefreshing(true);
    const results = await Promise.allSettled(computers.map((computer) => refreshComputer(computer.id)));
    setRefreshing(false);
    results.forEach((result, index) => {
      if (result.status === 'rejected') showError(computers[index]!.name, result.reason);
    });
  };

  const askToRemove = (id: string, name: string) =>
    confirm(`Remove ${name}?`, 'Its chats are deleted from this phone.', 'Remove', () => {
      removeComputer(id)
        .then((told) => {
          if (!told) showError('Removed from this phone', 'The computer is offline. Run "phone-to-agent revoke" there too.');
        })
        .catch((error) => showError('Could not remove it', error));
    });

  const askToDelete = (chat: Chat) =>
    confirm('Delete this chat?', 'It is deleted from this phone only.', 'Delete', () => void deleteChat(chat.id));

  if (computers.length === 0) {
    return (
      <View style={styles.empty}>
        <Text style={[styles.emptyTitle, { color: theme.text }]}>Chat with the agents on your computer</Text>
        <Text style={[styles.emptyText, { color: theme.muted }]}>
          Run "phone-to-agent" on your computer, then scan the code it shows.
        </Text>
        <Button title="Pair a computer" onPress={() => router.push('/pair')} />
      </View>
    );
  }

  return (
    <ScrollView
      contentContainerStyle={[styles.list, { paddingBottom: insets.bottom + 24 }]}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={theme.muted} />}
    >
      <Stack.Screen
        options={{
          headerRight: () => (
            <Pressable accessibilityRole="button" accessibilityLabel="Pair a computer" hitSlop={12} onPress={() => router.push('/pair')}>
              <Text style={[styles.add, { color: theme.accent }]}>＋</Text>
            </Pressable>
          ),
        }}
      />
      {computers.map((computer) => (
        <View key={computer.id} style={styles.section}>
          <View style={styles.sectionHeader}>
            <View style={styles.computer}>
              <Text numberOfLines={1} style={[styles.sectionTitle, styles.computerName, { color: theme.muted }]}>{computer.name}</Text>
              <OnlineStatus online={online[computer.id]} />
            </View>
            <Pressable accessibilityRole="button" hitSlop={12} onPress={() => askToRemove(computer.id, computer.name)}>
              <Text style={{ color: theme.muted }}>Remove</Text>
            </Pressable>
          </View>
          {computer.agents.length === 0 && (
            <Text style={{ color: theme.muted }}>No agents yet. Run "phone-to-agent add" there, then pull to refresh.</Text>
          )}
          {computer.agents.map((agent) => {
            const active = recent
              .filter((chat) => chat.computerId === computer.id && chat.agentId === agent.id)
              .map(chatActivity)
              .filter((activity) => activity !== 'idle');
            const activity = active.includes('permission') ? 'permission' : (active[0] ?? 'idle');
            return (
              <Row
                key={agent.id}
                icon={<AgentIcon type={agent.type} name={agent.name} />}
                title={agent.name}
                idleText="New chat"
                activity={activity}
                count={active.length}
                onPress={() => router.push({ pathname: '/chat/[id]', params: { id: createChat(computer.id, agent) } })}
              />
            );
          })}
        </View>
      ))}
      {recent.length > 0 && (
        <View style={styles.section}>
          <Text style={[styles.sectionTitle, { color: theme.muted }]}>Recent chats</Text>
          {recent.map((chat) => {
            const agents = computers.find((computer) => computer.id === chat.computerId)?.agents;
            const type = agents?.find((agent) => agent.id === chat.agentId)?.type;
            return (
              <Row
                key={chat.id}
                icon={<AgentIcon type={type} name={chat.agentName} />}
                title={chat.messages[0]!.text}
                idleText={chat.agentName}
                activity={chatActivity(chat)}
                onPress={() => router.push({ pathname: '/chat/[id]', params: { id: chat.id } })}
                onLongPress={() => askToDelete(chat)}
              />
            );
          })}
        </View>
      )}
    </ScrollView>
  );
}

function OnlineStatus({ online }: { online: boolean | undefined }) {
  const theme = useTheme();
  const text = online === undefined ? 'Connecting…' : online ? 'Online' : 'Offline';
  return (
    <>
      <View aria-hidden style={[styles.dot, { backgroundColor: online ? theme.online : theme.border }]} />
      <Text style={[styles.status, { color: theme.muted }]}>{text}</Text>
    </>
  );
}

interface RowProps {
  icon: ReactNode;
  title: string;
  /** Shown while nothing is going on. */
  idleText: string;
  activity: Activity;
  /** Number of active chats. */
  count?: number;
  onPress: () => void;
  onLongPress?: () => void;
}

function Row({ icon, title, idleText, activity, count = 1, onPress, onLongPress }: RowProps) {
  const theme = useTheme();
  const inChats = count > 1 ? ` in ${count} chats` : '';
  const subtitle = { idle: idleText, working: `Working${inChats}…`, permission: 'Needs your permission' }[activity];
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
  empty: { flex: 1, justifyContent: 'center', padding: 32, gap: 16 },
  emptyTitle: { fontSize: 24, fontWeight: '700', textAlign: 'center' },
  emptyText: { fontSize: 16, lineHeight: 23, textAlign: 'center', marginBottom: 8 },
  list: { padding: 16, gap: 28 },
  section: { gap: 8 },
  sectionHeader: { flexDirection: 'row', justifyContent: 'space-between', gap: 12 },
  sectionTitle: { fontSize: 14, fontWeight: '600' },
  computer: { flexDirection: 'row', alignItems: 'center', gap: 6, flexShrink: 1 },
  computerName: { flexShrink: 1 },
  dot: { width: 8, height: 8, borderRadius: 4, marginLeft: 4 },
  status: { fontSize: 13 },
  row: { flexDirection: 'row', alignItems: 'center', borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10, gap: 12 },
  rowText: { flex: 1, gap: 2 },
  badge: { width: 12, height: 12, borderRadius: 6 },
  rowTitle: { fontSize: 17, fontWeight: '500' },
  add: { fontSize: 24, paddingHorizontal: 8 },
});
