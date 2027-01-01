/** Lets the user choose pictures, and makes them small enough to send. */
import { MAX_ATTACHMENT_BYTES } from '@phone-to-agent/protocol';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import { launchImageLibraryAsync } from 'expo-image-picker';

export interface Picture {
  /** A JPEG, as base64. */
  data: string;
  /** A small version to show, as a data link. */
  preview: string;
}

/** Longest side in pixels, and quality. The first that fits is used. Agents do not see more detail than the first has. */
const SIZES = [[1568, 0.75], [1568, 0.5], [1280, 0.45], [1024, 0.4], [800, 0.3]] as const;
const PREVIEW = 192;

/** Where the chosen pictures are. Empty if the user changed their mind. */
export async function choosePictures(limit: number): Promise<string[]> {
  const { assets } = await launchImageLibraryAsync({
    mediaTypes: ['images'],
    allowsMultipleSelection: limit > 1,
    selectionLimit: limit,
  });
  return (assets ?? []).slice(0, limit).map(({ uri }) => uri); // browsers do not know the limit
}

export async function preparePicture(uri: string): Promise<Picture> {
  // Loading it tells the size, also where the picker does not know it. It also turns photos the right way up.
  const { width, height } = await ImageManipulator.manipulate(uri).renderAsync();
  const save = async (side: number, compress: number) => {
    const context = ImageManipulator.manipulate(uri);
    if (Math.max(width, height) > side) context.resize(width > height ? { width: side } : { height: side });
    const { base64 } = await (await context.renderAsync()).saveAsync({ base64: true, compress, format: SaveFormat.JPEG });
    return (base64 ?? '').replace(/^data:[^,]*,/, '');
  };
  for (const [side, quality] of SIZES) {
    const data = await save(side, quality);
    if (data && (data.length * 3) / 4 <= MAX_ATTACHMENT_BYTES) return { data, preview: `data:image/jpeg;base64,${await save(PREVIEW, 0.5)}` };
  }
  throw new Error('This picture is too large.');
}
