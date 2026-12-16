// What both versions of the page say, so the review and the classic page
// never drift apart on a fact.
// the plugins' views as `mise run screenshots` makes them, in the site's light
// and dark themes
import review from "../../assets/screenshots/review-view-light.png";
import reviewDark from "../../assets/screenshots/review-view-dark.png";
import dbSchema from "../../assets/screenshots/db-schema-view-light.png";
import dbSchemaDark from "../../assets/screenshots/db-schema-view-dark.png";
import canvas from "../../assets/screenshots/canvas-view-light.png";
import canvasDark from "../../assets/screenshots/canvas-view-dark.png";
import list from "../../assets/screenshots/list-view-light.png";
import listDark from "../../assets/screenshots/list-view-dark.png";
import feedback from "../../assets/screenshots/feedback-view-light.png";
import feedbackDark from "../../assets/screenshots/feedback-view-dark.png";
import image from "../../assets/screenshots/image-view-light.png";
import imageDark from "../../assets/screenshots/image-view-dark.png";
import audio from "../../assets/screenshots/audio-view-light.png";
import audioDark from "../../assets/screenshots/audio-view-dark.png";
import visualDiff from "../../assets/screenshots/visual-diff-view-light.png";
import visualDiffDark from "../../assets/screenshots/visual-diff-view-dark.png";
import video from "../../assets/screenshots/video-view-light.png";
import videoDark from "../../assets/screenshots/video-view-dark.png";
import model from "../../assets/screenshots/model-view-light.png";
import modelDark from "../../assets/screenshots/model-view-dark.png";
// the hero window's views, each at the pane's width and its whole length, as
// e2e/screenshots/hero.mjs makes them
import demoReview from "../../assets/hero/review.png";
import demoReviewDark from "../../assets/hero/review-dark.png";
import demoImage from "../../assets/hero/image.png";
import demoImageDark from "../../assets/hero/image-dark.png";
import demoFeedback from "../../assets/hero/feedback.png";
import demoFeedbackDark from "../../assets/hero/feedback-dark.png";
import demoAudio from "../../assets/hero/audio.png";
import demoAudioDark from "../../assets/hero/audio-dark.png";
import demoList from "../../assets/hero/list.png";
import demoListDark from "../../assets/hero/list-dark.png";
import demoVideo from "../../assets/hero/video.png";
import demoVideoDark from "../../assets/hero/video-dark.png";

export const repo = "https://github.com/forgeplane/pinrail";
export const releases = `${repo}/releases`;
/** The newest release's installers. Their names carry no version (the
 *  release workflow's releaseAssetNamePattern), so a link never goes stale. */
const latest = `${releases}/latest/download`;
export const downloads = {
  mac: `${latest}/pinrail-app-universal.dmg`,
  appimage: `${latest}/pinrail-app-amd64.AppImage`,
  deb: `${latest}/pinrail-app-amd64.deb`,
  rpm: `${latest}/pinrail-app-x86_64.rpm`,
  // Linux on ARM64, in each format's own name for the architecture
  appimageArm: `${latest}/pinrail-app-aarch64.AppImage`,
  debArm: `${latest}/pinrail-app-arm64.deb`,
  rpmArm: `${latest}/pinrail-app-aarch64.rpm`,
  windows: `${latest}/pinrail-app-x64.exe`,
  windowsArm: `${latest}/pinrail-app-arm64.exe`,
};
/** Every download, one system a card. */
export const downloadPage = "/download/";
export const chromeWebStore =
  "https://chromewebstore.google.com/detail/pinrail/njhbicmfpplaomkcjfhilpoalfbcgkjp";

export const agents = [
  { name: "Claude Code", icon: "claude" },
  { name: "Codex", icon: "codex" },
  { name: "Cursor", icon: "cursor" },
  { name: "Gemini CLI", icon: "gemini" },
  { name: "OpenCode", icon: "opencode" },
  { name: "Kimi", icon: "kimi" },
];

// How a waiting command ends, by its exit code; 5 is the person saying stop.
export const codes = [
  ["0", "Decided. The decision is on stdout, and in --decision-out if given."],
  ["3", "Withdrawn by the agent, or expired, before anyone decided."],
  ["4", "--timeout ran out. The review is still pending."],
  ["5", "Discarded: stop the work this review was gating."],
];

export const views = [
  {
    name: "Code review",
    plugin: "code-review",
    gist: "a diff and the agent's proposed comments",
    image: review,
    imageDark: reviewDark,
    detail:
      "The diff, with the agent's proposed comments on the lines they are about. Accept one with a note, reject the next with a reason.",
    alt: "Pinrail's code review view: a TypeScript diff with a finding accepted and a revision note being written.",
  },
  {
    name: "Database schemas",
    plugin: "db-schema",
    gist: "a schema change, drawn as its tables",
    image: dbSchema,
    imageDark: dbSchemaDark,
    detail:
      "The tables and their relationships, with what is new or changed marked. Comment on a table, a column or a relationship, and answer the agent's questions.",
    alt: "Pinrail's database schema view: six tables with the new and changed ones marked, a comment on a column, and a question being written on the invitations table.",
  },
  {
    name: "Pages & designs",
    plugin: "canvas",
    gist: "frames of a design to mark up, element by element",
    image: canvas,
    imageDark: canvasDark,
    detail:
      "The frames of a design side by side. Pin a comment to an element, and mark each frame approved or in need of changes.",
    alt: "Pinrail's canvas view: the three steps of a setup wizard, one approved, one marked for changes, with comments pinned to the email field and a button.",
  },
  {
    name: "Lists",
    plugin: "list",
    gist: "items with a verdict and a note each",
    image: list,
    imageDark: listDark,
    detail:
      "Findings, tasks, proposed actions: a verdict and a note on every item, grouped the way the agent sent them.",
    alt: "Pinrail's list view: dependency upgrades, some accepted, one held back with a reason.",
  },
  {
    name: "Questions",
    plugin: "feedback",
    gist: "questions, with the agent's recommendations",
    image: feedback,
    imageDark: feedbackDark,
    detail:
      "When the agent needs your call before it starts: choices with its recommendation, follow-ups, and room to qualify an answer.",
    alt: "Pinrail's feedback view: questions about an API change, answered, with a comment on one.",
  },
];

export const samples = [
  {
    name: "Images & illustrations",
    plugin: "image",
    gist: "images to box, pin and comment on",
    image,
    imageDark,
    detail:
      "Box a region or pin a point and say what to change. Each one goes back in pixels and in fractions of the image, ready for an inpainting pass.",
    alt: "Pinrail's image view: four illustrations in a rail, the favourite on the stage with a region boxed and a point pinned.",
  },
  {
    name: "3D models",
    plugin: "model-3d",
    gist: "3D models to orbit, with comments on their parts",
    image: model,
    imageDark: modelDark,
    detail:
      "Orbit each model under studio light, from set views and the agent's own. Click a part and say what to change; it goes back by the part's name, with the angle you saw it from.",
    alt: "The 3D model view: four desk lamps in a rail, one on the stage with a comment being written on its shade.",
  },
  {
    name: "Voice & audio",
    plugin: "audio",
    gist: "takes to hear, with their waveforms and transcripts",
    image: audio,
    imageDark: audioDark,
    detail:
      "The waveform and the transcript in sync. Comment on a word or a stretch, mark what to cut, and hear the take without the cuts.",
    alt: "The audio view: four voice takes, one open with its waveform, two comments, a cut and the transcript underneath.",
  },
  {
    name: "Before & after",
    plugin: "visual-diff",
    gist: "before and after, to check each fix",
    image: visualDiff,
    imageDark: visualDiffDark,
    detail:
      "Did the revision fix what you asked? Wipe, fade or diff the two, and mark each claimed fix fixed, partly or not fixed.",
    alt: "The before and after view: a pricing card with its changed areas boxed, and one requested fix marked not fixed.",
  },
  {
    name: "Video",
    plugin: "video",
    gist: "a video to comment on at a moment, over a stretch or on an area",
    image: video,
    imageDark: videoDark,
    detail:
      "Comment at a moment, over a stretch, or on an area of a frame, on the picture or on the sound. Each comment goes back with its time, its frame and its scene.",
    alt: "The video view: a promo five seconds in, an area of the frame boxed and commented, and a second comment at the same moment.",
  },
];

// What waits in the hero window's sidebar, oldest first as the app lists it;
// the titles and projects are the fixtures' the views were made from.
export const demo = [
  {
    plugin: "code-review",
    short: "Code review",
    icon: "git-pull-request",
    title: "Retry failed webhook deliveries with exponential backoff",
    repo: "northwind/api",
    workflow: "pr-review",
    ref: "#482",
    agent: "claude",
    age: "41m",
    image: demoReview,
    imageDark: demoReviewDark,
    alt: "The code review view: a diff of deliver.ts and backoff.ts, one finding accepted with a note being written, one rejected with a reason.",
  },
  {
    plugin: "image",
    short: "Illustration",
    icon: "image",
    title: "Empty inbox illustration — round 1",
    repo: "tern/web",
    workflow: "illustration",
    agent: "gemini",
    age: "34m",
    image: demoImage,
    imageDark: demoImageDark,
    alt: "The image view: four illustrations in a rail, the paper plane on the stage with two regions boxed and noted.",
  },
  {
    plugin: "feedback",
    short: "Questions",
    icon: "messages-square",
    title: "Pagination for the orders API: a few decisions first",
    repo: "northwind/api",
    workflow: "planning",
    ref: "ENG-1142",
    agent: "claude",
    age: "27m",
    image: demoFeedback,
    imageDark: demoFeedbackDark,
    alt: "The feedback view: questions about paginating an API, answered beside the agent's recommendations, with a comment on one.",
  },
  {
    plugin: "audio",
    short: "Voice takes",
    icon: "audio-lines",
    title: "Field Notes intro — voice takes",
    repo: "fieldnotes/episodes",
    workflow: "voiceover",
    agent: "opencode",
    age: "19m",
    image: demoAudio,
    imageDark: demoAudioDark,
    alt: "The audio view: four voice takes, one open with its waveform and transcript, two comments and a cut.",
  },
  {
    plugin: "list",
    short: "Upgrades",
    icon: "list-checks",
    title: "Dependency upgrades for web-app",
    repo: "northwind/web-app",
    workflow: "deps",
    agent: "renovate-agent",
    age: "12m",
    image: demoList,
    imageDark: demoListDark,
    alt: "The list view: dependency upgrades, the safe ones accepted, one held back with a reason.",
  },
  {
    plugin: "video",
    short: "Video",
    icon: "clapperboard",
    title: "Pinrail promo — the opening",
    repo: "pinrail/promo",
    workflow: "video",
    agent: "codex",
    age: "6m",
    image: demoVideo,
    imageDark: demoVideoDark,
    alt: "The video view: the promo five seconds in, an area of the frame boxed and commented, and a second comment at the same moment.",
  },
];
