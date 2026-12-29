// The options page: the port of the Pinrail app, and the microphone for
// dictation, which Chrome lets the extension ask for only in a tab.

import { parsePort, savePort, savedPort } from "../shared/app";
import { send } from "../shared/messages";
import { FOLLOW_AGENT, getFollowAgent, saveFollowAgent } from "../shared/spotlight";
import { followTheme } from "../shared/theme";

followTheme();

const form = document.getElementById("form") as HTMLFormElement;
const input = document.getElementById("port") as HTMLInputElement;
const status = document.getElementById("status")!;

function say(text: string, state?: "ok" | "error") {
  status.textContent = text;
  if (state) status.dataset.state = state;
  else delete status.dataset.state;
}

form.addEventListener("submit", (event) => {
  event.preventDefault();
  const port = parsePort(input.value);
  if (port === undefined) {
    say("Enter a port from 1 to 65535.", "error");
    return;
  }
  void savePort(port)
    .then(() => send({ type: "probe" }))
    .then((result) =>
      result.ok
        ? say(`Saved. Pinrail ${result.info.version} answers on port ${port}.`, "ok")
        : say(result.error, "error"),
    );
});

void savedPort().then((port) => {
  input.value = String(port);
});

const follow = document.getElementById("follow-agent") as HTMLInputElement;
void getFollowAgent().then((on) => {
  follow.checked = on;
});
follow.addEventListener("change", () => {
  void saveFollowAgent(follow.checked);
});
chrome.storage.local.onChanged.addListener((changes) => {
  if (changes[FOLLOW_AGENT]) follow.checked = changes[FOLLOW_AGENT].newValue !== false;
});

const microphone = document.getElementById("allow-microphone") as HTMLButtonElement;
const heard = document.getElementById("microphone-status")!;

// the browser turns the speech into text, which Firefox does not offer
document.getElementById("microphone")!.hidden = !("webkitSpeechRecognition" in window || "SpeechRecognition" in window);

async function showMicrophone() {
  const state = await navigator.permissions.query({ name: "microphone" as PermissionName }).then(
    (p) => p.state,
    () => "prompt",
  );
  microphone.hidden = state === "granted";
  heard.textContent =
    state === "granted"
      ? "Pinrail may use the microphone. Dictate from the side panel."
      : state === "denied"
        ? "Chrome blocks the microphone for Pinrail. Allow it in the site settings of this page, from the icon in the address bar."
        : "";
}

microphone.addEventListener("click", () => {
  void navigator.mediaDevices
    .getUserMedia({ audio: true })
    .then((stream) => stream.getTracks().forEach((track) => track.stop()))
    .catch(() => {})
    .then(showMicrophone);
});

void showMicrophone();
