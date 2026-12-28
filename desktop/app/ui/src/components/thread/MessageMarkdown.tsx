// A message or a prompt rendered as Markdown, with its line breaks.

import { MarkdownHtml } from "../MarkdownHtml";

/** `inline` runs the message on in one line, for a button: its links and
 *  pills cannot be clicked or focused. `inTooltip` does the same to the
 *  pills alone. */
export function MessageMarkdown({
  text,
  inline = false,
  inTooltip = false,
}: {
  text: string;
  inline?: boolean;
  inTooltip?: boolean;
}) {
  return (
    <MarkdownHtml
      as={inline ? "span" : "div"}
      mode="message"
      text={text}
      plainPills={inline || inTooltip}
      className={inline ? "message-inline" : "item-md thread-note-body message-markdown"}
    />
  );
}
