import { router, Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useEffect } from 'react';
import { StyleSheet, View } from 'react-native';
import { Overview } from '../components/overview';
import { getLinkedCode } from '../lib/pairing-link';
import { showError } from '../lib/dialogs';
import { initStore, useStore } from '../lib/store';
import { useIsWide, useTheme } from '../lib/theme';

// Lets every screen go back to the list, also when it was opened directly or reloaded.
export const unstable_settings = { anchor: 'index' };

export default function Layout() {
  const theme = useTheme();
  const ready = useStore((state) => state.ready);
  const isWide = useIsWide();
  const hasSidebar = useStore((state) => state.computers.length > 0) && isWide;
  useEffect(() => {
    initStore().catch((error) => showError('Could not open your data', error));
  }, []);
  useEffect(() => {
    if (ready && getLinkedCode()) router.push('/pair');
  }, [ready]);
  if (!ready) return null;
  return (
    <View style={[styles.screen, { backgroundColor: theme.background }]}>
      <StatusBar style="auto" />
      {hasSidebar && (
        <View style={[styles.sidebar, { borderColor: theme.border }]}>
          <Overview isSidebar />
        </View>
      )}
      <View style={styles.content}>
        <Stack
          screenOptions={{
            headerStyle: { backgroundColor: theme.background },
            headerTintColor: theme.link,
            headerTitleStyle: { color: theme.text, fontWeight: '700' },
            headerShadowVisible: false,
            contentStyle: { backgroundColor: theme.background },
          }}
        >
          <Stack.Screen name="index" options={{ title: 'Agents', headerShown: !hasSidebar }} />
          <Stack.Screen name="pair" options={{ title: 'Pair a computer', presentation: 'modal' }} />
          <Stack.Screen name="sessions/[id]" options={{ title: 'Sessions' }} />
          <Stack.Screen name="screen/[id]" options={{ title: 'Screen' }} />
          <Stack.Screen name="chat/[id]" options={{ title: '' }} />
        </Stack>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, flexDirection: 'row' },
  sidebar: { width: 360, borderRightWidth: 1 },
  content: { flex: 1 },
});
