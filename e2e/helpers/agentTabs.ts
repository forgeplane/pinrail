import { expect } from "@playwright/test";
import { loadState, personToken } from "./state";

/** Turns the setting that lets agents open tabs on or off, as the person does in Settings. */
export async function letAgentsOpenTabs(on: boolean) {
  const response = await fetch(`${loadState().url}/api/v1/settings`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${personToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ browser: { agent_tabs: on } }),
  });
  expect(response.ok).toBe(true);
}
