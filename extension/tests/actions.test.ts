// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { activityLabel } from "../src/shared/actions";
import { probeWaitCondition } from "../src/worker/wait";

afterEach(() => document.body.replaceChildren());

describe("activityLabel", () => {
  it("formats human-readable labels for structured commands without leaking secrets or paths", () => {
    expect(activityLabel("click", { selector: "button.save" })).toBe("Clicked button.save");
    expect(activityLabel("click", { selector: ".row", button: "right" })).toBe("Right-clicked .row");
    expect(activityLabel("click", { selector: "h2.title", double: true })).toBe("Double-clicked h2.title");

    // Typed text (which may be a password) is never echoed in the activity log
    const typed = activityLabel("type", { selector: "input#password", text: "hunter2-secret" });
    expect(typed).toBe("Typed into input#password (14 chars)");
    expect(typed).not.toContain("hunter2");

    expect(activityLabel("press", { key: "Enter" })).toBe("Pressed Enter");
    expect(activityLabel("press", { key: "Control+k", selector: "input.search" })).toBe(
      "Pressed Control+k on input.search",
    );
    expect(activityLabel("select", { selector: "select#plan", values: ["pro"] })).toBe('Selected "pro" in select#plan');

    // Only file basenames are logged, never full local directories
    const uploaded = activityLabel("upload", {
      selector: "input[type=file]",
      files: ["/Users/alex/private/report.pdf"],
    });
    expect(uploaded).toBe("Uploaded report.pdf to input[type=file]");
    expect(uploaded).not.toContain("/Users/alex");

    expect(activityLabel("drag", { source: ".card", target: ".done" })).toBe("Dragged .card to .done");
    expect(activityLabel("dialog", { action: "accept", text: "secret-answer" })).toBe("Accepted dialog");
    expect(activityLabel("dialog", { action: "dismiss" })).toBe("Dismissed dialog");
    expect(activityLabel("throttle", { network: "slow-4g", cpu: 4 })).toBe("Slowed network to slow-4g and CPU 4×");
    expect(activityLabel("throttle", { cpu: 6 })).toBe("Slowed CPU 6×");
    expect(activityLabel("throttle", {})).toBe("Set the network and CPU back to normal");
    expect(activityLabel("wait", { selector: ".toast", text: "Saved" })).toBe('Waited for .toast "Saved"');
    expect(activityLabel("wait", { selector: ".spinner", gone: true })).toBe("Waited for .spinner to disappear");
    expect(activityLabel("dom", { selector: "h1" })).toBeUndefined();
  });
});

describe("probeWaitCondition", () => {
  it("matches selectors, text, shadow DOM and --gone conditions, rejecting invalid selectors", () => {
    document.body.innerHTML =
      '<div class="toast">Saved changes</div><span class="hidden" style="display:none">Nope</span>';

    expect(probeWaitCondition(".toast", null, false, false)).toEqual({
      ok: true,
      matched: true,
      matches: 1,
      elementText: "Saved changes",
    });
    expect(probeWaitCondition(".toast", "Saved", false, false)).toMatchObject({ ok: true, matched: true });
    expect(probeWaitCondition(".toast", "Failed", false, false)).toMatchObject({ ok: true, matched: false });
    expect(probeWaitCondition(null, "Saved changes", false, false)).toEqual({ ok: true, matched: true });
    expect(probeWaitCondition(".spinner", null, false, true)).toMatchObject({ ok: true, matched: true });
    expect(probeWaitCondition(".toast", null, false, true)).toMatchObject({ ok: true, matched: false });
    expect(probeWaitCondition(".hidden", null, true, false)).toMatchObject({ ok: true, matched: false });
    expect(probeWaitCondition("div..broken", null, false, false)).toEqual({ ok: false, error: "invalid" });

    // Shadow DOM piercing with >>>
    const host = document.createElement("x-banner");
    const shadow = host.attachShadow({ mode: "open" });
    shadow.innerHTML = '<p class="msg">Ready</p>';
    document.body.appendChild(host);
    expect(probeWaitCondition("x-banner >>> p.msg", "Ready", false, false)).toMatchObject({
      ok: true,
      matched: true,
      matches: 1,
      elementText: "Ready",
    });
  });
});
