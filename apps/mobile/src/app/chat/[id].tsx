import { Stack, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useState } from 'react';
import { ActivityIndicator, FlatList, KeyboardAvoidingView, Platform, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ApprovalCard } from '../../components/approval-card';
import { Markdown } from '../../components/markdown';
import { showError } from '../../lib/dialogs';
import { type AttachedSession, interruptSession, type Message, sendMessage, setOpenChat, stopChat, typeInSession, useStore } from '../../lib/store';
import { useTheme } from '../../lib/theme';

// Approximate native header height, which the keyboard offset must include.
const HEADER = Platform.select({ ios: 44, android: 56, default: 0 });

export default function ChatScreen() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const { id } = useLocalSearchParams<{ id: string }>();
  const { chats, computers } = useStore();
  const [draft, setDraft] = useState('');
  const [typing, setTyping] = useState(false);
  const chat = chats[id];
  useFocusEffect(
    useCallback(() => {
      setOpenChat(id);
      return () => setOpenChat(undefined);
    }, [id]),
  );

  if (!chat) return <Text style={[styles.hint, { color: theme.muted }]}>This chat no longer exists.</Text>;

  const computer = computers.find((candidate) => candidate.id === chat.computerId);
  const last = chat.messages.at(-1);
  const live = chat.session?.isFollowing && chat.session.canType ? chat.session : undefined;
  const working = live ? live.state !== 'open' : last?.status === 'working';
  const canSend = !working && !typing && draft.trim() !== '';

  const send = () => {
    if (!canSend) return;
    const text = draft.trim();
    setDraft('');
    if (!live) return sendMessage(chat.id, text);
    setTyping(true);
    typeInSession(chat.id, text)
      .catch((error) => {
        setDraft(text);
        showError('Not sent', error);
      })
      .finally(() => setTyping(false));
  };
  const stop = () => {
    if (live) interruptSession(chat.id).catch((error) => showError('Could not stop the agent', error));
    else stopChat(chat.id);
  };

  return (
    <KeyboardAvoidingView behavior="padding" keyboardVerticalOffset={HEADER + insets.top} style={styles.screen}>
      <Stack.Screen options={{ title: chat.agentName }} />
      {chat.messages.length === 0 ? (
        <View style={styles.screen}>
          {chat.session?.error ? (
            <Text accessibilityRole="alert" style={[styles.hint, { color: theme.danger }]}>{chat.session.error}</Text>
          ) : chat.session ? (
            <ActivityIndicator accessibilityLabel="Loading" color={theme.muted} style={styles.loading} />
          ) : (
            <Text style={[styles.hint, { color: theme.muted }]}>
              {chat.agentName} on {computer?.name}. Messages are end-to-end encrypted.
            </Text>
          )}
        </View>
      ) : (
        <FlatList
          inverted
          data={[...chat.messages].reverse()}
          keyExtractor={(message) => message.id}
          renderItem={({ item }) => <Bubble chatId={chat.id} message={item} />}
          contentContainerStyle={styles.messages}
          keyboardDismissMode="interactive"
          keyboardShouldPersistTaps="handled"
        />
      )}
      {chat.session?.isFollowing && (
        <View accessibilityLiveRegion="polite" style={[styles.session, { borderColor: theme.border }]}>
          {(typing || chat.session.state === 'working') && <ActivityIndicator size="small" color={theme.accent} />}
          <Text style={[styles.sessionText, { color: theme.muted }]}>
            {describeSession(chat.session, computer?.agents.find((agent) => agent.id === chat.agentId)?.type)}
          </Text>
        </View>
      )}
      <View style={[styles.composer, { borderColor: theme.border, paddingBottom: insets.bottom + 8 }]}>
        <TextInput
          multiline
          value={draft}
          onChangeText={setDraft}
          placeholder="Message"
          placeholderTextColor={theme.muted}
          accessibilityLabel="Message"
          style={[styles.input, { color: theme.text, backgroundColor: theme.card }]}
        />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={working ? 'Stop' : 'Send'}
          disabled={!working && !canSend}
          onPress={working ? stop : send}
          style={[styles.send, { backgroundColor: theme.accent, opacity: working || canSend ? 1 : 0.4 }]}
        >
          <Text style={[styles.sendIcon, { color: theme.onAccent }]}>{working ? '■' : '↑'}</Text>
        </Pressable>
      </View>
    </KeyboardAvoidingView>
  );
}

function describeSession({ state, canType }: AttachedSession, type: string | undefined): string {
  if (state === 'closed') return 'Started on your computer. Send a message to continue it.';
  if (canType) {
    if (state === 'waiting') return 'It asks something in the terminal. Answer it there, or stop it here.';
    return `${state === 'working' ? 'Working in' : 'Connected to'} the terminal on your computer. Your messages go straight into it.`;
  }
  const now = { working: 'Working', waiting: 'Asks something', open: 'Open' }[state];
  const advice = type === 'claude' ? ' To write into the original, restart it there once: claude --continue' : '';
  return `${now} on your computer, and shown live here. If you send a message, it continues in a copy, and the original stays as it is.${advice}`;
}

function Bubble({ chatId, message }: { chatId: string; message: Message }) {
  const theme = useTheme();
  if (message.role === 'user') {
    return (
      <View style={[styles.question, { backgroundColor: theme.accent }]}>
        <Text selectable style={[styles.questionText, { color: theme.onAccent }]}>{message.text}</Text>
      </View>
    );
  }
  return (
    <View style={styles.answer}>
      {message.tools.map((tool, index) => (
        <Text key={index} numberOfLines={2} style={[styles.tool, { color: theme.muted, borderColor: theme.border }]}>
          {tool.name}
          {tool.detail ? `  ${tool.detail}` : ''}
        </Text>
      ))}
      {message.text !== '' && <Markdown text={message.text} />}
      {message.approvals?.map((approval) => (
        <ApprovalCard key={approval.id} chatId={chatId} messageId={message.id} approval={approval} />
      ))}
      {message.status === 'working' && !message.approvals?.length && <ActivityIndicator accessibilityLabel="Working" color={theme.muted} style={styles.spinner} />}
      {message.error && <Text accessibilityRole="alert" selectable style={{ color: theme.danger }}>{message.error}</Text>}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  hint: { padding: 24, fontSize: 15, lineHeight: 22, textAlign: 'center' },
  messages: { padding: 16, gap: 18 },
  question: { alignSelf: 'flex-end', maxWidth: '85%', borderRadius: 18, paddingHorizontal: 14, paddingVertical: 9 },
  questionText: { fontSize: 16, lineHeight: 22 },
  answer: { gap: 8 },
  tool: { fontSize: 13, borderLeftWidth: 2, paddingLeft: 8 },
  loading: { padding: 24 },
  session: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 16, paddingVertical: 10, borderTopWidth: StyleSheet.hairlineWidth },
  sessionText: { flex: 1, fontSize: 13, lineHeight: 18 },
  spinner: { alignSelf: 'flex-start' },
  composer: { flexDirection: 'row', alignItems: 'flex-end', gap: 8, paddingHorizontal: 12, paddingTop: 8, borderTopWidth: StyleSheet.hairlineWidth },
  input: { flex: 1, minHeight: 44, maxHeight: 140, borderRadius: 22, paddingHorizontal: 16, paddingTop: 11, paddingBottom: 11, fontSize: 16 },
  send: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
  sendIcon: { fontSize: 20, fontWeight: '700' },
});
