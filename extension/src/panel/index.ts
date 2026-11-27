// The side panel. For now it shows whether the Pinrail app answers.

import { send } from "../shared/messages";

const status = document.getElementById("status")!;

async function show() {
  const result = await send({ type: "probe" });
  status.classList.remove("muted");
  if (result.ok) {
    status.dataset.state = "ok";
    status.textContent = `Connected to Pinrail ${result.info.version} on port ${result.info.port}.`;
  } else {
    status.dataset.state = "error";
    status.textContent = result.error;
  }
}

void show();
