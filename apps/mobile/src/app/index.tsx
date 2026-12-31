import { router, Stack, useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { Platform, Pressable, RefreshControl, ScrollView, Share, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { INSTALL_COMMAND, INSTALL_COMMAND_WINDOWS } from '@phone-to-agent/protocol';
import { AgentIcon } from '../components/agent-icon';
import { Button } from '../components/button';
import { Row } from '../components/row';
import { SessionRow } from '../components/session-row';
import { confirm, showError } from '../lib/dialogs';
import { useAddToHomeScreen } from '../lib/home-screen';
import { type Chat, chatActivity, createChat, deleteChat, dismissNotice, refreshComputer, removeComputer, useStore, watchSessions } from '../lib/store';
import { useTheme } from '../lib/theme';

const installCommands = [
  { system: 'Mac or Linux, in a terminal', command: INSTALL_COMMAND },
  { system: 'Windows, in PowerShell', command: INSTALL_COMMAND_WINDOWS },
];
const installMessage = installCommands.map(({ system, command }) => `${system}:\n${command}`).join('\n\n');
const canShare = Platform.OS !== 'web' || (typeof navigator !== 'undefined' && 'share' in navigator);

export default function Home() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const { computers, chats, online, openSessions } = useStore();
  useFocusEffect(useCallback(() => watchSessions(), []));
  const addToHomeScreen = useAddToHomeScreen();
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
          Run this on your computer, or give it to your coding agent there:
        </Text>
        {installCommands.map(({ system, command }) => (
          <View key={system} style={styles.section}>
            <Text style={[styles.sectionTitle, { color: theme.muted }]}>{system}</Text>
            <Text selectable style={[styles.command, { color: theme.text, backgroundColor: theme.card }]}>{command}</Text>
          </View>
        ))}
        {canShare && (
          <Button title="Send it to my computer" secondary onPress={() => void Share.share({ message: installMessage }).catch(() => {})} />
        )}
        <Text style={[styles.emptyText, { color: theme.muted }]}>Then scan the code that it shows.</Text>
        <Button title="Scan the code" onPress={() => router.push('/pair')} />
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
      {addToHomeScreen && <Button title="Add to home screen" secondary onPress={addToHomeScreen} />}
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
          {computer.addedBy && (
            <View accessibilityRole="alert" style={[styles.notice, { backgroundColor: theme.card }]}>
              <Text style={[styles.noticeText, { color: theme.text }]}>Added by {computer.addedBy}. If that was not you, remove it.</Text>
              <Pressable accessibilityRole="button" hitSlop={12} onPress={() => void dismissNotice(computer.id)}>
                <Text style={[styles.sessionsText, { color: theme.accent }]}>OK</Text>
              </Pressable>
            </View>
          )}
          {computer.agents.length === 0 && (
            <Text style={{ color: theme.muted }}>No agents yet. Install one there, then pull to refresh.</Text>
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
          {Boolean(openSessions[computer.id]?.length) && (
            <Text style={[styles.sectionTitle, styles.subsection, { color: theme.muted }]}>Open on this computer</Text>
          )}
          {openSessions[computer.id]?.map((session) => (
            <SessionRow key={session.id} computerId={computer.id} agents={computer.agents} session={session} />
          ))}
          {computer.agents.some(({ type }) => type === 'claude' || type === 'codex') && (
            <Pressable
              accessibilityRole="button"
              style={styles.sessions}
              onPress={() => router.push({ pathname: '/sessions/[id]', params: { id: computer.id } })}
            >
              <Text style={[styles.sessionsText, { color: theme.accent }]}>All sessions</Text>
            </Pressable>
          )}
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
                title={chat.session?.title ?? chat.messages[0]!.text}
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

const styles = StyleSheet.create({
  empty: { flex: 1, justifyContent: 'center', padding: 32, gap: 16 },
  emptyTitle: { fontSize: 24, fontWeight: '700', textAlign: 'center' },
  emptyText: { fontSize: 16, lineHeight: 23, textAlign: 'center' },
  command: { fontFamily: Platform.select({ ios: 'Menlo', default: 'monospace' }), fontSize: 14, lineHeight: 20, borderRadius: 12, padding: 14 },
  list: { padding: 16, gap: 28 },
  section: { gap: 8 },
  sectionHeader: { flexDirection: 'row', justifyContent: 'space-between', gap: 12 },
  sectionTitle: { fontSize: 14, fontWeight: '600' },
  computer: { flexDirection: 'row', alignItems: 'center', gap: 6, flexShrink: 1 },
  computerName: { flexShrink: 1 },
  dot: { width: 8, height: 8, borderRadius: 4, marginLeft: 4 },
  status: { fontSize: 13 },
  subsection: { marginTop: 12 },
  notice: { flexDirection: 'row', alignItems: 'center', gap: 16, borderRadius: 12, padding: 14 },
  noticeText: { flex: 1, fontSize: 15, lineHeight: 21 },
  sessions: { minHeight: 44, justifyContent: 'center', alignItems: 'center' },
  sessionsText: { fontSize: 16, fontWeight: '500' },
  add: { fontSize: 24, paddingHorizontal: 8 },
});
