import type { Review } from "../api/types";
export { age } from "@pinrail/client";

/** One formatter for every timestamp: making one is slow, and a long
 *  thread shows hundreds. */
const STAMP = new Intl.DateTimeFormat(undefined, {
  year: "numeric",
  month: "short",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

/** The full timestamp for titles and history rows. */
export function stamp(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return STAMP.format(d);
}

const TIME = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" });

/** The time alone for a moment of today, and the full timestamp for an
 *  earlier one. */
export function timeOrStamp(iso: string): string {
  const d = new Date(iso);
  return d.toDateString() === new Date().toDateString() ? TIME.format(d) : stamp(iso);
}

const AND = new Intl.ListFormat("en", { type: "conjunction" });

/** "api, web, and docs": names, as a sentence lists them. */
export const listed = (names: string[]): string => AND.format(names);

/** "2.6 MB", "340 KB", "12 bytes": a file's size, as people read one. */
export function size(bytes: number): string {
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} ${bytes === 1 ? "byte" : "bytes"}`;
}

/** ".glb, .gltf, up to 50 MB each, at most 3 files": the files a plugin accepts beside a payload. */
export function takes(rules: { accept: string[]; max_size?: number; max_count?: number }): string {
  const limits = [
    rules.max_size ? `up to ${size(rules.max_size)} each` : null,
    rules.max_count ? `at most ${rules.max_count} ${rules.max_count === 1 ? "file" : "files"}` : null,
  ].filter(Boolean);
  return `${rules.accept.join(", ")}${limits.length ? `, ${limits.join(", ")}` : ""}`;
}

/** When an ended review ended: decided, withdrawn, discarded or expired. */
export function settledAt(
  review: Pick<Review, "decision" | "withdrawn_at" | "discarded_at" | "expires_at">,
): string | null | undefined {
  return review.decision?.decided_at ?? review.withdrawn_at ?? review.discarded_at ?? review.expires_at;
}

/** A place in a list as words: 1st, 2nd, 3rd, 11th, 22nd. */
export function ordinal(n: number): string {
  const suffix = n % 100 >= 11 && n % 100 <= 13 ? "th" : (["th", "st", "nd", "rd"][n % 10] ?? "th");
  return `${n}${suffix}`;
}

/** A count with its noun, such as 1 review or 3 reviews. */
export const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
