// The access a browser extension asks for when it pairs, in the words the
// pairing dialog and Settings › Browser use. Every extension gets the base
// access; the rest the person grants one by one.

/** What each scope lets a paired extension do. */
export const SCOPE_LABELS: Record<string, string> = {
  "sessions:read": "See your sessions and their threads",
  "sessions:message": "Send messages to your agents",
  "sessions:files": "Attach files, such as screenshots, to sessions",
  "browser:link": "Share browser tabs and picked elements with your agents",
  "terminals:attach": "Watch and type into your agents' terminals",
  "runs:control": "Start, resume and stop agents",
  "items:write": "Add work items",
  "questions:answer": "Answer your agents' questions",
};

/** The scopes the person grants one by one: each can act for them. */
export const OPTIONAL_SCOPES = new Set(["terminals:attach", "runs:control", "items:write", "questions:answer"]);

export function scopeLabel(scope: string): string {
  return SCOPE_LABELS[scope] ?? scope;
}
