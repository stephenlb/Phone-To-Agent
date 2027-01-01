import { MAX_ATTACHMENTS, randomId } from '@phone-to-agent/protocol';
import { useState } from 'react';
import { ActivityIndicator, Image, Pressable, StyleSheet, Text, View } from 'react-native';
import { showError } from '../lib/dialogs';
import { choosePictures, preparePicture } from '../lib/pictures';
import { uploadPicture } from '../lib/store';
import { useTheme } from '../lib/theme';

interface Item {
  key: string;
  preview?: string;
  /** Known once the computer has the picture. */
  id?: string;
}

interface Ready {
  id: string;
  preview: string;
}

/** The pictures for the next message. Each is sent to the computer right away, so that the message itself is quick. */
export function usePictures(computerId: string | undefined) {
  const [items, setItems] = useState<Item[]>([]);

  const send = async (key: string, uri: string) => {
    const update = (patch: Partial<Item>) => setItems((current) => current.map((item) => (item.key === key ? { ...item, ...patch } : item)));
    try {
      const { data, preview } = await preparePicture(uri);
      update({ preview });
      update({ id: await uploadPicture(computerId!, data) });
    } catch (error) {
      setItems((current) => current.filter((item) => item.key !== key));
      showError('Could not attach the picture', error);
    }
  };

  const pick = () => {
    choosePictures(MAX_ATTACHMENTS - items.length)
      .then(async (uris) => {
        const chosen = uris.map((uri) => ({ key: randomId(), uri }));
        setItems((current) => [...current, ...chosen.map(({ key }) => ({ key }))]); // all at once, so that none is left behind
        for (const { key, uri } of chosen) await send(key, uri);
      })
      .catch((error) => showError('Could not open your pictures', error));
  };

  return {
    items,
    ready: items.flatMap(({ id, preview }): Ready[] => (id && preview ? [{ id, preview }] : [])),
    isBusy: items.some(({ id }) => !id),
    isFull: items.length >= MAX_ATTACHMENTS,
    pick,
    remove: (key: string) => setItems((current) => current.filter((item) => item.key !== key)),
    clear: () => setItems([]),
    /** Puts them back after the message could not be sent. */
    restore: (ready: Ready[]) => setItems((current) => [...ready.map((item) => ({ ...item, key: item.id })), ...current].slice(0, MAX_ATTACHMENTS)),
  };
}

export function PictureRow({ pictures }: { pictures: ReturnType<typeof usePictures> }) {
  const theme = useTheme();
  if (pictures.items.length === 0) return null;
  return (
    <View style={styles.row}>
      {pictures.items.map(({ key, preview, id }) => (
        <View key={key} style={[styles.item, { backgroundColor: theme.raised }]}>
          {preview && <Image accessibilityLabel="Picture to send" source={{ uri: preview }} style={[styles.image, !id && styles.sending]} />}
          {!id && <ActivityIndicator accessibilityLabel="Sending the picture" color={theme.text} style={styles.spinner} />}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Remove picture"
            hitSlop={8}
            onPress={() => pictures.remove(key)}
            style={[styles.remove, { backgroundColor: theme.text }]}
          >
            <Text style={[styles.removeIcon, { color: theme.background }]}>×</Text>
          </Pressable>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', gap: 10, paddingHorizontal: 6, paddingTop: 8, paddingBottom: 10 },
  item: { width: 64, height: 64, borderRadius: 12 },
  image: { width: 64, height: 64, borderRadius: 12 },
  sending: { opacity: 0.4 },
  spinner: { ...StyleSheet.absoluteFill },
  remove: { position: 'absolute', top: -7, right: -7, width: 22, height: 22, borderRadius: 11, alignItems: 'center', justifyContent: 'center' },
  removeIcon: { fontSize: 15, lineHeight: 18, fontWeight: '700' },
});
