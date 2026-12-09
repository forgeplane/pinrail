// What a pick's pill shows: the number the screenshot marks, a short label
// of the element, and its selector. @pinrail/thread draws the pill.

import type { PickRef } from "@pinrail/client";
import type { Pick } from "../shared/pick";
import { isHandWritten } from "../picker/selector";
import { describePick } from "./PickBar";

/** The most characters of a pill's label. */
const LABEL_MAX = 24;

const cut = (text: string) => (text.length > LABEL_MAX ? `${text.slice(0, LABEL_MAX - 1)}…` : text);

/**
 * A short name for a picked element: its tag with its id or first class,
 * or its tag and a few words of its text. A generated id or class is left
 * out, as the selector leaves it out. A region is a region.
 */
export function pickLabel(pick: Pick): string {
  if (pick.kind === "region") return "region";
  if (pick.id && isHandWritten(pick.id)) return cut(`${pick.tag}#${pick.id}`);
  const named = pick.classes.find(isHandWritten);
  if (named) return cut(`${pick.tag}.${named}`);
  const words = pick.text.trim().split(/\s+/).slice(0, 3).join(" ");
  return cut(words ? `${pick.tag} "${words}"` : `<${pick.tag}>`);
}

/**
 * What a pill stands for: its number, label and selector. A region has
 * no selector: it is named by its size and place on the page, and the
 * elements it covers are left to `pinrail browser picks`.
 */
export function pickRef(number: number, pick: Pick): PickRef {
  if (pick.kind === "region") {
    const { x, y, width, height } = pick.rect;
    const where = `(${Math.round(x + pick.scroll.x)}, ${Math.round(y + pick.scroll.y)})`;
    return { number, label: "region", selector: `Region ${Math.round(width)}×${Math.round(height)} at ${where}` };
  }
  return { number, label: pickLabel(pick), selector: describePick(pick) };
}
