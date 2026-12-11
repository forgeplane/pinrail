import { expect, test } from "vitest";
import panel from "../../../../../extension/src/panel/Framework.tsx?raw";
import { FRAMEWORK_ICONS } from "./frameworkIcons";

test("has an icon for each framework the extension's side panel shows", () => {
  const listed = [...panel.matchAll(/^ {2}(\w+): \{$/gm)].map((m) => m[1]);
  expect(listed.length).toBeGreaterThan(0);
  expect(Object.keys(FRAMEWORK_ICONS).sort()).toEqual(listed.sort());
});
