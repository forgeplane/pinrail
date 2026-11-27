// The app's API client: the shared one from @pinrail/client, with the server
// and the person token the app's window uses. Inside the app the shell asks
// Tauri for them. In a browser (development, tests) the client uses the
// server set as window.__PINRAIL_SERVER__ before the page loads, which the
// end-to-end tests set for the core of each worker, else VITE_PINRAIL_URL or
// the default port, and VITE_PINRAIL_TOKEN.

import { setServerSource, type Server } from "@pinrail/client";

export * from "@pinrail/client";

export const inTauri = () => typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

setServerSource(async () => {
  if (inTauri()) {
    const { invoke } = await import("@tauri-apps/api/core");
    return invoke<Server>("server_url");
  }
  const given =
    typeof window === "undefined" ? undefined : (window as { __PINRAIL_SERVER__?: Server }).__PINRAIL_SERVER__;
  return (
    given ?? {
      url: import.meta.env.VITE_PINRAIL_URL ?? "http://127.0.0.1:4747",
      token: import.meta.env.VITE_PINRAIL_TOKEN ?? "",
    }
  );
});

const FEEDBACK_URL = import.meta.env.VITE_PINRAIL_FEEDBACK_URL ?? "https://api.pinrail.dev/v1/feedback";

/**
 * Sends the feedback form to the Pinrail team. Inside the app the shell sends
 * it, adding the app's version and system; in a browser (development,
 * tests) it goes to the service directly. Rejects with a sentence to show.
 */
export async function sendFeedback(form: FormData): Promise<void> {
  if (inTauri()) {
    // the form as it would go over HTTP: its bytes, and the boundary in its type
    const packed = new Response(form);
    const type = packed.headers.get("content-type") ?? "multipart/form-data";
    const bytes = new Uint8Array(await packed.arrayBuffer());
    const { invoke } = await import("@tauri-apps/api/core");
    try {
      await invoke("send_feedback", bytes, { headers: { "x-content-type": type } });
    } catch (e) {
      throw new Error(typeof e === "string" ? e : "The feedback was not sent.", { cause: e });
    }
    return;
  }
  let response: Response;
  try {
    response = await fetch(FEEDBACK_URL, {
      method: "POST",
      body: form,
      headers: { "x-pinrail-client": "pinrail/dev" },
    });
  } catch (e) {
    throw new Error("Pinrail could not reach the feedback service. Check your connection and try again.", {
      cause: e,
    });
  }
  if (!response.ok) {
    const said = ((await response.json().catch(() => null)) as { message?: string } | null)?.message;
    throw new Error(said ? `The feedback was not sent: ${said}.` : "The feedback was not sent.");
  }
}
