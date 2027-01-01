/** Vibrates and chimes. With the phone on silent, it only vibrates. */
import { type AudioPlayer, createAudioPlayer, setAudioModeAsync } from 'expo-audio';
import { Platform, Vibration } from 'react-native';

let chime: Promise<AudioPlayer> | undefined;

async function loadChime(): Promise<AudioPlayer> {
  await setAudioModeAsync({ playsInSilentMode: false, interruptionMode: 'mixWithOthers' }); // music goes on
  return createAudioPlayer(require('../../assets/chime.wav'));
}

export function alertUser(): void {
  // iPhones have one fixed vibration. Android takes a pattern, which starts with a pause.
  if (Platform.OS === 'android') Vibration.vibrate([0, 200, 100, 200]);
  else Vibration.vibrate();
  chime ??= loadChime();
  chime
    .then(async (player) => {
      await player.seekTo(0); // it stays at the end after it has played
      player.play();
    })
    .catch(() => (chime = undefined)); // the vibration has to do
}
