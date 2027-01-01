/** Vibrates and chimes, as far as the browser can: Safari has no vibration. */

const audio = typeof AudioContext === 'undefined' ? undefined : new AudioContext();
// On iPhones: music goes on, and the silent switch counts.
const { audioSession } = navigator as { audioSession?: { type: string } };
if (audioSession) audioSession.type = 'ambient';

// Browsers allow sound only after a tap, and iPhones end it when the app was in the background.
const unlock = () => {
  if (audio && audio.state !== 'running') audio.resume().catch(() => {});
};
for (const type of ['pointerup', 'touchend', 'keydown']) addEventListener(type, unlock, { capture: true, passive: true });

/** The same notes as in assets/chime.wav. */
const NOTES = [
  { frequency: 880, delay: 0 },
  { frequency: 1318.5, delay: 0.14 },
];

function chime(context: AudioContext): void {
  for (const { frequency, delay } of NOTES) {
    const start = context.currentTime + delay;
    const volume = new GainNode(context, { gain: 0 });
    volume.gain.setValueAtTime(0, start);
    volume.gain.linearRampToValueAtTime(0.3, start + 0.01);
    volume.gain.exponentialRampToValueAtTime(0.001, start + 0.65);
    const tone = new OscillatorNode(context, { frequency });
    tone.connect(volume).connect(context.destination);
    tone.start(start);
    tone.stop(start + 0.66);
  }
}

export function alertUser(): void {
  navigator.vibrate?.([200, 100, 200]);
  if (!audio) return;
  const asked = Date.now();
  // Without a tap so far, this waits for one. A chime would be confusing then.
  audio.resume().then(() => Date.now() - asked < 1000 && chime(audio)).catch(() => {});
}
