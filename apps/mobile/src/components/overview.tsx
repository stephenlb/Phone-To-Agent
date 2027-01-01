import { router, Stack, usePathname } from 'expo-router';
import { useEffect, useState } from 'react';
import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AgentIcon } from './agent-icon';
import { Button } from './button';
import { Group } from './group';
import { Row } from './row';
import { SessionRow } from './session-row';
import { confirm, showError } from '../lib/dialogs';
import { useAddToHomeScreen } from '../lib/home-screen';
import { useOpen } from '../lib/navigation';
import { type ChatSummary, checkSessions, createChat, deleteChat, dismissNotice, recentChats, refreshComputer, removeComputer, useStore } from '../lib/store';
import { timeAgo, useNow } from '../lib/time';
import { column, useTheme } from '../lib/theme';

/** The computers with their agents, and the chats. On a large screen, this is at the side of everything else. */
export function Overview({ isSidebar = false }: { isSidebar?: boolean }) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const computers = useStore((state) => state.computers);
  const online = useStore((state) => state.online);
  const openSessions = useStore((state) => state.openSessions);
  const recent = useStore(recentChats);
  const now = useNow();
  const open = useOpen();
  const pathname = usePathname();
  // When it comes into view. At the side of a large screen, that is only once.
  const isInView = isSidebar || pathname === '/';
  useEffect(() => {
    if (isInView) checkSessions();
  }, [isInView]);
  const addToHomeScreen = useAddToHomeScreen();
  const [refreshing, setRefreshing] = useState(false);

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

  const askToDelete = (chat: ChatSummary) =>
    confirm('Delete this chat?', 'It is deleted from this phone only.', 'Delete', () => void deleteChat(chat.id));

  const addButton = (
    <Pressable accessibilityRole="button" accessibilityLabel="Pair a computer" hitSlop={12} onPress={() => open('/pair')}>
      <Text style={[styles.add, { color: theme.link }]}>＋</Text>
    </Pressable>
  );

  return (
    <ScrollView
      contentContainerStyle={[styles.list, { paddingBottom: insets.bottom + 24 }, isSidebar && { paddingTop: insets.top + 12 }]}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={theme.muted} />}
    >
      {isSidebar ? (
        <View style={styles.header}>
          <Text accessibilityRole="header" style={[styles.headerTitle, { color: theme.text }]}>Agents</Text>
          {addButton}
        </View>
      ) : (
        <Stack.Screen options={{ headerRight: () => addButton }} />
      )}
      {addToHomeScreen && <Button title="Add to home screen" secondary onPress={addToHomeScreen} />}
      {computers.map((computer) => (
        <View key={computer.id} style={styles.section}>
          <View style={styles.sectionHeader}>
            <View style={styles.computer}>
              <Text numberOfLines={1} style={[styles.computerName, { color: theme.text }]}>{computer.name}</Text>
              <OnlineStatus online={online[computer.id]} />
            </View>
            {computer.canScreenshot && (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`Show the screen of ${computer.name}`}
                hitSlop={12}
                style={styles.screen}
                onPress={() => open({ pathname: '/screen/[id]', params: { id: computer.id } })}
              >
                <Text style={[styles.status, { color: theme.link }]}>Screen</Text>
              </Pressable>
            )}
            <Pressable accessibilityRole="button" hitSlop={12} onPress={() => askToRemove(computer.id, computer.name)}>
              <Text style={[styles.status, { color: theme.muted }]}>Remove</Text>
            </Pressable>
          </View>
          {computer.addedBy && (
            <View accessibilityRole="alert" style={[styles.notice, { backgroundColor: theme.card, borderColor: theme.border }]}>
              <Text style={[styles.noticeText, { color: theme.text }]}>Added by {computer.addedBy}. If that was not you, remove it.</Text>
              <Pressable accessibilityRole="button" hitSlop={12} onPress={() => void dismissNotice(computer.id)}>
                <Text style={[styles.link, { color: theme.link }]}>OK</Text>
              </Pressable>
            </View>
          )}
          {computer.agents.length === 0 && (
            <Text style={[styles.text, { color: theme.muted }]}>No agents yet. Install one there, then pull to refresh.</Text>
          )}
          <Group>
            {computer.agents.map((agent) => {
              const active = recent
                .filter((chat) => chat.computerId === computer.id && chat.agentId === agent.id)
                .map((chat) => chat.activity)
                .filter((activity) => activity !== 'idle');
              const activity = active.includes('permission') ? 'permission' : (active[0] ?? 'idle');
              return (
                <Row
                  key={agent.id}
                  icon={<AgentIcon type={agent.type} name={agent.name} />}
                  title={agent.name}
                  idleText="New chat"
                  action="new"
                  activity={activity}
                  count={active.length}
                  onPress={() => open({ pathname: '/chat/[id]', params: { id: createChat(computer.id, agent) } })}
                />
              );
            })}
          </Group>
          {computer.agents.some(({ type }) => type === 'claude' || type === 'codex') && (
            <View style={styles.subsection}>
              <Group title={openSessions[computer.id]?.length ? 'Open on this computer' : undefined}>
                {openSessions[computer.id]
                  ?.filter((session) => computer.agents.some((agent) => agent.id === session.agentId))
                  .map((session) => <SessionRow key={session.id} computerId={computer.id} agents={computer.agents} session={session} />)}
                <Pressable
                  accessibilityRole="button"
                  style={({ pressed }) => [styles.sessions, pressed && { backgroundColor: theme.raised }]}
                  onPress={() => open({ pathname: '/sessions/[id]', params: { id: computer.id } })}
                >
                  <Text style={[styles.link, { color: theme.link }]}>All sessions</Text>
                </Pressable>
              </Group>
            </View>
          )}
        </View>
      ))}
      {recent.length > 0 && (
        <Group title="Recent chats">
          {recent.map((chat) => {
            const agents = computers.find((computer) => computer.id === chat.computerId)?.agents;
            const type = agents?.find((agent) => agent.id === chat.agentId)?.type;
            return (
              <Row
                key={chat.id}
                icon={<AgentIcon type={type} name={chat.agentName} />}
                title={chat.title}
                idleText={`${chat.agentName} · ${timeAgo(chat.updatedAt, now)}`}
                activity={chat.activity}
                isSelected={isSidebar && pathname === `/chat/${chat.id}`}
                onPress={() => open({ pathname: '/chat/[id]', params: { id: chat.id } })}
                onLongPress={() => askToDelete(chat)}
              />
            );
          })}
        </Group>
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

const styles = StyleSheet.create({
  text: { fontSize: 16, lineHeight: 23 },
  list: { ...column, padding: 16, gap: 32 },
  section: { gap: 10 },
  sectionHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, paddingHorizontal: 4 },
  computer: { flexDirection: 'row', alignItems: 'center', gap: 6, flexShrink: 1 },
  screen: { marginLeft: 'auto', marginRight: 8 },
  computerName: { fontSize: 20, fontWeight: '700', flexShrink: 1 },
  dot: { width: 8, height: 8, borderRadius: 4, marginLeft: 4 },
  status: { fontSize: 13 },
  subsection: { marginTop: 8 },
  notice: { flexDirection: 'row', alignItems: 'center', gap: 16, borderWidth: 1, borderRadius: 16, padding: 14 },
  noticeText: { flex: 1, fontSize: 15, lineHeight: 21 },
  sessions: { minHeight: 48, justifyContent: 'center', alignItems: 'center' },
  link: { fontSize: 15, fontWeight: '600' },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 4 },
  headerTitle: { fontSize: 24, fontWeight: '700' },
  add: { fontSize: 24, paddingHorizontal: 8 },
});
