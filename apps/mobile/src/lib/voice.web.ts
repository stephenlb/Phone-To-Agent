/**
 * Speech to text with the recognizer that is built into the browser. Depending on the browser, its maker's servers
 * do the work, so the audio is not end-to-end encrypted. docs/PROTOCOL.md says so.
 */
import type { Listening, OnInterrupted } from './voice';

/** TypeScript knows the events, but not the recognizer itself. */
interface Recognizer {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onaudiostart: (() => void) | null;
  onspeechstart: (() => void) | null;
  onresult: ((event: { results: SpeechRecognitionResultList }) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

type WithSpeech = { SpeechRecognition?: new () => Recognizer; webkitSpeechRecognition?: new () => Recognizer };
const Recognition = (globalThis as WithSpeech).SpeechRecognition ?? (globalThis as WithSpeech).webkitSpeechRecognition;

export const canListen: boolean = Recognition !== undefined;

const { audioSession, userAgentData } = navigator as {
  audioSession?: { type: string };
  userAgentData?: { mobile: boolean };
};
const isAndroid = /Android/i.test(navigator.userAgent);
/**
 * Phones, and Safari, may give the microphone to either the recognizer or the page. The recognizer matters more, so the
 * waveform measures the microphone only in Chrome and Edge on computers. Elsewhere it follows what the recognizer hears.
 */
const canMeasure = userAgentData?.mobile === false && !isAndroid;

/** How long to wait for the last words. */
const FINISH_MS = 3000;
/** Recognizers stop after a silence and are started again. If they stop at once, this often in a row, something is wrong. */
const MAX_QUICK_ENDS = 4;

const ERRORS: Record<string, string> = {
  'not-allowed': 'Allow the microphone for this page in your browser. If it is allowed, use the microphone on your keyboard instead.',
  'service-not-allowed': 'Your browser does not offer speech to text here. Use the microphone on your keyboard instead.',
  'audio-capture': 'No microphone was found, or another app uses it.',
  network: 'The speech to text service of your browser cannot be reached.',
  'language-not-supported': 'Your browser does not recognize speech in your language.',
};

const join = (...parts: string[]) => parts.map((part) => part.trim()).filter(Boolean).join(' ');

function readResults(results: SpeechRecognitionResultList): string {
  const parts: string[] = [];
  for (const result of Array.from(results)) {
    const text = result[0]?.transcript.trim() ?? '';
    // Chrome on Android repeats the earlier words in each result, instead of continuing after them.
    const previous = parts.at(-1);
    if (isAndroid && previous && text.toLowerCase().startsWith(previous.toLowerCase())) parts.pop();
    parts.push(text);
  }
  return join(...parts);
}

/** Has to be called from a tap, or browsers refuse. */
export function listen(onInterrupted: OnInterrupted): Listening {
  let recognizer: Recognizer;
  let spoken = ''; // by earlier recognizers
  let current = ''; // by this one, including words that it may still correct
  let startedAt = 0;
  let quickEnds = 0;
  let isOver = false;
  let finished: ((spoken: string) => void) | undefined;
  let meter: ReturnType<typeof createMeter> | undefined;
  let heardAt = 0;

  // For the chime, the app uses a mode without a microphone. See alert.web.ts.
  const previousMode = audioSession?.type;
  if (audioSession) audioSession.type = 'play-and-record';

  const end = () => {
    isOver = true;
    document.removeEventListener('visibilitychange', onVisibility);
    recognizer.onaudiostart = recognizer.onspeechstart = recognizer.onresult = recognizer.onerror = recognizer.onend = null;
    try {
      recognizer.abort();
    } catch {} // it was not running
    meter?.close();
    if (audioSession && previousMode) audioSession.type = previousMode;
    return join(spoken, current);
  };
  const interrupt = (error?: Error) => {
    if (isOver) return;
    const text = end();
    if (finished) finished(text);
    else onInterrupted(text, error);
  };
  /** Nobody expects to be recorded by an app that is not on screen. */
  function onVisibility() {
    if (document.visibilityState === 'hidden') interrupt();
  }

  const start = () => {
    recognizer = new Recognition!();
    recognizer.lang = navigator.language;
    recognizer.continuous = true;
    recognizer.interimResults = true;
    recognizer.onaudiostart = () => {
      if (canMeasure) meter ??= createMeter(); // only now, so that the browser asks for permission once
    };
    recognizer.onspeechstart = () => (heardAt = Date.now());
    recognizer.onresult = ({ results }) => {
      heardAt = Date.now();
      current = readResults(results);
    };
    recognizer.onerror = ({ error }) => {
      if (error === 'no-speech' || error === 'aborted') return; // it ends, and is started again
      interrupt(new Error(ERRORS[error] ?? `Speech to text failed (${error}).`));
    };
    recognizer.onend = () => {
      if (finished) return interrupt();
      spoken = join(spoken, current);
      current = '';
      quickEnds = Date.now() - startedAt < 1000 ? quickEnds + 1 : 0;
      if (quickEnds >= MAX_QUICK_ENDS) return interrupt(new Error('Speech to text keeps stopping. Try again later.'));
      try {
        start();
      } catch (error) {
        interrupt(error as Error);
      }
    };
    startedAt = Date.now();
    recognizer.start();
  };

  try {
    start();
  } catch (error) {
    end();
    throw error;
  }
  document.addEventListener('visibilitychange', onVisibility);

  return {
    level: () => meter?.level() ?? estimateLevel(Date.now() - heardAt),
    finish: () =>
      new Promise((resolve) => {
        if (isOver) return resolve('');
        finished = resolve;
        recognizer.stop();
        setTimeout(interrupt, FINISH_MS);
      }),
    cancel: () => {
      if (!isOver && !finished) end();
    },
  };
}

/** Moves while the recognizer hears words, and settles after them. */
function estimateLevel(sinceHeard: number): number {
  return Math.exp(-sinceHeard / 600) * (0.35 + 0.65 * Math.random());
}

/** Measures the microphone. Until it is ready, or if it fails, there is no level. */
function createMeter() {
  let isClosed = false;
  let stream: MediaStream | undefined;
  let context: AudioContext | undefined;
  let analyser: AnalyserNode | undefined;
  const samples = new Float32Array(1024);
  const close = () => {
    isClosed = true;
    analyser = undefined;
    stream?.getTracks().forEach((track) => track.stop());
    context?.close().catch(() => {});
    context = undefined;
  };
  (async () => {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    if (isClosed) return close();
    context = new AudioContext();
    analyser = new AnalyserNode(context, { fftSize: samples.length });
    context.createMediaStreamSource(stream).connect(analyser);
  })().catch(close);
  return {
    close,
    level: () => {
      if (!analyser) return undefined;
      analyser.getFloatTimeDomainData(samples);
      const loudness = Math.sqrt(samples.reduce((sum, sample) => sum + sample * sample, 0) / samples.length);
      return Math.min(1, Math.sqrt(loudness * 4)); // speech is around 0.05, and should fill half of the height
    },
  };
}
