import type { Approval } from '@phone-to-agent/protocol';
import { useState } from 'react';
import { Platform, ScrollView, StyleSheet, Text, View } from 'react-native';
import { showError } from '../lib/dialogs';
import { answerApproval } from '../lib/store';
import { useTheme } from '../lib/theme';
import { Button } from './button';

export function ApprovalCard({ chatId, messageId, approval }: { chatId: string; messageId: string; approval: Approval }) {
  const theme = useTheme();
  const [sending, setSending] = useState<'allow' | 'deny'>();

  const answer = async (allow: boolean) => {
    setSending(allow ? 'allow' : 'deny');
    try {
      await answerApproval(chatId, messageId, approval.id, allow);
    } catch (error) {
      showError('Could not send your answer', error);
      setSending(undefined);
    }
  };

  return (
    <View style={[styles.card, { backgroundColor: theme.card, borderColor: theme.attention }]}>
      <Text accessibilityRole="header" style={[styles.title, { color: theme.text }]}>Allow {approval.tool}?</Text>
      <ScrollView nestedScrollEnabled style={[styles.detail, { backgroundColor: theme.background }]}>
        <Text selectable style={[styles.code, { color: theme.text }]}>{approval.detail}</Text>
      </ScrollView>
      <View style={styles.buttons}>
        <View style={styles.button}>
          <Button secondary title="Deny" busy={sending === 'deny'} disabled={sending === 'allow'} onPress={() => void answer(false)} />
        </View>
        <View style={styles.button}>
          <Button title="Allow" busy={sending === 'allow'} disabled={sending === 'deny'} onPress={() => void answer(true)} />
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { borderWidth: 1, borderRadius: 18, padding: 14, gap: 12 },
  title: { fontSize: 16, fontWeight: '600' },
  detail: { maxHeight: 260, flexGrow: 0, borderRadius: 10 },
  code: { fontFamily: Platform.select({ ios: 'Menlo', default: 'monospace' }), fontSize: 13, lineHeight: 19, padding: 12 },
  buttons: { flexDirection: 'row', gap: 10 },
  button: { flex: 1 },
});
