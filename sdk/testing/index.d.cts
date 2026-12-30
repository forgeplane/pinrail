import type { FrameLocator, Page } from "@playwright/test";
import type { Review, PluginMessage, Settings } from "../types.js";

export type { Review };

export type MountOptions = {
  /** a partial review, usually a fixture's `{ title, payload }`; defaults fill the rest */
  review: Partial<Review> & Record<string, any>;
  previous?: Review | null;
  readonly?: boolean;
  draft?: any;
  /** the theme the fake shell is in; the frame URL carries it, as in the app */
  theme?: "dark" | "light";
  /** a custom theme's `--pinrail-*` colours, on the frame URL as in the app */
  tokens?: Record<string, string>;
  /** the plugin's own settings, every key the manifest declares */
  settings?: Settings;
  /** files the review carries, by name: a path (relative to the plugin
   *  folder) or `{ path, media_type }`. A fixture's own `attachments` are
   *  served without this. */
  attachments?: Record<string, string | { path: string; media_type?: string }>;
  /** offer dictation to the view: "dictation" is listed in `init.capabilities`,
   *  and the test sends text with `say()` */
  dictation?: boolean;
  /** the app's shortcuts that the view sends to it, as `init.app_keys`:
   *  `["n", "shift+c"]` */
  appKeys?: string[];
};

export type Message = PluginMessage;

export type MountedPlugin = {
  frame: FrameLocator;
  messages(): Promise<Message[]>;
  /** the latest `submit`, once more than `after` submits have been posted;
   *  throws when it does not pass the plugin's decision_schema, as the app
   *  would refuse it, unless `{ valid: false }` */
  nextSubmit(after?: number, options?: { valid?: boolean }): Promise<any>;
  lastDraft(): Promise<any>;
  /** the label the view last asked the shell's hand-over button to show */
  lastStatus(): Promise<string | null>;
  /** the last link the view asked the shell to open */
  lastOpen(): Promise<string | null>;
  /** the last setting the view asked the shell to keep, as a patch */
  lastSettingsSet(): Promise<Settings | null>;
  /** what the view copied, in order, when its manifest declares the
   *  "clipboard" capability: its text, or an image the review carries */
  copied(): Promise<({ text: string } | { image: string; media_type: string; size: number })[]>;
  /** the plugin's settings changed in the app: sends them as they stand */
  settings(values: Settings): Promise<void>;
  /** a declared shortcut pressed while the shell had focus: "j", "shift+a";
   *  throws for a key the manifest does not declare, or one the app keeps
   *  for itself (cmd+ and ctrl+ ones, [, ], escape, ?), as the app would
   *  never forward it */
  sendKey(combo: string): Promise<void>;
  send(msg: Record<string, any>): Promise<void>;
  sendViolations(errors: { path: string; message: string }[]): Promise<void>;
  sendSubmitted(decision: Review["decision"]): Promise<void>;
  /** the hand-over button: asks the view for its decision, as the app does,
   *  and waits for the view to answer; false when there was nothing to ask,
   *  such as a read-only view. The view's answer is in `nextSubmit()`, and
   *  the test replies to it. */
  collect(): Promise<boolean>;
  /** the whole hand-over, as the app does it: the decision the view
   *  returned, checked against the plugin's decision schema and accepted;
   *  the violations of one the schema refuses; `deferred` when the view
   *  returned nothing; `asked: false` when there was nothing to ask */
  handOver(): Promise<
    | { decision: { data: any; decided_by: string; decided_at: string } }
    | { violations: { path: string; message: string }[] }
    | { deferred: true }
    | { asked: false }
  >;
  /** holds the frame at a height, so a view taller than that has to scroll */
  setFrameHeight(px: number): Promise<void>;
  /** sends the text recognised so far in the view's dictation, as the app's
   *  recogniser would. Waits briefly for a dictation to start, and throws if
   *  the view started none. Requires mounting with `dictation: true`. */
  say(text: string): Promise<void>;
  /** ends the view's dictation as the recogniser would, with `error` when given */
  endDictation(error?: string): Promise<boolean>;
  /** whether a dictation the view requested is active */
  dictating(): Promise<boolean>;
  /** re-sends init with the last draft, as the shell does after a reload */
  reinit(overrides?: Partial<MountOptions>): Promise<void>;
  reload(): Promise<void>;
};

/** A review envelope with defaults, from a fixture's partial review. */
export function reviewFrom(partial: Partial<Review> & Record<string, any>): Review;

/** A fixture file (`{ title, payload }`, or with a `decision`) as a review. */
export function fixture(file: string): Review;

/**
 * Mounts the plugin in `pluginDir` under the fake shell on `page`, sends
 * `init` from the options and hands back the frame and the shell's side of
 * the protocol.
 */
export function mountPlugin(page: Page, pluginDir: string, opts: MountOptions): Promise<MountedPlugin>;
