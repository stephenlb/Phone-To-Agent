import { router, Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useEffect } from 'react';
import { getLinkedCode } from '../lib/pairing-link';
import { showError } from '../lib/dialogs';
import { initStore, useStore } from '../lib/store';
import { useTheme } from '../lib/theme';

// Lets every screen go back to the list, also when it was opened directly or reloaded.
export const unstable_settings = { anchor: 'index' };

export default function Layout() {
  const theme = useTheme();
  const ready = useStore((state) => state.ready);
  useEffect(() => {
    initStore().catch((error) => showError('Could not open your data', error));
  }, []);
  useEffect(() => {
    if (ready && getLinkedCode()) router.push('/pair');
  }, [ready]);
  if (!ready) return null;
  return (
    <>
      <StatusBar style="auto" />
      <Stack
        screenOptions={{
          headerStyle: { backgroundColor: theme.background },
          headerTintColor: theme.link,
          headerTitleStyle: { color: theme.text, fontWeight: '700' },
          headerShadowVisible: false,
          contentStyle: { backgroundColor: theme.background },
        }}
      >
        <Stack.Screen name="index" options={{ title: 'Agents' }} />
        <Stack.Screen name="pair" options={{ title: 'Pair a computer', presentation: 'modal' }} />
        <Stack.Screen name="sessions/[id]" options={{ title: 'Sessions' }} />
        <Stack.Screen name="chat/[id]" options={{ title: '' }} />
      </Stack>
    </>
  );
}
