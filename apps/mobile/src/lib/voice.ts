/** Speech to text. It comes from the browser, so only the web app has it; see voice.web.ts. */
export interface Listening {
  /** How loud it is now, from 0 to 1, for the waveform. */
  level: () => number;
  /** Stops, and resolves with everything that was said, once the last words are recognized. */
  finish: () => Promise<string>;
  /** Stops and forgets what was said. Does nothing after `finish`. */
  cancel: () => void;
}

/** Called if listening ends by itself, with what was said until then. Without an error, the app went to the background. */
export type OnInterrupted = (spoken: string, error?: Error) => void;

export const canListen: boolean = false;

export function listen(_onInterrupted: OnInterrupted): Listening {
  throw new Error('Speech to text is available in the web app only.');
}
