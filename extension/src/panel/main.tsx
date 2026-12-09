// The side panel's entry: it renders the panel into the page.

import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { reloadOnRebuild } from "../shared/devReload";
import { followTheme } from "../shared/theme";
import { Panel } from "./Panel";
import "../shared/page.css";
import "./panel.css";

followTheme();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Panel />
  </StrictMode>,
);

reloadOnRebuild({ page: true });
