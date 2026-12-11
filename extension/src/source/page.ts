// source.js: the source lookup, installed in the page's own world under a
// symbol the page does not use, for the worker to call with a selector, and
// the detection of the page's framework, for the side panel.

import { detectFramework, lookupSourceMapped } from "./index";
import { FRAMEWORK_KEY, SOURCE_KEY } from "./types";

(globalThis as Record<symbol, unknown>)[Symbol.for(SOURCE_KEY)] = lookupSourceMapped;
(globalThis as Record<symbol, unknown>)[Symbol.for(FRAMEWORK_KEY)] = detectFramework;
