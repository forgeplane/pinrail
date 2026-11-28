// Dictation in the side panel, through Chrome's speech recognition. Chrome
// asks for the microphone only in a tab, so the panel sends the person to
// the options page to allow it once; the extension keeps the permission.

type Result = { 0: { transcript: string } };
type Recognition = {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: { results: ArrayLike<Result> }) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
};
type RecognitionClass = new () => Recognition;

const scope = globalThis as unknown as Record<string, RecognitionClass | undefined>;
const Recognizer = scope.SpeechRecognition ?? scope.webkitSpeechRecognition;

/** Whether this browser turns speech into text. */
export const canDictate = !!Recognizer;

/** Why dictation stopped: the microphone is not allowed, or a message to show. */
export type Stopped = { microphone: true } | { message: string } | null;

function stopped(error: string): Stopped {
  switch (error) {
    case "aborted":
    case "no-speech":
      return null;
    case "not-allowed":
    case "service-not-allowed":
      return { microphone: true };
    case "audio-capture":
      return { message: "No microphone was found." };
    case "network":
      return { message: "Dictation needs a network connection." };
    default:
      return { message: `Dictation stopped: ${error}.` };
  }
}

/**
 * Starts recognizing speech: `onText` receives everything recognized so
 * far, and `onEnd` why it stopped. Returns how to stop it.
 */
export function listen(onText: (text: string) => void, onEnd: (why: Stopped) => void): () => void {
  if (!Recognizer) {
    onEnd({ message: "This browser cannot turn speech into text." });
    return () => {};
  }
  const recognition = new Recognizer();
  recognition.continuous = true;
  recognition.interimResults = true;
  recognition.lang = navigator.language;
  let why: Stopped = null;
  recognition.onresult = (event) => {
    let said = "";
    for (let i = 0; i < event.results.length; i++) said += event.results[i][0].transcript;
    onText(said);
  };
  recognition.onerror = (event) => {
    why = stopped(event.error) ?? why;
  };
  recognition.onend = () => onEnd(why);
  recognition.start();
  return () => recognition.stop();
}

/** Opens the options page, where Chrome asks for the microphone. */
export function allowMicrophone() {
  void chrome.tabs.create({ url: chrome.runtime.getURL("options.html#microphone") });
}
