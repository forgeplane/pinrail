// source.js: the source lookup, installed in the page's own world under a
// symbol the page does not use, for the worker to call with a selector.

import { lookupSourceMapped } from "./index";
import { SOURCE_KEY } from "./types";

(globalThis as Record<symbol, unknown>)[Symbol.for(SOURCE_KEY)] = lookupSourceMapped;
