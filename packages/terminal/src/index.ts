// @pinrail/terminal: the terminals of the agents that Pinrail runs, as the
// app's window shows them and the browser extension's side panel does. A
// page registers its host (host.ts) and shows a terminal with
// HostedTerminal.

export * from "./host";
export * from "./HostedTerminal";
export * from "./terminalPool";
export * from "./view";
export * from "./stream";
export { RENDERERS } from "./renderers";
export { setGhosttyWasmUrl } from "./renderers/ghostty/runtime";
