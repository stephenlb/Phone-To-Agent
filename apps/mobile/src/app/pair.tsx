import { CameraView, useCameraPermissions } from 'expo-camera';
import { router } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Button } from '../components/button';
import { decodePairingCode } from '@phone-to-agent/protocol';
import { forgetLinkedCode, getLinkedCode } from '../lib/pairing-link';
import '../lib/scanner';
import { pairComputer } from '../lib/store';
import { column, useTheme } from '../lib/theme';

export default function Pair() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const [permission, requestPermission] = useCameraPermissions();
  const [code, setCode] = useState('');
  const [linked, setLinked] = useState(getLinkedCode);
  useEffect(() => forgetLinkedCode, []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // The camera reports the same code many times; try each one once.
  const lastTried = useRef('');
  const running = useRef(false);

  const pair = async (value: string) => {
    if (running.current) return;
    running.current = true;
    lastTried.current = value;
    setBusy(true);
    setError('');
    try {
      await pairComputer(value);
      router.dismissTo('/');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      running.current = false;
      setBusy(false);
    }
  };

  // Asks first, because anyone can make a link that pairs this browser with their computer.
  if (linked) {
    return (
      <View style={[styles.linked, { paddingBottom: insets.bottom + 16 }]}>
        <Text accessibilityRole="header" style={[styles.title, { color: theme.text }]}>Pair with {nameIn(linked)}?</Text>
        <Text style={[styles.text, styles.centered, { color: theme.muted }]}>
          Continue only if you just made this code on your own computer.
        </Text>
        {error !== '' && <Text accessibilityRole="alert" style={[styles.text, styles.centered, { color: theme.danger }]}>{error}</Text>}
        <Button title="Pair" busy={busy} onPress={() => void pair(linked)} />
        <Button title="Use another code" secondary disabled={busy} onPress={() => { setLinked(''); setError(''); }} />
      </View>
    );
  }

  return (
    <KeyboardAvoidingView behavior="padding" style={[styles.screen, { paddingBottom: insets.bottom + 16 }]}>
      <Text style={[styles.text, { color: theme.muted }]}>Ask the agent on your computer to pair a phone, or run "phone-to-agent pair" there. Then scan the code.</Text>
      <View style={[styles.camera, { backgroundColor: theme.card, borderColor: theme.border }]}>
        {busy ? (
          <ActivityIndicator size="large" color={theme.link} />
        ) : permission?.granted ? (
          <CameraView
            style={StyleSheet.absoluteFill}
            barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
            onBarcodeScanned={({ data }) => data !== lastTried.current && void pair(data)}
          />
        ) : (
          <Button title="Use the camera" onPress={() => void requestPermission()} />
        )}
      </View>
      {error !== '' && <Text accessibilityRole="alert" style={[styles.text, { color: theme.danger }]}>{error}</Text>}
      <TextInput
        value={code}
        onChangeText={setCode}
        placeholder="Or paste the code"
        placeholderTextColor={theme.muted}
        accessibilityLabel="Pairing code"
        autoCapitalize="none"
        autoCorrect={false}
        secureTextEntry
        style={[styles.input, { color: theme.text, backgroundColor: theme.card, borderColor: theme.border }]}
      />
      {code.trim() !== '' && <Button title="Pair" busy={busy} onPress={() => void pair(code)} />}
    </KeyboardAvoidingView>
  );
}

function nameIn(code: string): string {
  try {
    return decodePairingCode(code).computerName;
  } catch {
    return 'this computer';
  }
}

const styles = StyleSheet.create({
  screen: { ...column, flex: 1, padding: 20, gap: 16 },
  linked: { ...column, flex: 1, padding: 32, gap: 16, justifyContent: 'center' },
  title: { fontSize: 24, fontWeight: '700', textAlign: 'center' },
  centered: { textAlign: 'center' },
  text: { fontSize: 16, lineHeight: 23 },
  camera: { flex: 1, borderWidth: 1, borderRadius: 24, overflow: 'hidden', alignItems: 'center', justifyContent: 'center' },
  input: { borderWidth: 1, borderRadius: 14, minHeight: 50, paddingHorizontal: 14, fontSize: 16 },
});
