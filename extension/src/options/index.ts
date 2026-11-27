// The options page: the port of the Pinrail app.

import { parsePort, savePort, savedPort } from "../shared/app";
import { send } from "../shared/messages";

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
