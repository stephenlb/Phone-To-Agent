import { CameraView, useCameraPermissions } from 'expo-camera';
import * as Device from 'expo-device';
import { router } from 'expo-router';
import { useRef, useState } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Button } from '../components/button';
import { pairComputer } from '../lib/store';
import { useTheme } from '../lib/theme';

export default function Pair() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const [permission, requestPermission] = useCameraPermissions();
  const [code, setCode] = useState('');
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
      await pairComputer(value, Device.deviceName ?? Device.modelName ?? 'Phone');
      router.dismissTo('/');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      running.current = false;
      setBusy(false);
    }
  };

  return (
    <KeyboardAvoidingView behavior="padding" style={[styles.screen, { paddingBottom: insets.bottom + 16 }]}>
      <Text style={[styles.text, { color: theme.muted }]}>Run "phone-to-agent pair" on your computer and scan the code. The first time, just run "phone-to-agent".</Text>
      <View style={[styles.camera, { backgroundColor: theme.card }]}>
        {busy ? (
          <ActivityIndicator size="large" color={theme.accent} />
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
        style={[styles.input, { color: theme.text, borderColor: theme.border }]}
      />
      <Button title="Pair" busy={busy} disabled={!code.trim()} onPress={() => void pair(code)} />
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, padding: 20, gap: 16 },
  text: { fontSize: 16, lineHeight: 23 },
  camera: { flex: 1, borderRadius: 16, overflow: 'hidden', alignItems: 'center', justifyContent: 'center' },
  input: { borderWidth: 1, borderRadius: 12, minHeight: 48, paddingHorizontal: 14, fontSize: 16 },
});
