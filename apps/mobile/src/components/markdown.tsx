/** Renders the parts of Markdown that agents use most: code, bold, headings, and links. */
import { Fragment, memo, type ReactNode } from 'react';
import { Linking, Platform, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useTheme } from '../lib/theme';

const mono = Platform.select({ ios: 'Menlo', default: 'monospace' });
const INLINE = /(`[^`\n]+`|\*\*[^*\n]+\*\*|\[[^\]\n]+\]\(https?:\/\/[^\s)]+\)|https?:\/\/[^\s<>)\]]*[^\s<>)\].,;:!?'"])/;

type Theme = ReturnType<typeof useTheme>;

function inline(text: string, theme: Theme): ReactNode[] {
  return text.split(INLINE).map((part, index) => {
    if (index % 2 === 0) return <Fragment key={index}>{part}</Fragment>;
    if (part.startsWith('`')) {
      return <Text key={index} style={[styles.code, { backgroundColor: theme.raised }]}>{part.slice(1, -1)}</Text>;
    }
    if (part.startsWith('**')) return <Text key={index} style={styles.bold}>{part.slice(2, -2)}</Text>;
    const link = /^\[(.+)\]\((.+)\)$/.exec(part);
    const url = link?.[2] ?? part;
    return (
      <Text key={index} accessibilityRole="link" style={{ color: theme.link }} onPress={() => void Linking.openURL(url)}>
        {link?.[1] ?? part}
      </Text>
    );
  });
}

export const Markdown = memo(function Markdown({ text }: { text: string }) {
  const theme = useTheme();
  // Odd parts are inside a code fence. An unclosed fence is still streaming in.
  const parts = text.split(/^[ \t]*```[^\n]*\n?/m);
  return (
    <View style={styles.blocks}>
      {parts.map((part, index) => {
        const body = part.replace(/^\n+|\s+$/g, '');
        if (!body) return null;
        if (index % 2 === 1) {
          return (
            <ScrollView key={index} horizontal style={[styles.fence, { backgroundColor: theme.raised }]}>
              <Text selectable style={[styles.fenceText, { color: theme.text }]}>{body}</Text>
            </ScrollView>
          );
        }
        return (
          <Text key={index} selectable style={[styles.text, { color: theme.text }]}>
            {body.split('\n').map((line, lineIndex) => {
              const heading = /^#{1,6} (.*)$/.exec(line);
              const content = inline(heading?.[1] ?? line.replace(/^(\s*)[-*] /, '$1• '), theme);
              return (
                <Fragment key={lineIndex}>
                  {lineIndex > 0 && '\n'}
                  {heading ? <Text style={styles.heading}>{content}</Text> : content}
                </Fragment>
              );
            })}
          </Text>
        );
      })}
    </View>
  );
});

const styles = StyleSheet.create({
  blocks: { gap: 12 },
  text: { fontSize: 16, lineHeight: 24 },
  bold: { fontWeight: '600' },
  heading: { fontSize: 18, fontWeight: '700' },
  code: { fontFamily: mono, fontSize: 14 },
  fence: { borderRadius: 12, flexGrow: 0 },
  fenceText: { fontFamily: mono, fontSize: 13, lineHeight: 19, padding: 12 },
});
