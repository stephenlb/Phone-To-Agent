import { Stack, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useState } from 'react';
import { ActivityIndicator, FlatList, KeyboardAvoidingView, Platform, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ApprovalCard } from '../../components/approval-card';
import { Markdown } from '../../components/markdown';
import { type Message, sendMessage, setOpenChat, stopChat, useStore } from '../../lib/store';
import { useTheme } from '../../lib/theme';

// Approximate native header height, which the keyboard offset must include.
const HEADER = Platform.select({ ios: 44, android: 56, default: 0 });

export default function ChatScreen() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const { id } = useLocalSearchParams<{ id: string }>();
  const { chats, computers } = useStore();
  const [draft, setDraft] = useState('');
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
  const working = last?.status === 'working' ? last : undefined;
  const canSend = !working && draft.trim() !== '';

  const send = () => {
    if (!canSend) return;
    sendMessage(chat.id, draft.trim());
    setDraft('');
  };

  return (
    <KeyboardAvoidingView behavior="padding" keyboardVerticalOffset={HEADER + insets.top} style={styles.screen}>
      <Stack.Screen options={{ title: chat.agentName }} />
      {chat.messages.length === 0 ? (
        <View style={styles.screen}>
          <Text style={[styles.hint, { color: theme.muted }]}>
            {chat.agentName} on {computer?.name}. Messages are end-to-end encrypted.
          </Text>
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
          onPress={working ? () => stopChat(chat.id) : send}
          style={[styles.send, { backgroundColor: theme.accent, opacity: working || canSend ? 1 : 0.4 }]}
        >
          <Text style={[styles.sendIcon, { color: theme.onAccent }]}>{working ? '■' : '↑'}</Text>
        </Pressable>
      </View>
    </KeyboardAvoidingView>
  );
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
  spinner: { alignSelf: 'flex-start' },
  composer: { flexDirection: 'row', alignItems: 'flex-end', gap: 8, paddingHorizontal: 12, paddingTop: 8, borderTopWidth: StyleSheet.hairlineWidth },
  input: { flex: 1, minHeight: 44, maxHeight: 140, borderRadius: 22, paddingHorizontal: 16, paddingTop: 11, paddingBottom: 11, fontSize: 16 },
  send: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
  sendIcon: { fontSize: 20, fontWeight: '700' },
});
