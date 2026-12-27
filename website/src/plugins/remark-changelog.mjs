// The app's releases, read from CHANGELOG.md when the site builds, so that a
// new release shows without a change to the page. Written as
// `![alt](changelog:)` in a docs page. Each release has its version and date
// beside its changes. What was added is open, and security updates and long
// lists of other changes are folded.
// src/styles/changelog.css draws it.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { visit } from "unist-util-visit";

const changelog = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../CHANGELOG.md");

/** The hash of the changelog and of this file, given to the plugin as an
 *  option, so that a change to either renders the page again (see
 *  remark-tokens.mjs). */
export const changelogDigest = crypto
  .createHash("sha256")
  .update(fs.readFileSync(changelog))
  .update(fs.readFileSync(fileURLToPath(import.meta.url)))
  .digest("hex");

/** A list with more changes than this is folded. */
const SHORT = 8;
/** Whether a kind of change is folded, whatever its length. */
const FOLDED = { Added: false, Security: true };

const text = (value) => ({ type: "text", value });
/** An element that Markdown has no syntax for. */
const element = (hName, hProperties, children) => ({ type: "changelog", data: { hName, hProperties }, children });

const longDate = (date) =>
  new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });

/** Splits `nodes` at its headings of `depth`: each heading's text, and what follows it. */
function sections(nodes, depth, source) {
  const found = [];
  for (const node of nodes) {
    if (node.type === "heading" && node.depth === depth) {
      const { start, end } = node.position;
      found.push({ title: source.slice(start.offset, end.offset).replace(/^#+\s*/, ""), body: [] });
    } else found.at(-1)?.body.push(node);
  }
  return found;
}

/** One kind of change of a release, such as Added. */
function group({ title, body }, id) {
  const heading = {
    type: "heading",
    depth: 3,
    children: [text(title)],
    data: { hProperties: { id: `${id}-${title.toLowerCase().replace(/[^a-z0-9]+/g, "-")}` } },
  };
  const count = body.reduce((n, node) => n + (node.type === "list" ? node.children.length : 0), 0);
  if (title === "Highlights") return element("div", { className: ["pr-release-highlights"] }, [heading, ...body]);
  if (!(FOLDED[title] ?? count > SHORT)) return element("div", { className: ["pr-release-group"] }, [heading, ...body]);
  return element("details", { className: ["pr-release-group"] }, [
    element("summary", {}, [heading, element("span", { className: ["pr-release-count"] }, [text(`${count}`)])]),
    ...body,
  ]);
}

export default function remarkChangelog() {
  const processor = this;
  return (tree) => {
    visit(tree, "paragraph", (node, index, parent) => {
      if (!parent || node.children.length !== 1 || node.children[0].url !== "changelog:") return;
      const source = fs.readFileSync(changelog, "utf8");
      const parsed = processor.parse(source);
      // the site's own pages, by the address the links validator checks
      visit(parsed, "link", (link) => {
        link.url = link.url.replace(/^https:\/\/pinrail\.dev(?=\/)/, "");
      });
      const releases = sections(parsed.children, 2, source)
        .filter(({ title }) => !/^\[Unreleased\]/i.test(title))
        .map(({ title, body }) => {
          const [, version, date] = title.match(/^\[([^\]]+)\] - (\d{4}-\d{2}-\d{2})$/) ?? [];
          if (!version) throw new Error(`CHANGELOG.md: "${title}" is not "[<version>] - <YYYY-MM-DD>"`);
          const id = version.replace(/[^0-9A-Za-z]+/g, "-");
          const at = body.findIndex((n) => n.type === "heading");
          const intro = (at < 0 ? body : body.slice(0, at)).filter((n) => n.type !== "definition");
          return element("section", { className: ["pr-release"], "data-pagefind-weight": "0.2" }, [
            element("div", { className: ["pr-release-head"] }, [
              {
                type: "heading",
                depth: 2,
                data: { hProperties: { id } },
                children: [{ type: "link", url: `#${id}`, title: "Copy the link", children: [text(version)] }],
              },
              element("time", { dateTime: date }, [text(longDate(date))]),
            ]),
            element("div", { className: ["pr-release-body"] }, [
              ...intro,
              ...sections(body, 3, source).map((s) => group(s, id)),
            ]),
          ]);
        });
      parent.children.splice(index, 1, ...releases);
      return index + releases.length;
    });
  };
}
