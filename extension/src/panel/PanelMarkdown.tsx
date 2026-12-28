// Markdown in the side panel, as the app shows it: a reply, a note or a
// message, with the picks, the reviews and the sessions it names as pills.

import { api, sessionLabel, type PickRef } from "@pinrail/client";
import type { MarkdownMode } from "@pinrail/markdown";
import { MarkdownBody, PickPillBody, type NamedRef } from "@pinrail/thread";
import { useEffect, useState } from "react";
import { AppLink } from "./AppLink";
import { followMarkdownLink } from "./markdown";
import { SentPill } from "./SentPill";

// the names looked up, by id, for as long as the panel is open
const names = new Map<string, Promise<string | null>>();

function nameOf({ kind, token }: NamedRef): Promise<string | null> {
  const known = names.get(token);
  if (known) return known;
  const name =
    kind === "review"
      ? api.getReview(token).then((review) => review.title)
      : api.sessions({ q: token, limit: "5" }).then(({ sessions }) => {
          const session = sessions.find((s) => s.id === token);
          return session ? sessionLabel(session) : null;
        });
  const kept = name.catch(() => {
    // asked again the next time it shows, such as once the app is back
    names.delete(token);
    return null;
  });
  names.set(token, kept);
  return kept;
}

/** A review or a session by its name, or by its id while it has none. A
 *  review opens in the app, which has no address for a session. */
function NamedPill({ of, plain }: { of: NamedRef; plain: boolean }) {
  const { kind, token } = of;
  const [name, setName] = useState<string | null>(null);
  useEffect(() => {
    let current = true;
    void nameOf({ kind, token }).then((found) => current && setName(found));
    return () => {
      current = false;
    };
  }, [kind, token]);
  if (name === null) return <>{token}</>;
  if (plain || kind === "session") return <span className="ref-pill">{name}</span>;
  return (
    <AppLink className="ref-pill" href={`pinrail://reviews/${token}`}>
      {name}
    </AppLink>
  );
}

/** `inline` runs the text on in one line, for a button, and `plain` shows
 *  pills that cannot be clicked, for a tooltip. */
export function PanelMarkdown({
  text,
  mode,
  inline = false,
  plain = inline,
}: {
  text: string;
  mode: MarkdownMode;
  inline?: boolean;
  plain?: boolean;
}) {
  return (
    <MarkdownBody
      as={inline ? "span" : "div"}
      text={text}
      mode={mode}
      className={inline ? "message-inline" : "markdown"}
      onClick={(event) => followMarkdownLink(event.target as HTMLElement, event)}
      renderPick={(pick: PickRef) => (plain ? <PickPillBody pick={pick} /> : <SentPill pick={pick} />)}
      renderRef={(ref) => <NamedPill of={ref} plain={plain} />}
    />
  );
}
