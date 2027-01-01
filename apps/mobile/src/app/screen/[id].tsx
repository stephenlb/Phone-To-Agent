import { Stack, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useRef, useState } from 'react';
import { ActivityIndicator, Image, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Button } from '../../components/button';
import { takeScreenshot, useStore } from '../../lib/store';
import { column, useTheme } from '../../lib/theme';

type Screenshot = Awaited<ReturnType<typeof takeScreenshot>>;

/** How much larger the picture gets with a tap, so that text on it can be read. */
const ZOOM = 2.5;

/** What is on the screen of a computer. Each picture is taken on request, and gone when this closes. */
export default function Screen() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const [available, setAvailable] = useState(0); // less than the window if there is a list at the side
  const { id } = useLocalSearchParams<{ id: string }>();
  const name = useStore(({ computers }) => computers.find((computer) => computer.id === id)?.name);
  const [shot, setShot] = useState<Screenshot>();
  const [takenAt, setTakenAt] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(true);
  const [isZoomed, setZoomed] = useState(false);
  const latest = useRef(0);

  const take = useCallback(async (display?: number) => {
    const request = ++latest.current;
    setBusy(true);
    setError('');
    try {
      const next = await takeScreenshot(id, display);
      if (request !== latest.current) return;
      setShot(next);
      setTakenAt(new Date().toLocaleTimeString());
    } catch (reason) {
      if (request !== latest.current) return;
      setError(reason instanceof Error ? reason.message : String(reason));
    }
    setBusy(false);
  }, [id]);
  useFocusEffect(
    useCallback(() => {
      void take();
      return () => void latest.current++; // drops a picture that arrives after this closes
    }, [take]),
  );

  const width = available * (isZoomed ? ZOOM : 1);
  return (
    <View style={styles.screen} onLayout={({ nativeEvent }) => setAvailable(nativeEvent.layout.width)}>
      <Stack.Screen options={{ title: name ?? 'Screen' }} />
      <ScrollView contentContainerStyle={styles.content}>
        {error !== '' && <Text accessibilityRole="alert" selectable style={[styles.text, { color: theme.danger }]}>{error}</Text>}
        {!shot && busy && <ActivityIndicator accessibilityLabel="Loading" color={theme.muted} style={styles.loading} />}
        {shot && (
          <ScrollView horizontal scrollEnabled={isZoomed}>
            <Pressable accessibilityRole="button" accessibilityLabel={isZoomed ? 'Zoom out' : 'Zoom in'} onPress={() => setZoomed(!isZoomed)}>
              <Image
                accessibilityLabel={`The screen of ${name ?? 'the computer'}`}
                source={{ uri: `data:image/jpeg;base64,${shot.image}` }}
                style={{ width, height: (width * shot.height) / shot.width }}
              />
            </Pressable>
          </ScrollView>
        )}
      </ScrollView>
      <View style={[styles.bottom, { paddingBottom: insets.bottom + 12 }]}>
        {shot && <Text style={[styles.hint, { color: theme.muted }]}>Taken at {takenAt}. Tap the picture to zoom.</Text>}
        {shot && shot.displays > 1 && (
          <View style={styles.displays}>
            {Array.from({ length: shot.displays }, (_, index) => (
              <Pressable
                key={index}
                accessibilityRole="button"
                aria-selected={index === shot.display}
                disabled={busy}
                onPress={() => void take(index)}
                style={[styles.display, { backgroundColor: index === shot.display ? theme.raised : undefined }]}
              >
                <Text style={[styles.displayText, { color: index === shot.display ? theme.text : theme.muted }]}>Display {index + 1}</Text>
              </Pressable>
            ))}
          </View>
        )}
        <Button title={shot ? 'Take another' : 'Try again'} busy={busy} onPress={() => void take(shot?.display)} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  content: { flexGrow: 1, justifyContent: 'center' },
  text: { ...column, padding: 24, fontSize: 16, lineHeight: 23 },
  loading: { padding: 24 },
  bottom: { ...column, paddingHorizontal: 16, paddingTop: 12, gap: 10 },
  hint: { fontSize: 13, textAlign: 'center' },
  displays: { flexDirection: 'row', justifyContent: 'center', gap: 4 },
  display: { minHeight: 44, borderRadius: 12, paddingHorizontal: 14, justifyContent: 'center' },
  displayText: { fontSize: 15, fontWeight: '600' },
});
