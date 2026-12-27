// The site: the landing page at /, the docs under /docs from the markdown
// in ../docs. Starlight renders the docs; the landing page is its own.
import { fileURLToPath } from "node:url";
import { previewFor } from "./src/components/social/cards.ts";
import { defineConfig } from "astro/config";
import starlight from "@astrojs/starlight";
import starlightLinksValidator from "starlight-links-validator";
import tailwindcss from "@tailwindcss/vite";
import { unified } from "@astrojs/markdown-remark";
import remarkMermaid from "./src/plugins/remark-mermaid.mjs";
import remarkDiagram from "./src/plugins/remark-diagram.mjs";
import remarkScreenshots from "./src/plugins/remark-screenshots.mjs";
import remarkVideo from "./src/plugins/remark-video.mjs";
import remarkKbd from "./src/plugins/remark-kbd.mjs";
import remarkTableNames from "./src/plugins/remark-table-names.mjs";
import remarkPageSlug from "./src/plugins/remark-page-slug.mjs";
import remarkContract from "./src/plugins/remark-contract.mjs";
import remarkTokens, { stylesheetDigest } from "./src/plugins/remark-tokens.mjs";
import remarkExamples from "./src/plugins/remark-examples.mjs";
import remarkChangelog, { changelogDigest } from "./src/plugins/remark-changelog.mjs";
import remarkSteps from "./src/plugins/remark-steps.mjs";

const docsPreview = previewFor("/docs/");
const docsImage = new URL(docsPreview.path, "https://pinrail.dev").href;

export default defineConfig({
  site: "https://pinrail.dev",
  // the landing page's old addresses and moved docs pages
  redirects: {
    "/review": "/reviews/",
    "/new": "/",
    "/docs/using/browser-extension": "/docs/browser/",
  },
  vite: {
    plugins: [tailwindcss()],
    // the dev server may serve the promo video and the sessions post's
    // videos from the repository's agent-docs, before they are on
    // media.pinrail.dev (videos.mjs, the post's Clip.astro)
    server: {
      fs: {
        allow: [
          ".",
          fileURLToPath(new URL("../agent-docs/promo-video/out", import.meta.url)),
          fileURLToPath(new URL("../agent-docs/blog-sessions", import.meta.url)),
          fileURLToPath(new URL("../agent-docs/blog-run-agents", import.meta.url)),
        ],
      },
    },
  },
  // unified, so the docs' ```mermaid blocks become diagrams, diagram: images
  // the drawings in src/diagrams, screenshot: images the app in the reader's
  // theme, and contract: images a plugin's
  // manifest and schemas; Starlight adds its
  // own plugins (asides, heading links) to the same processor
  markdown: {
    processor: unified({
      remarkPlugins: [
        remarkPageSlug,
        // first, so that the others see the changelog as part of its page
        [remarkChangelog, { changelog: changelogDigest }],
        remarkMermaid,
        remarkDiagram,
        remarkScreenshots,
        remarkVideo,
        remarkKbd,
        remarkTableNames,
        remarkContract,
        [remarkTokens, { stylesheet: stylesheetDigest }],
        remarkExamples,
        remarkSteps,
      ],
    }),
  },
  integrations: [
    starlight({
      disable404Route: true, // src/pages/404.astro handles missing pages site-wide
      title: "Pinrail",
      description: "A desktop app for working with coding agents.",
      // a link to a page or heading that does not exist fails the build, in
      // the docs and in blog posts; the landing, browser and download pages and the
      // blog's posts are the site's own pages, which it cannot see into, and
      // the docs name the local server's address on purpose
      plugins: [
        starlightLinksValidator({ exclude: ["/", "/browser/", "/download/", "/blog/**"], errorOnLocalLinks: false }),
      ],
      customCss: [
        "./src/styles/docs.css",
        "./src/styles/terminal.css",
        "./src/styles/steps.css",
        "./src/styles/changelog.css",
      ],
      // the docs live beside the code, so Starlight's asides and heading links
      // must reach them there; blog posts get the same asides (:::note)
      markdown: { processedDirs: ["../docs", "./src/content/blog"] },
      components: {
        Header: "./src/components/docs/Header.astro",
        Sidebar: "./src/components/docs/Sidebar.astro",
        SiteTitle: "./src/components/docs/SiteTitle.astro",
        ThemeSelect: "./src/components/ThemeToggle.astro",
        Pagination: "./src/components/docs/Pagination.astro",
      },
      head: [
        { tag: "script", attrs: { src: "/docs.js", defer: true } },
        { tag: "meta", attrs: { name: "twitter:image", content: docsImage } },
        { tag: "meta", attrs: { name: "twitter:image:alt", content: docsPreview.alt } },
        // the link preview's image; Starlight sets the page's own title and description
        { tag: "meta", attrs: { property: "og:image", content: docsImage } },
        { tag: "meta", attrs: { property: "og:image:width", content: "1200" } },
        { tag: "meta", attrs: { property: "og:image:height", content: "630" } },
        { tag: "meta", attrs: { property: "og:image:alt", content: docsPreview.alt } },
        {
          tag: "link",
          attrs: {
            rel: "stylesheet",
            href: "https://fonts.googleapis.com/css2?family=Geist:wght@400..800&family=Newsreader:ital,opsz,wght@0,6..72,400..700;1,6..72,400..600&family=JetBrains+Mono:wght@400..600&display=swap",
          },
        },
      ],
      // code in the site's colours: the terminal's warm dark, and the paper
      expressiveCode: {
        themes: ["vitesse-dark", "vitesse-light"],
        // commands and code stay readable on both backgrounds
        minSyntaxHighlightingColorContrast: 7,
        styleOverrides: {
          borderRadius: "10px",
          borderColor: ({ theme }) => (theme.type === "dark" ? "#34302b" : "#ddd4c3"),
          codeBackground: ({ theme }) => (theme.type === "dark" ? "#161412" : "#fffdf8"),
          codeFontFamily: "'JetBrains Mono', ui-monospace, monospace",
          codeFontSize: "0.84rem",
          codeLineHeight: "1.7",
          uiFontFamily: "Geist, system-ui, sans-serif",
          textMarkers: {
            markBackground: ({ theme }) => (theme.type === "dark" ? "#e5694f22" : "#cf3a1f14"),
            markBorderColor: ({ theme }) => (theme.type === "dark" ? "#e5694f" : "#cf3a1f"),
          },
          frames: {
            editorTabBarBackground: ({ theme }) => (theme.type === "dark" ? "#201d1a" : "#f2ece1"),
            editorActiveTabBackground: ({ theme }) => (theme.type === "dark" ? "#161412" : "#fffdf8"),
            editorActiveTabIndicatorTopColor: "#cf3a1f",
            editorActiveTabIndicatorBottomColor: "transparent",
            // a terminal is dark in both themes, as the site draws its terminals
            terminalTitlebarBackground: "#2a2723",
            terminalBackground: "#1c1a17",
            terminalTitlebarDotsForeground: "#4a453e",
            terminalTitlebarForeground: "#928a7c",
            terminalTitlebarBorderBottomColor: "#34302b",
            frameBoxShadowCssValue: "none",
          },
        },
      },
      social: [{ icon: "github", label: "GitHub", href: "https://github.com/forgeplane/pinrail" }],
      sidebar: [
        {
          label: "Getting started",
          items: [
            { label: "Introduction", slug: "docs" },
            "docs/getting-started/install",
            "docs/getting-started/first-review",
            "docs/changelog",
          ],
        },
        {
          label: "Concepts",
          items: [
            "docs/concepts/overview",
            "docs/concepts/reviews",
            "docs/concepts/sessions",
            "docs/concepts/terminal-host",
            "docs/concepts/work-items",
            "docs/concepts/plugins",
            "docs/concepts/trust",
          ],
        },
        {
          label: "Using Pinrail",
          items: [
            "docs/using/inbox",
            "docs/using/sessions",
            "docs/using/terminals",
            "docs/using/remote-hosts",
            "docs/using/reviews",
            "docs/using/work-items",
            "docs/using/projects",
            "docs/using/workspaces",
            "docs/using/delegation",
            "docs/using/installing-plugins",
            "docs/using/settings",
            "docs/using/themes",
            "docs/using/notifications",
            "docs/using/privacy",
          ],
        },
        {
          label: "For agents",
          items: ["docs/agents/supported", "docs/agents/instructing", "docs/agents/cli", "docs/agents/workflows"],
        },
        {
          label: "Browser extension",
          items: [
            { label: "Overview", slug: "docs/browser" },
            "docs/browser/picking",
            "docs/browser/recording",
            "docs/browser/inspecting",
            "docs/browser/automation",
            "docs/browser/security",
          ],
        },
        {
          label: "Plugins",
          items: [
            { label: "Overview", slug: "docs/plugins" },
            "docs/plugins/list",
            "docs/plugins/feedback",
            "docs/plugins/code-review",
            "docs/plugins/change-map",
            "docs/plugins/image",
            "docs/plugins/markdown",
            "docs/plugins/more",
          ],
        },
        {
          label: "Building plugins",
          items: [
            "docs/building/writing",
            "docs/building/design",
            "docs/building/settings-and-keys",
            "docs/building/frameworks",
            "docs/building/testing",
            "docs/building/protocol",
            "docs/building/publishing",
          ],
        },
        { label: "Reference", items: ["docs/reference/cli", "docs/reference/settings", "docs/reference/manifest"] },
      ],
    }),
  ],
});
