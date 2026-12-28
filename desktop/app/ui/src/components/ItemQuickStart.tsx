// The button in a work item's panel that starts an agent on the item at
// once: the agent used most, in the folder of the item's repository used
// last, with the item's description, comments and files as its task. The
// new session claims the item. The arrow beside it changes the host, the
// agent and the folder.

import { ChevronDown, Play } from "lucide-react";
import { useRef, useState } from "react";
import type { ItemDetail } from "../api/types";
import { AgentIcon } from "@pinrail/agent-icons";
import { HostFolderField } from "./HostFolderField";
import { baseName } from "./NewSession";
import { PopoverMenu } from "./PopoverMenu";
import { Tooltip } from "./Tooltip";
import { useAgentStart } from "./useAgentStart";

export function ItemQuickStart({ item }: { item: ItemDetail }) {
  const agent = useAgentStart(item.repo);
  const { chosen, server, where } = agent;
  const [menu, setMenu] = useState<HTMLElement | null>(null);
  const [starting, setStarting] = useState(false);
  const [whole, setWhole] = useState<HTMLElement | null>(null);
  const more = useRef<HTMLButtonElement>(null);
  if (!agent.offered) return null;

  const start = async () => {
    if (starting || !agent.ready) return;
    const folder = await agent.folderToUse();
    if (!folder) {
      // no folder of the repository is known, and none can be asked for here
      if (!agent.canAsk) setMenu(more.current);
      return;
    }
    setStarting(true);
    try {
      await agent.start(item, folder);
    } finally {
      setStarting(false);
    }
  };

  const name = chosen?.name ?? "an agent";
  const place = server ? ` on ${server.name}` : "";
  const label = `Start ${name}${place}${!agent.ready || where ? "" : "…"}`;
  return (
    <span className="item-quick-start" ref={setWhole}>
      <Tooltip
        label={
          where
            ? server
              ? `Start ${name} for ${item.key} in ${baseName(where)}${place}`
              : `Start ${name} on ${item.key} in ${baseName(where)}`
            : `Choose a folder${place} for ${item.key}`
        }
        side="bottom"
      >
        <button type="button" aria-label={label} disabled={starting || !agent.ready} onClick={() => void start()}>
          <Play size={13} aria-hidden="true" />
          {chosen ? <AgentIcon requestedBy={chosen.id} size={13} /> : null}
          <span className="item-quick-start-label truncate">{label}</span>
        </button>
      </Tooltip>
      <button
        ref={more}
        type="button"
        className="item-quick-start-more"
        aria-label={agent.menuLabel}
        aria-haspopup="menu"
        aria-expanded={!!menu}
        onClick={(event) => {
          const button = event.currentTarget;
          if (!menu) agent.lookAgain();
          setMenu((open) => (open ? null : button));
        }}
      >
        <ChevronDown size={13} aria-hidden="true" />
      </button>
      {menu ? (
        <PopoverMenu anchor={menu} label={agent.menuLabel} entries={agent.entries} onClose={() => setMenu(null)} />
      ) : null}
      {agent.asking && whole ? <HostFolderField ask={agent.asking} anchor={whole} /> : null}
    </span>
  );
}
