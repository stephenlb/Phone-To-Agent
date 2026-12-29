import { router, Stack } from 'expo-router';
import { useState } from 'react';
import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Button } from '../components/button';
import { confirm, showError } from '../lib/dialogs';
import { type Chat, createChat, deleteChat, refreshComputer, removeComputer, useStore } from '../lib/store';
import { useTheme } from '../lib/theme';

export default function Home() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const { computers, chats } = useStore();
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
            <Text style={[styles.sectionTitle, { color: theme.muted }]}>{computer.name}</Text>
            <Pressable accessibilityRole="button" hitSlop={12} onPress={() => askToRemove(computer.id, computer.name)}>
              <Text style={{ color: theme.muted }}>Remove</Text>
            </Pressable>
          </View>
          {computer.agents.length === 0 && (
            <Text style={{ color: theme.muted }}>No agents yet. Run "phone-to-agent add" there, then pull to refresh.</Text>
          )}
          {computer.agents.map((agent) => (
            <Row
              key={agent.id}
              title={agent.name}
              subtitle="New chat"
              onPress={() => router.push({ pathname: '/chat/[id]', params: { id: createChat(computer.id, agent) } })}
            />
          ))}
        </View>
      ))}
      {recent.length > 0 && (
        <View style={styles.section}>
          <Text style={[styles.sectionTitle, { color: theme.muted }]}>Recent chats</Text>
          {recent.map((chat) => {
            const last = chat.messages.at(-1);
            const activity = last?.approvals?.length ? 'needs your permission' : last?.status === 'working' ? 'is working…' : '';
            return (
              <Row
                key={chat.id}
                title={chat.messages[0]!.text}
                subtitle={`${chat.agentName} ${activity}`.trim()}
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

function Row(props: { title: string; subtitle: string; onPress: () => void; onLongPress?: () => void }) {
  const theme = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      onPress={props.onPress}
      onLongPress={props.onLongPress}
      style={({ pressed }) => [styles.row, { backgroundColor: theme.card, opacity: pressed ? 0.7 : 1 }]}
    >
      <Text numberOfLines={1} style={[styles.rowTitle, { color: theme.text }]}>{props.title}</Text>
      <Text numberOfLines={1} style={{ color: theme.muted }}>{props.subtitle}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  empty: { flex: 1, justifyContent: 'center', padding: 32, gap: 16 },
  emptyTitle: { fontSize: 24, fontWeight: '700', textAlign: 'center' },
  emptyText: { fontSize: 16, lineHeight: 23, textAlign: 'center', marginBottom: 8 },
  list: { padding: 16, gap: 28 },
  section: { gap: 8 },
  sectionHeader: { flexDirection: 'row', justifyContent: 'space-between' },
  sectionTitle: { fontSize: 14, fontWeight: '600' },
  row: { borderRadius: 12, paddingHorizontal: 16, paddingVertical: 12, gap: 2 },
  rowTitle: { fontSize: 17, fontWeight: '500' },
  add: { fontSize: 24, paddingHorizontal: 8 },
});
