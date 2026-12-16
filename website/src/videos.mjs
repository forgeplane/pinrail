// The videos the docs show, by the name a page gives after `video:`. The
// files are too large for the repository: each video and its poster are
// served from media.pinrail.dev. A file there is cached for a year, so a new
// cut gets a new name.

export const videos = {
  // the minute-long promo: in development it plays from the repository's
  // agent-docs, which are not committed; a build plays the uploaded copy
  promo: {
    src: "https://media.pinrail.dev/promo-v1.mp4",
    poster: "https://media.pinrail.dev/promo-v1-poster.jpg",
    local: "agent-docs/promo-video/out/pinrail-promo.mp4",
    localPoster: "agent-docs/promo-video/out/poster.png",
  },
  // the getting-started tour, narrated by Otto; its chapters are the times of
  // its chapters in pinrail-marketing, each with a line on what it shows
  "getting-started": {
    src: "https://media.pinrail.dev/getting-started-v1.mp4",
    poster: "https://media.pinrail.dev/getting-started-v1-poster.jpg",
    seconds: 195.5,
    label: "Watch the tour",
    chapters: [
      { at: 0, title: "Hello", detail: "Otto runs a few coding agents at once, in Pinrail." },
      { at: 8.93, title: "Run your agents", detail: "Start a session, then follow it in its terminal or its summary." },
      { at: 49.6, title: "Reviews", detail: "A code change as a diff, an image with boxes, a question with options." },
      { at: 109.83, title: "One inbox", detail: "Everything that needs you, then what your agents did." },
      { at: 131.3, title: "Work items", detail: "Tasks with sub-items and dependencies, started from anywhere." },
      { at: 156.67, title: "Many agents", detail: "The sidebar shows which agent needs you." },
      { at: 169.17, title: "Make it yours", detail: "Ask your agent to build a view for your kind of work." },
    ],
  },
  // the two-minute demo; its chapters are the times of its scenes, each with
  // a line on what it shows
  demo: {
    src: "https://media.pinrail.dev/demo-v1.mp4",
    poster: "https://media.pinrail.dev/demo-v1-poster.jpg",
    seconds: 118.5,
    label: "Watch the demo",
    chapters: [
      { at: 0, title: "An agent asks", detail: "It runs one command and waits for your decision." },
      { at: 26.56, title: "A code review", detail: "A diff, with the agent's findings on its lines." },
      { at: 49.87, title: "An image", detail: "Box the part to change and say what you want." },
      { at: 63.07, title: "A new round", detail: "The revision lands beside your earlier comments." },
      { at: 74.77, title: "A plugin of your own", detail: "Ask your agent to build a view for your work." },
    ],
  },
  // browser extension demos: the 1:15 overview and three focused clips
  "browser-launch": {
    src: "https://media.pinrail.dev/browser-launch-v1.mp4",
    poster: "https://media.pinrail.dev/browser-launch-poster-v1.jpg",
    seconds: 75.9,
    label: "Watch the demo",
    chapters: [
      {
        at: 0,
        title: "Pick and fix",
        detail: "Pick a React chart, jump straight to its component file, and update it live.",
      },
      {
        at: 22.3,
        title: "Replay a bug",
        detail: "Ask what happened and trace clicks straight to the failing server line.",
      },
      {
        at: 46.2,
        title: "Restyle a page",
        detail: "Run JavaScript on a live site with every command logged in the side panel.",
      },
    ],
  },
  "browser-pick": {
    src: "https://media.pinrail.dev/browser-pick-v1.mp4",
    poster: "https://media.pinrail.dev/browser-pick-poster-v1.jpg",
    seconds: 20.9,
    label: "Watch picking in action",
  },
  "browser-replay": {
    src: "https://media.pinrail.dev/browser-replay-v1.mp4",
    poster: "https://media.pinrail.dev/browser-replay-poster-v1.jpg",
    seconds: 22.5,
    label: "Watch action replay",
  },
  "browser-eval": {
    src: "https://media.pinrail.dev/browser-eval-v1.mp4",
    poster: "https://media.pinrail.dev/browser-eval-poster-v1.jpg",
    seconds: 24.9,
    label: "Watch live JavaScript",
  },
};
