// The badge on the extension's icon: how many sessions need the person.
// The worker checks once a minute, and the side panel sets it whenever it
// loads the sessions, so it is current while the panel is open.

import { api } from "@pinrail/client";
import { connectClient, savedConnection } from "../shared/connection";
import { needingYou } from "../panel/model";

const ALARM = "badge";

export function watchBadge() {
  void chrome.action.setBadgeBackgroundColor({ color: "#b45309" });
  void chrome.alarms.create(ALARM, { periodInMinutes: 1 });
  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === ALARM) void updateBadge();
  });
  void updateBadge();
}

export async function updateBadge() {
  const connection = await savedConnection();
  if (!connection.token) return chrome.action.setBadgeText({ text: "" });
  connectClient(connection);
  try {
    const { sessions } = await api.sessions();
    const count = needingYou(sessions);
    await chrome.action.setBadgeText({ text: count ? String(count) : "" });
  } catch {
    // the app is closed: the badge keeps what it said
  }
}
