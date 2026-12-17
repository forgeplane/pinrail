export interface Card {
  label: string;
  title: string;
  accent: string;
  scene?: "sessions" | "work" | "browser" | "plugins" | "reviews" | "blog";
}

export const cards = {
  home: { label: "Open source desktop app", title: "Any coding agent.", accent: "You call the shots." },
  browser: { label: "Browser extension", title: "Your coding agent.", accent: "Inside Chrome.", scene: "browser" },
  sessions: { label: "Sessions", title: "Quit the app.", accent: "Agents keep going.", scene: "sessions" },
  reviews: { label: "Reviews", title: "Approve the patch.", accent: "Flag the risky line.", scene: "reviews" },
  "work-items": { label: "Work items", title: "Plan the work.", accent: "Let agents claim it.", scene: "work" },
  plugins: { label: "Plugin gallery", title: "A view for", accent: "every review.", scene: "plugins" },
  download: { label: "macOS · Linux · Windows", title: "Download", accent: "Pinrail." },
  blog: { label: "From the blog", title: "Building", accent: "Pinrail.", scene: "blog" },
  docs: { label: "Documentation", title: "Get started", accent: "with Pinrail.", scene: "work" },
} satisfies Record<string, Card>;

export function previewFor(pathname: string) {
  const section = pathname.split("/")[1];
  const key = Object.hasOwn(cards, section) ? (section as keyof typeof cards) : "home";
  const { label, title, accent } = cards[key];
  return { path: `/social/${key}.png`, alt: `Pinrail — ${label}. ${title} ${accent}` };
}
