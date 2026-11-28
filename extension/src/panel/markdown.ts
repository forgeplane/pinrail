// Markdown an agent wrote, rendered for the side panel as the app renders
// it. Raw HTML is shown as text, and only web and mail links are kept, so
// nothing an agent writes runs here. Links open in a new tab.

import MarkdownIt from "markdown-it";

const md = new MarkdownIt({ html: false, linkify: true });
const LINK = /^(https?:|mailto:)/i;
md.validateLink = (url) => LINK.test(url.trim());
md.renderer.rules.link_open = (tokens, idx, options, _env, self) => {
  tokens[idx].attrSet("target", "_blank");
  tokens[idx].attrSet("rel", "noreferrer");
  return self.renderToken(tokens, idx, options);
};

export function renderMarkdown(text: string): string {
  return md.render(text);
}
