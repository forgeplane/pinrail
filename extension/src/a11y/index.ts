// a11y.js: the accessibility check, installed in the extension's own world
// of the page for the worker to call. The page's scripts do not see it, and
// the page's content security policy does not apply to it.

import { check } from "./check";
import { A11Y_KEY } from "./types";

(globalThis as Record<symbol, unknown>)[Symbol.for(A11Y_KEY)] = check;
