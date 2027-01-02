import type { QueuedMessage } from '@phone-to-agent/protocol';
import { router, Stack, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { type ComponentRef, memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, Image, KeyboardAvoidingView, Platform, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AgentIcon } from '../../components/agent-icon';
import { ApprovalCard } from '../../components/approval-card';
import { PictureRow, usePictures } from '../../components/pictures';
import { Markdown } from '../../components/markdown';
import { Appear, Dots, Springy } from '../../components/motion';
import { MicrophoneIcon, VoiceRecorder } from '../../components/voice';
import { showError } from '../../lib/dialogs';
import {
  type AttachedSession, chatActivity, interruptSession, leaveChat, type Message,
  sendMessage, setOpenChat, stopCurrent, stopMessage, typeInSession, unqueueInSession, useStore,
} from '../../lib/store';
import { column, useIsWide, useTheme } from '../../lib/theme';
import { canListen, listen, type Listening } from '../../lib/voice';

// Approximate native header height, which the keyboard offset must include.
const HEADER = Platform.select({ ios: 44, android: 56, default: 0 });

export default function ChatScreen() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const isWide = useIsWide();
  const { id } = useLocalSearchParams<{ id: string }>();
  const chat = useStore(({ chats }) => chats[id]);
  const computer = useStore(({ computers }) => computers.find((candidate) => candidate.id === chat?.computerId));
  const isOffline = useStore(({ online }) => computer !== undefined && online[computer.id] === false);
  const input = useRef<ComponentRef<typeof TextInput>>(null);
  const [draft, setDraft] = useState('');
  const [typing, setTyping] = useState(false);
  const [voice, setVoice] = useState<Listening>();
  const [isFinishing, setFinishing] = useState(false);
  const pictures = usePictures(computer?.id);
  // Only messages that arrive while the chat is on screen move into place.
  const seen = useRef<Set<string>>(null);
  if (seen.current === null) seen.current = new Set(chat?.messages.map((message) => message.id));
  useEffect(() => chat?.messages.forEach((message) => seen.current!.add(message.id)), [chat?.messages]);
  // Phones do this themselves. In a browser the field does not grow with its text.
  useLayoutEffect(() => {
    if (Platform.OS !== 'web' || !input.current) return;
    const { style, scrollHeight } = resetHeight(input.current as unknown as HTMLTextAreaElement);
    style.height = `${scrollHeight}px`;
  }, [draft, voice]); // the field is new after a recording
  useFocusEffect(
    useCallback(() => {
      setOpenChat(id);
      return () => leaveChat(id);
    }, [id]),
  );

  // Leaving the chat ends the recording.
  useFocusEffect(
    useCallback(() => () => {
      voice?.cancel();
      setVoice((current) => (current === voice ? undefined : current)); // this also runs when a recording starts
    }, [voice]),
  );

  if (!chat) return <Text style={[styles.hint, { color: theme.muted }]}>This chat no longer exists.</Text>;

  const type = computer?.agents.find((agent) => agent.id === chat.agentId)?.type;
  const isFollowing = chat.session?.isFollowing === true;
  const live = isFollowing && chat.session?.canType ? chat.session : undefined;
  const working = live ? live.state !== 'open' : chatActivity(chat) !== 'idle';
  const canSubmit = (!working || computer?.canQueue === true) && !typing && !pictures.isBusy;
  const canSend = canSubmit && (draft.trim() !== '' || pictures.ready.length > 0);
  // The list is inverted, so the latest comes first.
  const messages = [...chat.messages, ...(isFollowing ? (chat.session?.queued ?? []) : []).flatMap(showQueued)].reverse();

  const send = () => {
    if (canSend) submit(draft.trim());
  };
  const submit = (text: string) => {
    const attached = pictures.ready;
    setDraft('');
    pictures.clear();
    if (!live) return sendMessage(chat.id, text, attached);
    setTyping(true);
    typeInSession(chat.id, text, attached.length > 0 ? attached.map((picture) => picture.id) : undefined)
      .catch((error) => {
        pictures.restore(attached);
        setDraft((draft) => (draft && text ? `${text}\n\n${draft}` : draft || text)); // the user may be writing the next one
        showError('Not sent', error);
      })
      .finally(() => setTyping(false));
  };
  const record = () => {
    try {
      setVoice(listen((spoken, error) => {
        setVoice(undefined);
        addToDraft(spoken); // so that nothing is lost
        if (error) showError('Recording stopped', error);
      }));
    } catch (error) {
      showError('Could not record', error);
    }
  };
  const addToDraft = (spoken: string) => setDraft((draft) => (draft && spoken ? `${draft.trimEnd()} ${spoken}` : draft || spoken));
  const cancelRecording = () => {
    voice?.cancel();
    setVoice(undefined);
  };
  /** Sends what was said, after what was already in the text field. */
  const sendRecording = async () => {
    if (!voice || !canSubmit) return;
    setFinishing(true);
    const spoken = await voice.finish();
    setFinishing(false);
    setVoice(undefined);
    if (spoken) submit(`${draft.trim()} ${spoken}`.trim());
    else showError('Nothing to send', new Error('No words were recognized. Try again, a little closer to the microphone.'));
  };
  /** With a keyboard, Enter sends and Shift+Enter starts a new line. Phones keep Enter for new lines. */
  const sendOnEnter = (event: { nativeEvent: object; preventDefault: () => void }) => {
    const { key, shiftKey, isComposing, keyCode } = event.nativeEvent as KeyboardEvent;
    // While composing, e.g. in Japanese, Enter accepts a suggestion. Safari only tells by the code 229.
    if (key !== 'Enter' || shiftKey || isComposing || keyCode === 229) return;
    event.preventDefault();
    send();
  };
  const stop = () => {
    if (live) interruptSession(chat.id).catch((error) => showError('Could not stop the agent', error));
    else stopCurrent(chat.id);
  };
  const cancel = (messageId: string) => {
    if (!isFollowing) return stopMessage(id, messageId);
    unqueueInSession(id, messageId).catch((error) => showError('Could not remove the message', error));
  };

  return (
    <KeyboardAvoidingView behavior="padding" keyboardVerticalOffset={HEADER + insets.top} style={styles.screen}>
      <Stack.Screen options={{
          title: chat.agentName,
          headerTitle: () => (
            <View style={styles.header}>
              <Text numberOfLines={1} style={[styles.headerTitle, { color: theme.text }]}>{chat.agentName}</Text>
              {computer && (
                <Text numberOfLines={1} style={[styles.headerText, { color: theme.muted }]}>
                  {computer.name}{isOffline ? ' · Offline' : ''}
                </Text>
              )}
            </View>
          ),
          headerRight: computer?.canScreenshot
            ? () => (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`Show the screen of ${computer.name}`}
                  hitSlop={12}
                  onPress={() => router.push({ pathname: '/screen/[id]', params: { id: computer.id } })}
                >
                  <Text style={[styles.headerLink, { color: theme.link }]}>Screen</Text>
                </Pressable>
              )
            : undefined,
        }} />
      {messages.length === 0 ? (
        <View style={styles.screen}>
          {chat.session?.error ? (
            <Text accessibilityRole="alert" style={[styles.hint, { color: theme.danger }]}>{chat.session.error}</Text>
          ) : chat.session ? (
            <ActivityIndicator accessibilityLabel="Loading" color={theme.muted} style={styles.loading} />
          ) : (
            <View style={styles.start}>
              <AgentIcon large type={type} name={chat.agentName} />
              <Text style={[styles.startTitle, { color: theme.text }]}>What should {chat.agentName} do?</Text>
              <Text style={[styles.headerText, { color: theme.muted }]}>Messages are end-to-end encrypted.</Text>
            </View>
          )}
        </View>
      ) : (
        <FlatList
          inverted
          data={messages}
          keyExtractor={(message) => message.id}
          renderItem={({ item }) => (
            <Appear animate={!seen.current!.has(item.id)}>
              <Bubble chatId={id} message={item} onCancel={cancel} />
            </Appear>
          )}
          contentContainerStyle={styles.messages}
          keyboardDismissMode="interactive"
          keyboardShouldPersistTaps="handled"
        />
      )}
      {chat.session?.isFollowing && (
        <View accessibilityLiveRegion="polite" style={styles.session}>
          {(typing || chat.session.state === 'working') && <Dots color={theme.link} />}
          <Text style={[styles.sessionText, { color: theme.muted }]}>
            {describeSession(chat.session, type, computer?.canQueue)}
          </Text>
        </View>
      )}
      <View style={[styles.bottom, { paddingBottom: insets.bottom + 10 }]}>
        <PictureRow pictures={pictures} />
        <View style={[styles.composer, { backgroundColor: theme.card, borderColor: theme.border }]}>
          {voice ? (
            <VoiceRecorder voice={voice} canSend={canSubmit} isFinishing={isFinishing} onCancel={cancelRecording} onSend={sendRecording} />
          ) : (
            <>
              {computer?.canAttach && (
                <Springy
                  accessibilityLabel="Attach pictures"
                  disabled={pictures.isFull}
                  hitSlop={4}
                  onPress={pictures.pick}
                  style={[styles.send, { backgroundColor: theme.raised, opacity: pictures.isFull ? 0.4 : 1 }]}
                >
                  <Text style={[styles.attachIcon, { color: theme.text }]}>＋</Text>
                </Springy>
              )}
              <TextInput
                ref={input}
                multiline
                rows={Platform.OS === 'web' ? 1 : undefined}
                value={draft}
                onChangeText={setDraft}
                onKeyPress={Platform.OS === 'web' && isWide ? sendOnEnter : undefined}
                placeholder={`Message ${chat.agentName}`}
                placeholderTextColor={theme.muted}
                accessibilityLabel="Message"
                style={[styles.input, { color: theme.text }]}
              />
              {canListen && (
                <Springy accessibilityLabel="Record a message" disabled={typing} hitSlop={4} onPress={record} style={[styles.send, { backgroundColor: theme.raised }]}>
                  <MicrophoneIcon color={theme.text} />
                </Springy>
              )}
              {working && (
                <Springy accessibilityLabel="Stop" hitSlop={4} onPress={stop} style={[styles.send, { backgroundColor: theme.text }]}>
                  <View style={[styles.stopIcon, { backgroundColor: theme.background }]} />
                </Springy>
              )}
              {(!working || canSend) && (
                <Springy
                  accessibilityLabel={working ? 'Add to queue' : 'Send'}
                  disabled={!canSend}
                  hitSlop={4}
                  onPress={send}
                  style={[styles.send, { backgroundColor: canSend ? theme.accent : theme.raised }]}
                >
                  <Text style={[styles.sendIcon, { color: canSend ? theme.onAccent : theme.muted }]}>↑</Text>
                </Springy>
              )}
            </>
          )}
        </View>
      </View>
    </KeyboardAvoidingView>
  );
}

function resetHeight(field: HTMLTextAreaElement): HTMLTextAreaElement {
  field.style.height = 'auto';
  return field;
}

function describeSession({ state, canType }: AttachedSession, type: string | undefined, canQueue: boolean | undefined): string {
  if (state === 'closed') return 'Started on your computer. Send a message to continue it.';
  if (canType) {
    if (state === 'waiting') return 'It asks something in the terminal. Answer it there, or stop it here.';
    if (state === 'working') return `Working in the terminal on your computer.${canQueue ? ' New messages wait until it is done.' : ''}`;
    return 'Connected to the terminal on your computer. Your messages go straight into it.';
  }
  const now = { working: 'Working', waiting: 'Asks something', open: 'Open' }[state];
  const advice = type === 'claude' ? ' To write into the original, restart it there once: claude --continue' : '';
  return `${now} on your computer, and shown live here. If you send a message, it continues in a copy, and the original stays as it is.${advice}`;
}

/** Messages that wait for a terminal look like those that wait in a chat. */
function showQueued({ id, text, error }: QueuedMessage): Message[] {
  return [
    { id: `question-${id}`, role: 'user', text, tools: [], status: 'done' },
    { id, role: 'agent', text: '', tools: [], status: 'working', isQueued: true, error },
  ];
}

const Bubble = memo(function Bubble({ chatId, message, onCancel }: { chatId: string; message: Message; onCancel: (messageId: string) => void }) {
  const theme = useTheme();
  if (message.role === 'user') {
    return (
      <View style={[styles.question, { backgroundColor: theme.accent }]}>
        {message.pictures && (
          <View style={styles.pictures}>
            {message.pictures.map((uri, index) => (
              <Image key={index} accessibilityLabel="Attached picture" source={{ uri }} style={styles.picture} />
            ))}
          </View>
        )}
        {message.text !== '' && <Text selectable style={[styles.questionText, { color: theme.onAccent }]}>{message.text}</Text>}
      </View>
    );
  }
  if (message.isQueued) {
    return (
      <View style={styles.queued}>
        <Text accessibilityRole={message.error ? 'alert' : undefined} style={[styles.queuedText, { color: message.error ? theme.danger : theme.muted }]}>
          {message.error ? `Not delivered. ${message.error}` : 'Queued'}
        </Text>
        <Pressable accessibilityRole="button" accessibilityLabel={message.error ? 'Remove message' : 'Cancel queued message'} hitSlop={12} onPress={() => onCancel(message.id)}>
          <Text style={[styles.queuedText, styles.stepName, { color: theme.link }]}>{message.error ? 'Remove' : 'Cancel'}</Text>
        </Pressable>
      </View>
    );
  }
  return (
    <View style={styles.answer}>
      {message.tools.length > 0 && <Steps tools={message.tools} />}
      {message.text !== '' && <Markdown text={message.text} />}
      {message.approvals?.map((approval) => (
        <ApprovalCard key={approval.id} chatId={chatId} messageId={message.id} approval={approval} />
      ))}
      {message.status === 'working' && !message.approvals?.length && <Dots color={theme.muted} />}
      {message.error && <Text accessibilityRole="alert" selectable style={{ color: theme.danger }}>{message.error}</Text>}
    </View>
  );
});

const SHOWN_STEPS = 3;

/** What the agent did. Only the latest steps, so that they do not push the answer away. */
function Steps({ tools }: { tools: Message['tools'] }) {
  const theme = useTheme();
  const [isOpen, setOpen] = useState(false);
  const hidden = tools.length - SHOWN_STEPS;
  const canHide = hidden > 1; // one line for one line would save nothing
  const first = canHide && !isOpen ? hidden : 0;
  return (
    <View style={[styles.steps, { borderColor: theme.border }]}>
      {canHide && (
        <Pressable accessibilityRole="button" aria-expanded={isOpen} hitSlop={10} onPress={() => setOpen(!isOpen)}>
          <Text style={[styles.step, styles.stepName, { color: theme.link }]}>{isOpen ? 'Show fewer steps' : `${hidden} earlier steps`}</Text>
        </Pressable>
      )}
      {tools.slice(first).map((tool, index) => (
        <Text key={first + index} numberOfLines={isOpen ? 2 : 1} style={[styles.step, { color: theme.muted }]}>
          <Text style={styles.stepName}>{tool.name}</Text>
          {tool.detail ? `  ${tool.detail}` : ''}
        </Text>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  hint: { padding: 24, fontSize: 15, lineHeight: 22, textAlign: 'center' },
  messages: { ...column, padding: 16, gap: 20 },
  question: { alignSelf: 'flex-end', maxWidth: '85%', borderRadius: 20, borderBottomRightRadius: 6, paddingHorizontal: 14, paddingVertical: 10 },
  questionText: { fontSize: 16, lineHeight: 22 },
  pictures: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginVertical: 4 },
  picture: { width: 96, height: 96, borderRadius: 10 },
  answer: { gap: 10 },
  queued: { alignSelf: 'flex-end', maxWidth: '85%', flexDirection: 'row', gap: 12, marginTop: -12 },
  queuedText: { flexShrink: 1, fontSize: 13, lineHeight: 18 },
  steps: { gap: 4, borderLeftWidth: 2, paddingLeft: 10 },
  step: { fontSize: 13, lineHeight: 18 },
  stepName: { fontWeight: '600' },
  header: { flexShrink: 1 },
  headerTitle: { fontSize: 17, fontWeight: '700', textAlign: Platform.select({ ios: 'center', default: 'left' }) },
  headerText: { fontSize: 13, textAlign: Platform.select({ ios: 'center', default: 'left' }) },
  headerLink: { fontSize: 15, fontWeight: '600', paddingHorizontal: 8 },
  start: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24, gap: 12 },
  startTitle: { fontSize: 22, fontWeight: '700', textAlign: 'center' },
  loading: { padding: 24 },
  session: { ...column, flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 20, paddingVertical: 8 },
  sessionText: { flex: 1, fontSize: 13, lineHeight: 18 },
  bottom: { ...column, paddingHorizontal: 12, paddingTop: 6 },
  composer: { flexDirection: 'row', alignItems: 'flex-end', gap: 8, borderWidth: 1, borderRadius: 25, padding: 6 },
  input: { flex: 1, minHeight: 36, maxHeight: 140, paddingHorizontal: 12, paddingTop: 7, paddingBottom: 7, fontSize: 16, lineHeight: 22, ...Platform.select({ web: { outlineStyle: 'none' as 'solid' } }) },
  send: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
  stopIcon: { width: 12, height: 12, borderRadius: 3 },
  attachIcon: { fontSize: 18, fontWeight: '600' },
  sendIcon: { fontSize: 20, fontWeight: '700' },
});
