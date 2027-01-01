import { router, Stack, useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { Image, Platform, Pressable, RefreshControl, ScrollView, Share, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { INSTALL_COMMAND, INSTALL_COMMAND_WINDOWS } from '@phone-to-agent/protocol';
import { AgentIcon } from '../components/agent-icon';
import { Button } from '../components/button';
import { Group } from '../components/group';
import { Row } from '../components/row';
import { SessionRow } from '../components/session-row';
import { confirm, showError } from '../lib/dialogs';
import { useAddToHomeScreen } from '../lib/home-screen';
import { type ChatSummary, createChat, deleteChat, dismissNotice, recentChats, refreshComputer, removeComputer, useStore, watchSessions } from '../lib/store';
import { timeAgo, useNow } from '../lib/time';
import { column, useTheme } from '../lib/theme';

const installCommands = [
  { system: 'Mac or Linux', where: 'in a terminal', command: INSTALL_COMMAND },
  { system: 'Windows', where: 'in PowerShell', command: INSTALL_COMMAND_WINDOWS },
];
const installMessage = installCommands.map(({ system, where, command }) => `${system}, ${where}:\n${command}`).join('\n\n');
const canShare = Platform.OS !== 'web' || (typeof navigator !== 'undefined' && 'share' in navigator);

export default function Home() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const computers = useStore((state) => state.computers);
  const online = useStore((state) => state.online);
  const openSessions = useStore((state) => state.openSessions);
  const recent = useStore(recentChats);
  const now = useNow();
  useFocusEffect(useCallback(() => watchSessions(), []));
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

  if (computers.length === 0) return <Welcome />;

  return (
    <ScrollView
      contentContainerStyle={[styles.list, { paddingBottom: insets.bottom + 24 }]}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={theme.muted} />}
    >
      <Stack.Screen
        options={{
          headerRight: () => (
            <Pressable accessibilityRole="button" accessibilityLabel="Pair a computer" hitSlop={12} onPress={() => router.push('/pair')}>
              <Text style={[styles.add, { color: theme.link }]}>＋</Text>
            </Pressable>
          ),
        }}
      />
      {addToHomeScreen && <Button title="Add to home screen" secondary onPress={addToHomeScreen} />}
      {computers.map((computer) => (
        <View key={computer.id} style={styles.section}>
          <View style={styles.sectionHeader}>
            <View style={styles.computer}>
              <Text numberOfLines={1} style={[styles.computerName, { color: theme.text }]}>{computer.name}</Text>
              <OnlineStatus online={online[computer.id]} />
            </View>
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
                  onPress={() => router.push({ pathname: '/chat/[id]', params: { id: createChat(computer.id, agent) } })}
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
                  onPress={() => router.push({ pathname: '/sessions/[id]', params: { id: computer.id } })}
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
                onPress={() => router.push({ pathname: '/chat/[id]', params: { id: chat.id } })}
                onLongPress={() => askToDelete(chat)}
              />
            );
          })}
        </Group>
      )}
    </ScrollView>
  );
}

/** What to do first, while no computer is paired. */
function Welcome() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const [selected, setSelected] = useState(0);
  return (
    <ScrollView contentContainerStyle={[styles.welcome, { paddingBottom: insets.bottom + 24 }]}>
      <Image aria-hidden source={require('../../assets/icon.png')} style={styles.logo} />
      <Text accessibilityRole="header" style={[styles.welcomeTitle, { color: theme.text }]}>Your agents, in your pocket</Text>
      <Text style={[styles.text, styles.centered, { color: theme.muted }]}>
        Run this on your computer, or give it to your coding agent there. Then scan the code that it shows.
      </Text>
      <View style={[styles.install, { backgroundColor: theme.card, borderColor: theme.border }]}>
        <View accessibilityRole="tablist" style={styles.tabs}>
          {installCommands.map(({ system }, index) => (
            <Pressable
              key={system}
              accessibilityRole="tab"
              aria-selected={index === selected}
              onPress={() => setSelected(index)}
              style={[styles.tab, index === selected && { backgroundColor: theme.raised }]}
            >
              <Text style={[styles.tabText, { color: index === selected ? theme.text : theme.muted }]}>{system}</Text>
            </Pressable>
          ))}
        </View>
        <Text style={[styles.where, { color: theme.muted }]}>Paste it {installCommands[selected]!.where}</Text>
        <Text selectable style={[styles.command, { color: theme.text }]}>{installCommands[selected]!.command}</Text>
      </View>
      <View style={styles.welcomeButtons}>
        <Button title="Scan the code" onPress={() => router.push('/pair')} />
        {canShare && (
          <Button title="Send it to my computer" secondary onPress={() => void Share.share({ message: installMessage }).catch(() => {})} />
        )}
      </View>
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
  welcome: { ...column, maxWidth: 480, flexGrow: 1, justifyContent: 'center', padding: 24, gap: 16 },
  logo: { width: 96, height: 96, alignSelf: 'center' },
  welcomeTitle: { fontSize: 26, fontWeight: '700', textAlign: 'center' },
  centered: { textAlign: 'center' },
  text: { fontSize: 16, lineHeight: 23 },
  install: { borderWidth: 1, borderRadius: 18, padding: 6, marginTop: 8 },
  tabs: { flexDirection: 'row', gap: 4 },
  tab: { flex: 1, minHeight: 44, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  tabText: { fontSize: 15, fontWeight: '600' },
  where: { fontSize: 13, paddingHorizontal: 10, paddingTop: 12 },
  command: { fontFamily: Platform.select({ ios: 'Menlo', default: 'monospace' }), fontSize: 14, lineHeight: 20, padding: 10 },
  welcomeButtons: { gap: 10, marginTop: 8 },
  list: { ...column, padding: 16, gap: 32 },
  section: { gap: 10 },
  sectionHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, paddingHorizontal: 4 },
  computer: { flexDirection: 'row', alignItems: 'center', gap: 6, flexShrink: 1 },
  computerName: { fontSize: 20, fontWeight: '700', flexShrink: 1 },
  dot: { width: 8, height: 8, borderRadius: 4, marginLeft: 4 },
  status: { fontSize: 13 },
  subsection: { marginTop: 8 },
  notice: { flexDirection: 'row', alignItems: 'center', gap: 16, borderWidth: 1, borderRadius: 16, padding: 14 },
  noticeText: { flex: 1, fontSize: 15, lineHeight: 21 },
  sessions: { minHeight: 48, justifyContent: 'center', alignItems: 'center' },
  link: { fontSize: 15, fontWeight: '600' },
  add: { fontSize: 24, paddingHorizontal: 8 },
});
