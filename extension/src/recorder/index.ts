// The recorder, in the extension's world of a shared tab whose recording
// the person turned on: what the person does on the page, as steps for the
// service worker to keep with a screenshot each. It reads and never writes,
// and it stops when the worker tells it to.

import { selectorFor } from "../picker/selector";
import { changesPage, clickTarget, isTextField, labelOf, typedStep, type Step } from "../shared/recording";

const scope = globalThis as typeof globalThis & { pinrailRecorder?: () => void };

if (!scope.pinrailRecorder) {
  const send = (step: Omit<Step, "at" | "url">, shootFirst = false) => {
    try {
      chrome.runtime
        .sendMessage({ type: "recorded-step", step: { ...step, at: Date.now(), url: location.href }, shootFirst })
        .catch(() => {});
    } catch {
      // the extension was reloaded or removed
      stop();
    }
  };
  const elementOf = (event: Event) => {
    const target = event.composedPath()[0];
    return target instanceof Element ? target : null;
  };

  const onClick = (event: MouseEvent) => {
    const element = event.isTrusted ? elementOf(event) : null;
    if (!element) return;
    const target = clickTarget(element);
    // a click into a text field shows as the typing that follows
    if (isTextField(target)) return;
    send({ kind: "click", selector: selectorFor(target), label: labelOf(target) }, changesPage(target));
  };
  /** The value of each field as its last step recorded it, so that Enter and the change after it make one step. */
  const typed = new WeakMap<Element, string>();
  const sendTyped = (field: HTMLInputElement | HTMLTextAreaElement) => {
    if (typed.get(field) === field.value) return;
    typed.set(field, field.value);
    const { at: _at, url: _url, ...step } = typedStep(field, selectorFor(field), 0, "");
    send(step);
  };
  const onChange = (event: Event) => {
    const element = event.isTrusted ? elementOf(event) : null;
    if (!element) return;
    if (isTextField(element)) sendTyped(element);
    else if (element.tagName === "SELECT") {
      const select = element as HTMLSelectElement;
      const chosen = [...select.selectedOptions].map((o) => o.label).join(", ");
      send({ kind: "select", selector: selectorFor(select), label: labelOf(select), value: chosen });
    }
  };
  const onKey = (event: KeyboardEvent) => {
    if (!event.isTrusted || !["Enter", "Escape"].includes(event.key)) return;
    const element = elementOf(event);
    // Enter in a text field records what was typed first, as a change would
    if (element && event.key === "Enter" && isTextField(element)) sendTyped(element);
    send({
      kind: "press",
      key: event.key,
      ...(element && element !== document.body ? { selector: selectorFor(element) } : {}),
    });
  };
  const onSubmit = (event: SubmitEvent) => {
    const form = event.isTrusted ? elementOf(event) : null;
    if (form) send({ kind: "submit", selector: selectorFor(form), label: labelOf(form) });
  };

  const options = { capture: true, passive: true };
  addEventListener("click", onClick, options);
  addEventListener("change", onChange, options);
  addEventListener("keydown", onKey, options);
  addEventListener("submit", onSubmit, options);
  const stop = () => {
    removeEventListener("click", onClick, options);
    removeEventListener("change", onChange, options);
    removeEventListener("keydown", onKey, options);
    removeEventListener("submit", onSubmit, options);
    scope.pinrailRecorder = undefined;
  };
  scope.pinrailRecorder = stop;
  chrome.runtime.onMessage.addListener((message: { type?: string }) => {
    if (message?.type === "stop-recording") scope.pinrailRecorder?.();
  });
}
