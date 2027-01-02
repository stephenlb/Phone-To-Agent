import { useEffect, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { useTheme } from '../lib/theme';
import type { Listening } from '../lib/voice';
import { Springy } from './motion';

const BARS = 110; // enough for the widest composer; narrower ones cut off the oldest
const STEP_MS = 70;

/** Takes the place of the text field while the user speaks. It does not show the words. */
export function VoiceRecorder({ voice, canSend, isFinishing, onCancel, onSend }: {
  voice: Listening;
  canSend: boolean;
  /** The last words are still being recognized. */
  isFinishing: boolean;
  onCancel: () => void;
  onSend: () => void;
}) {
  const theme = useTheme();
  const isReady = canSend && !isFinishing;
  return (
    <>
      <Springy
        accessibilityLabel="Cancel recording"
        disabled={isFinishing}
        hitSlop={4}
        onPress={onCancel}
        style={[styles.button, { backgroundColor: theme.raised, opacity: isFinishing ? 0.4 : 1 }]}
      >
        <Text style={[styles.cancelIcon, { color: theme.text }]}>×</Text>
      </Springy>
      <Waveform voice={voice} isMoving={!isFinishing} />
      <Springy
        accessibilityLabel="Send recording"
        disabled={!isReady}
        hitSlop={4}
        onPress={onSend}
        style={[styles.button, { backgroundColor: isReady ? theme.accent : theme.raised }]}
      >
        {isFinishing ? (
          <ActivityIndicator size="small" color={theme.muted} />
        ) : (
          <Text style={[styles.sendIcon, { color: isReady ? theme.onAccent : theme.muted }]}>↑</Text>
        )}
      </Springy>
    </>
  );
}

function Waveform({ voice, isMoving }: { voice: Listening; isMoving: boolean }) {
  const theme = useTheme();
  const [levels, setLevels] = useState<number[]>(() => new Array(BARS).fill(0));
  useEffect(() => {
    if (!isMoving) return;
    const timer = setInterval(() => setLevels((current) => [...current.slice(1), voice.level()]), STEP_MS);
    return () => clearInterval(timer);
  }, [voice, isMoving]);
  return (
    <View accessible role="img" accessibilityLabel="Recording your voice" style={styles.waveform}>
      {levels.map((level, index) => (
        <View key={index} style={[styles.bar, { height: 3 + level * 27, backgroundColor: theme.link }]} />
      ))}
    </View>
  );
}

export function MicrophoneIcon({ color }: { color: string }) {
  return (
    <View style={styles.microphone}>
      <View style={[styles.capsule, { backgroundColor: color }]} />
      <View style={[styles.holder, { borderColor: color }]} />
      <View style={[styles.stand, { backgroundColor: color }]} />
    </View>
  );
}

const styles = StyleSheet.create({
  button: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
  cancelIcon: { fontSize: 22, lineHeight: 24, fontWeight: '600' },
  sendIcon: { fontSize: 20, fontWeight: '700' },
  waveform: { flex: 1, height: 36, flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: 3, overflow: 'hidden' },
  bar: { width: 3, borderRadius: 1.5, flexShrink: 0 },
  microphone: { width: 14, height: 18, alignItems: 'center' },
  capsule: { width: 6, height: 11, borderRadius: 3 },
  holder: { position: 'absolute', top: 6, width: 12, height: 8, borderWidth: 1.5, borderTopWidth: 0, borderBottomLeftRadius: 6, borderBottomRightRadius: 6 },
  stand: { position: 'absolute', top: 14, width: 1.5, height: 4 },
});
