// The side panel. For now it shows whether the Pinrail app answers, starts
// the picker on the active tab, and shows the last pick.

import { LAST_PICK, send } from "../shared/messages";
import type { Pick } from "../shared/pick";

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

const pickStatus = document.getElementById("pick-status")!;
const hint = pickStatus.textContent;

document.getElementById("pick")!.addEventListener("click", () => {
  void send({ type: "start-picking" }).then((started) => {
    pickStatus.textContent = started.ok ? hint : started.error;
    if (started.ok) delete pickStatus.dataset.state;
    else pickStatus.dataset.state = "error";
  });
});

// the panel has the keyboard after a press of Pick, so Escape ends picking from here too
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") void send({ type: "stop-picking" });
});

/** The pick's selector, or a region's size and the elements it is around. */
function describe(pick: Pick): string {
  if (pick.kind === "element") return pick.selector;
  const size = `Region ${Math.round(pick.rect.width)} × ${Math.round(pick.rect.height)}`;
  const around = pick.elements.map((element) => element.selector).join(", ");
  return around ? `${size}, around ${around}` : size;
}

function showPick(pick: Pick | undefined) {
  if (!pick) return;
  document.getElementById("selector")!.textContent = describe(pick);
  document.getElementById("last-pick")!.hidden = false;
}

chrome.storage.session.onChanged.addListener((changes) => {
  if (changes[LAST_PICK]) showPick(changes[LAST_PICK].newValue as Pick | undefined);
});
void chrome.storage.session.get(LAST_PICK).then((stored) => showPick(stored[LAST_PICK] as Pick | undefined));
