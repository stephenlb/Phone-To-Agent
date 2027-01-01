import { router } from 'expo-router';
import { useState } from 'react';
import { Image, Platform, Pressable, ScrollView, Share, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { INSTALL_COMMAND, INSTALL_COMMAND_WINDOWS } from '@phone-to-agent/protocol';
import { Button } from '../components/button';
import { Overview } from '../components/overview';
import { useStore } from '../lib/store';
import { column, useIsWide, useTheme } from '../lib/theme';

const installCommands = [
  { system: 'Mac or Linux', where: 'in a terminal', command: INSTALL_COMMAND },
  { system: 'Windows', where: 'in PowerShell', command: INSTALL_COMMAND_WINDOWS },
];
const installMessage = installCommands.map(({ system, where, command }) => `${system}, ${where}:\n${command}`).join('\n\n');
const canShare = Platform.OS !== 'web' || (typeof navigator !== 'undefined' && 'share' in navigator);

export default function Home() {
  const theme = useTheme();
  const isWide = useIsWide();
  const isPaired = useStore((state) => state.computers.length > 0);
  if (!isPaired) return <Welcome />;
  if (!isWide) return <Overview />;
  return (
    <View style={styles.empty}>
      <Text style={[styles.text, { color: theme.muted }]}>Choose a chat, or start a new one.</Text>
    </View>
  );
}

/** What to do first, while no computer is paired. */
function Welcome() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const [selected, setSelected] = useState(0);
  return (
    <ScrollView contentContainerStyle={[styles.welcome, { paddingBottom: insets.bottom + 24 }]}>
      <Image aria-hidden source={require('../../assets/icon.png')} style={styles.logo} />
      <Text accessibilityRole="header" style={[styles.welcomeTitle, { color: theme.text }]}>Your agents, in your pocket</Text>
      <Text style={[styles.text, styles.centered, { color: theme.muted }]}>
        Run this on your computer, or give it to your coding agent there. Then scan the code that it shows.
      </Text>
      <View style={[styles.install, { backgroundColor: theme.card, borderColor: theme.border }]}>
        <View accessibilityRole="tablist" style={styles.tabs}>
          {installCommands.map(({ system }, index) => (
            <Pressable
              key={system}
              accessibilityRole="tab"
              aria-selected={index === selected}
              onPress={() => setSelected(index)}
              style={[styles.tab, index === selected && { backgroundColor: theme.raised }]}
            >
              <Text style={[styles.tabText, { color: index === selected ? theme.text : theme.muted }]}>{system}</Text>
            </Pressable>
          ))}
        </View>
        <Text style={[styles.where, { color: theme.muted }]}>Paste it {installCommands[selected]!.where}</Text>
        <Text selectable style={[styles.command, { color: theme.text }]}>{installCommands[selected]!.command}</Text>
      </View>
      <View style={styles.welcomeButtons}>
        <Button title="Scan the code" onPress={() => router.push('/pair')} />
        {canShare && (
          <Button title="Send it to my computer" secondary onPress={() => void Share.share({ message: installMessage }).catch(() => {})} />
        )}
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  welcome: { ...column, maxWidth: 480, flexGrow: 1, justifyContent: 'center', padding: 24, gap: 16 },
  logo: { width: 96, height: 96, alignSelf: 'center' },
  welcomeTitle: { fontSize: 26, fontWeight: '700', textAlign: 'center' },
  centered: { textAlign: 'center' },
  text: { fontSize: 16, lineHeight: 23 },
  install: { borderWidth: 1, borderRadius: 18, padding: 6, marginTop: 8 },
  tabs: { flexDirection: 'row', gap: 4 },
  tab: { flex: 1, minHeight: 44, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  tabText: { fontSize: 15, fontWeight: '600' },
  where: { fontSize: 13, paddingHorizontal: 10, paddingTop: 12 },
  command: { fontFamily: Platform.select({ ios: 'Menlo', default: 'monospace' }), fontSize: 14, lineHeight: 20, padding: 10 },
  welcomeButtons: { gap: 10, marginTop: 8 },
  empty: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 },
});