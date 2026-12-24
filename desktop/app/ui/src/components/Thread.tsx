// An agent session's thread: the questions it asked, as the agent's
// messages, and the reviews it sent, oldest first. Questions are answered
// here, each with its chips or a reply box, and sent as a set.
import {
  ArrowDown,
  ChevronDown,
  Expand,
  GitBranch,
  MoreHorizontal,
  PanelRightClose,
  PanelRightOpen,
  Pencil,
  X,
} from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, useLocation, useNavigate, type To } from "react-router";
import { api, ApiError, errorMessage, inTauri } from "../api/client";
import { chooseFolder } from "./useAgentStart";
import { ResumeProblem } from "./session/ResumeProblem";
import { useToast } from "../state/toasts";
import { useNotice } from "../state/live";
import { elementOf, useElements } from "../lib/elements";
import { ElementTile } from "./ElementTile";
import type { Review, Session } from "../api/types";
import { age, stamp } from "../lib/format";
import { MOD, SHIFT, hasMod, isMac, modalOpen, isTyping } from "../lib/keys";
import { isViewToggle } from "../lib/terminalKeys";
import { carryRun, useSessionRun } from "./session/useSessionRun";
import { useSessionView } from "./session/useSessionView";
import { ViewSwitch } from "./session/ViewSwitch";
import { useSplit } from "./session/useSplit";
import { FailedStart } from "./session/FailedStart";
import { EndedRun } from "./session/EndedRun";
import { OpenInPinrail, ResumeButton, StopButton } from "./session/RunControls";
import { MovedRun } from "./session/MovedRun";
import { OutsideRun, type Outside } from "./session/OutsideRun";
import { SharedTabs } from "./session/SharedTabs";
import { WaitMark } from "./WaitMark";
import { runtime } from "../api/runtime";
import { MuteToggle } from "./MuteToggle";
import { sessionGrid } from "./session/startRun";
import { canOpenWhileRunning, canResume, resumeProblem } from "../lib/resume";
import { agentWorks, STATE_LABEL, stateOf } from "../lib/sidebarSessions";
import { useSessionList } from "../lib/useSessionList";
import { isStopKey } from "../lib/terminalKeys";
import { TerminalPane } from "./terminal/TerminalPane";
import { finder, type Finder, type Found } from "../lib/findText";
import { usePageFolder } from "../lib/pageFolder";
import { usePageRepo } from "../lib/pageRepo";
import { countFeature } from "../lib/usage";
import { FindBar, useFindBar } from "./FindBar";
import { useUrlParams } from "../lib/url";
import {
  timeline as entriesOf,
  entryKey,
  fromSession,
  newestRounds,
  sessionLabel,
  stageBeside,
  stages,
  waitsOnAgent,
  type Entry,
} from "../lib/sessions";
import { useSettings } from "../state/settings";
import { ItemOpener, itemPath, useItemLinkClick } from "./ItemChip";
import { ReviewOpener } from "./ReviewOpener";
import { SessionMenu } from "./SessionMenu";
import { AgentIcon, agentOf } from "@pinrail/agent-icons";
import { PopoverMenu } from "./PopoverMenu";
import { useDelegated } from "./thread/useDelegated";
import { useToggleArchive } from "./ArchiveButton";
import { PresenceChip } from "./PresenceChip";
import { SessionHost } from "./session/SessionHost";
import { PathHost } from "../lib/hosts";
import { useMarkSeen } from "./thread/useMarkSeen";
import { SessionItemPanel } from "./SessionItemPanel";
import { SidePanel } from "./SidePanel";
import { Tooltip } from "./Tooltip";
import { joinedStart, ThreadEntries } from "./thread/ThreadEntries";
import { WaitingLine, WorkingLine } from "./thread/runLines";
import { IdleComposer, MessageComposer } from "./thread/composers";
import { sentTexts } from "./thread/messageHistory";
import { ThreadDetails } from "./thread/ThreadDetails";
import { useSessionThread } from "./thread/useSessionThread";
import { KeepInPlace, useNewestFirst } from "./thread/useNewestFirst";
import { placeOf, useThreadScroll } from "./thread/useThreadScroll";
import { store, stored } from "./thread/storage";
import { useWindowKey } from "../lib/useWindowKey";
import { useResizableWidth } from "../lib/useResizableWidth";
import { useLatest } from "../lib/useLatest";
import { readStored } from "../lib/storage";
import { sessionOf, sessionPath } from "../lib/url";

/** Whether the session's details show beside the thread, and their width,
 *  stored on this machine. */
const DETAILS_SHOWN = "pinrail.thread.details";
/** The session header's and the terminal bar's heights. */
const HEAD_HEIGHT = 72;
const TERMINAL_BAR_HEIGHT = 26;
/** Whether a side panel shows the session's details, which it hides at first. */
const DETAILS_SHOWN_PANEL = "pinrail.thread.panel-details";
const DETAILS_WIDTH = "pinrail.thread.detailsWidth";
const DETAILS_MIN = 220;
const DETAILS_MAX = 520;

type ThreadProps = {
  /** the questions opened, which the thread shows within their session */
  focus?: Review;
  /** the session to show, when it is not the focus's */
  session?: { agent: string; id: string };
  inPanel?: boolean;
  onClose?: () => void;
  /** called with the session each time it is loaded */
  onSession?: (session: Session) => void;
  /** called when the session's run goes on in another session, as after
   *  /clear, with that session and the view shown, for the page to follow */
  onMoved?: (session: { agent: string; id: string }, view: string) => void;
  /** the start of a stage to open the thread at, by its status's id */
  stage?: number;
  /** a question of the session to open the thread at, by its review's id */
  question?: string;
  /** the review shown in the side panel beside the thread, when reviews
   *  open in a panel: the session's page passes it */
  reviewPanel?: (panel: ReviewPanelProps) => ReactNode;
};

/** What the side panel beside a thread needs to show a review. */
export type ReviewPanelProps = {
  id: string;
  /** the link to another round of the review */
  linkTo: (id: string) => To;
  /** the review was decided or discarded */
  onEnded: () => void;
  onClose: () => void;
};

export { sessionOf, sessionPath };

/** Below this width, a session page hides its details at first, and
 *  shows them over the thread when asked, so the terminal keeps its width. */
export const NARROW_PAGE = 900;

/** The space a session page's terminal has in the main area `main`: less
 *  the header and the terminal bar, and the details when they are shown
 *  beside it. */
export function terminalArea(main: DOMRect): { width: number; height: number } {
  const beside = main.width >= NARROW_PAGE && stored(DETAILS_SHOWN) !== "hidden";
  const details = beside ? Number(readStored(DETAILS_WIDTH)) || 280 : 0;
  return {
    width: Math.max(0, main.width - details),
    height: Math.max(0, main.height - HEAD_HEIGHT - TERMINAL_BAR_HEIGHT),
  };
}

/** Where each session's thread was left, by `agent/id`, the newest last. */
const places = new Map<string, { key: string; offset: number }>();
const PLACES_KEPT = 50;

export function Thread({
  focus,
  session: given,
  inPanel = false,
  onClose,
  onSession,
  onMoved,
  stage,
  question,
  reviewPanel,
}: ThreadProps) {
  const { settings: prefs } = useSettings();
  const [params, updateParams, currentParams] = useUrlParams();
  // with reviews opening in a panel, ?review= names the review shown beside
  // the thread, in place of the session's details
  const panelMode = !!reviewPanel && prefs.inbox.open_in === "panel";
  const openReview = panelMode ? params.get("review") : null;
  // and ?item= the work item shown there, as a review is
  const openItem = panelMode ? params.get("item") : null;
  /** Shows a review beside the thread, or closes it with null, which shows
   *  again the item it was opened from. A review shown in place of
   *  another, or of an item, replaces its history entry. */
  const showReview = useCallback(
    (id: string | null, options?: { replace?: boolean }) =>
      updateParams(
        (next) => {
          if (id) {
            next.delete("item");
            next.set("review", id);
          } else next.delete("review");
        },
        {
          replace: options?.replace ?? (!!id && (currentParams().has("review") || currentParams().has("item"))),
        },
      ),
    [updateParams, currentParams],
  );
  /** Shows a work item beside the thread, or closes the panel with null. */
  const showItem = useCallback(
    (key: string | null) =>
      updateParams(
        (next) => {
          next.delete("review");
          if (key) next.set("item", key);
          else next.delete("item");
        },
        { replace: !!key && (currentParams().has("review") || currentParams().has("item")) },
      ),
    [updateParams, currentParams],
  );
  const onItemLink = (event: React.MouseEvent, key: string) => {
    if (!panelMode || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    showItem(key);
  };
  /** Where a link to a review goes: the panel, or the review's page. */
  const reviewTo = useCallback(
    (id: string): To => {
      if (!panelMode) return `/reviews/${id}`;
      const next = new URLSearchParams(params);
      next.set("review", id);
      return { search: `?${next}` };
    },
    [panelMode, params],
  );
  /** A plain click on a review's link, which opens it in the panel. */
  const openFromLink = useCallback(
    (event: React.MouseEvent, id: string) => {
      if (!panelMode || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      showReview(id);
    },
    [panelMode, showReview],
  );
  const body = useRef<HTMLDivElement>(null);
  const named = given ?? (focus ? sessionOf(focus) : null);
  const {
    session,
    rename,
    items,
    statuses,
    messages,
    comments,
    itemEvents,
    turns,
    error,
    load,
    sessionItems,
    loaded,
    kept,
  } = useSessionThread(named, focus, onSession);
  // where the person left this session's thread, when it opens as it was
  // shown then, at no question or stage
  const placeKey = named ? `${named.agent}/${named.id}` : null;
  // a message goes to the session by Pinrail's id: an old address names it
  // by its agent's own id until the session has loaded
  const composeTo = session ? { agent: session.agent, id: session.id } : named?.id.startsWith("ses_") ? named : null;
  const [place] = useState(() => (kept && placeKey && !focus && !stage ? places.get(placeKey) : undefined));
  useMarkSeen(session);
  // a session's thread, on its page or in a side panel, shows its live
  // run's terminal beside the summary; a review's thread does not
  const ofSession = !focus;
  const {
    live,
    failed,
    ended,
    runs,
    movedTo,
    reload: reloadRuns,
    loaded: runsLoaded,
  } = useSessionRun(ofSession ? named : null, true);
  const terminal = live?.terminal ?? null;
  // the sessions its agent started, messaged and stopped
  const delegated = useDelegated(named);
  // until its runs have loaded, whether it runs in Pinrail is not known: the
  // terminal's place shows that it loads, and nothing offers to open or
  // resume it
  const runsLoading = ofSession && !!named && !runsLoaded;
  // a stopped session can be resumed in Pinrail, also one that ran outside it
  const resumable = !runsLoading && ofSession && canResume(session, runs);
  // the run went on in another session, as after /clear, and the terminal
  // with it
  const movedOn = !live && movedTo?.session ? movedTo.session : null;
  // one still running in another terminal can be opened here, after a
  // warning, unless what runs is Pinrail's run, which went on elsewhere
  const openable = !runsLoading && ofSession && !movedOn && canOpenWhileRunning(session, runs);
  // without hooks, nothing tells whether it still runs there
  const unsure = openable && !session?.presence;
  const [askingOpen, setAskingOpen] = useState(false);
  // a session Pinrail never ran: its Terminal view says why it has no
  // terminal or Stop here, and offers to open or resume it where it can
  const outside: Outside | null =
    runsLoading || !ofSession || !session || movedOn
      ? null
      : openable
        ? "open"
        : runs.length > 0
          ? null
          : resumable
            ? "resume"
            : !session.presence
              ? "statuses"
              : session.presence.state === "stopped"
                ? "stopped"
                : "running";
  // a run that ended shows how in the terminal's place
  const hasTerminalView = runsLoading || !!terminal || !!failed || !!ended || !!movedOn || !!outside;
  const { view, choose: chooseView, toggle: toggleView, switches } = useSessionView(named, hasTerminalView);
  // the run goes on in another session, as after /clear: the page follows
  // its terminal there
  useNotice((notice) => {
    const to = notice.kind === "run_bound" ? notice.run?.session : null;
    const from = notice.run?.previous;
    if (!ofSession || !named || !to || !from || !onMoved) return;
    if (from.agent !== named.agent || from.id !== named.id || to.id === named.id) return;
    carryRun(named, to);
    onMoved(to, view);
  });
  const [resuming, setResuming] = useState(false);
  // why the last resume did not happen, for the session it was of
  const sessionKey = named ? `${named.agent}/${named.id}` : null;
  const [resumeFailure, setResumeFailure] = useState<{
    key: string | null;
    message: string;
    /** the session's folder is gone, so another can be chosen */
    folderGone: boolean;
  } | null>(null);
  const shownFailure = resumeFailure?.key === sessionKey ? resumeFailure : null;
  const resumeError = shownFailure?.message ?? null;
  /** Resumes the session; in `folder` when the person chose another. */
  const resume = async (anyway = false, folder?: string) => {
    if (!named) return;
    setResuming(true);
    setResumeFailure(null);
    try {
      await runtime.resume(named, { ...(await sessionGrid()), local_id: crypto.randomUUID(), anyway, folder });
      reloadRuns();
      chooseView("terminal");
    } catch (e) {
      setResumeFailure({
        key: sessionKey,
        message: resumeProblem(e, folder ?? runs[0]?.folder ?? session?.folder ?? null),
        folderGone: e instanceof ApiError && e.kind === "folder_missing",
      });
    } finally {
      setResuming(false);
    }
  };
  const resumeElsewhere = async () => {
    const folder = await chooseFolder();
    if (folder) await resume(false, folder);
  };
  // the terminal over the summary, or under it in the split
  const showTerminal = view === "terminal" && hasTerminalView;
  const split = view === "split" && hasTerminalView;
  // the ended run in the terminal's place offers Resume, so the header does not
  const endedShown =
    (showTerminal || split) && !runsLoading && !terminal && !failed && !movedOn && !openable && !!ended && resumable;
  const splitRows = useSplit();
  const showTerminalRef = useLatest(showTerminal);
  // what a live run's agent waits for the person to do, if anything
  const wait = session?.presence?.state === "needs_input" ? session.presence.wait : null;
  // what a live run's agent waits for in its terminal: a permission, or
  // an answer to a question it asks there
  const waitingFor = live ? wait : null;
  // Stop asks first while the agent works, and always from its key
  const [askingStop, setAskingStop] = useState(false);
  const sessionNow = useLatest(session);
  // asked when Stop is pressed
  const working = () => !!sessionNow.current && agentWorks(sessionNow.current);
  useWindowKey(
    (event) => {
      if (!isStopKey(event, isMac) || modalOpen()) return;
      event.preventDefault();
      event.stopPropagation();
      setAskingStop(true);
    },
    { capture: true, enabled: !!live },
  );
  // Ctrl+` and MOD+Shift+T switch the view, before the terminal sees them,
  // so it never keeps the keyboard
  useWindowKey(
    (event) => {
      if (!isViewToggle(event, isMac) || modalOpen()) return;
      event.preventDefault();
      event.stopPropagation();
      toggleView();
    },
    { capture: true, enabled: hasTerminalView },
  );
  // what the session holds now, in its header
  const held = sessionItems.filter(
    (i) => i.status === "in_progress" && i.claim?.agent === named?.agent && i.claim?.session === named?.id,
  );
  const navigate = useNavigate();
  // renaming the session in its header, which Rename in a session's menu
  // elsewhere asks for as it opens the page
  const routed = useLocation();
  const elements = useElements();
  // the element the session is named after, while Settings shows it
  const element = prefs.appearance.element_tiles ? elementOf(elements, session?.element) : null;
  const asksRename = (routed.state as { rename?: boolean } | null)?.rename === true;
  const [renaming, setRenaming] = useState(asksRename);
  const [routedKey, setRoutedKey] = useState(routed.key);
  if (routed.key !== routedKey) {
    setRoutedKey(routed.key);
    if (asksRename) setRenaming(true);
  }
  // the request is answered: a reload or Back does not ask again
  useEffect(() => {
    if (asksRename) navigate(`${routed.pathname}${routed.search}`, { replace: true, state: null });
  }, [asksRename, routed.pathname, routed.search, navigate]);
  // a side panel has details only for a question asked in a session
  const hasDetails = !inPanel || !!named;

  // the questions the keys and the chat box answer: those picked, else the
  // ones opened, else the first waiting
  const [picked, setPicked] = useState<string | null>(question ?? null);
  const active = useMemo(() => {
    const waitingQuestions = (id: string | null | undefined) =>
      !!id && items.some((r) => r.id === id && r.kind === "question" && r.status === "pending");
    if (waitingQuestions(picked)) return picked;
    if (waitingQuestions(focus?.id)) return focus!.id;
    return items.find((r) => r.kind === "question" && r.status === "pending")?.id ?? null;
  }, [items, focus, picked]);
  // where the active questions put their chat box, under the timeline
  const [footer, setFooter] = useState<HTMLDivElement | null>(null);
  // switching to the summary puts the focus in its chat box
  useEffect(() => {
    if (switches === 0 || view !== "summary") return;
    footer?.querySelector<HTMLElement>("textarea, [contenteditable]")?.focus();
  }, [switches, view, footer]);

  // the timeline: scrolled to what was opened, with room for the chat box
  // over it, and whether it shows its newest message
  const timeline = useRef<HTMLDivElement>(null);
  const { atEnd, pinned, holdAt, release } = useThreadScroll(timeline, footer, {
    focus,
    items,
    // the thread is there, not only the session a list gave
    session: loaded ? session : null,
    stage,
    placed: !!place,
  });
  // the entries drawn and the element before them, if any, to find an
  // entry's element by its key and back
  const drawnRef = useRef<{ shown: Entry[]; leading: number }>({ shown: [], leading: 0 });
  // where it is left, for the next time it is opened
  useLayoutEffect(() => {
    const el = timeline.current;
    return () => {
      if (!placeKey || !el) return;
      // whether it is at its end as it is left, not as it opened
      // eslint-disable-next-line react-hooks/exhaustive-deps
      const left = placeOf(el, pinned.current);
      const { shown, leading } = drawnRef.current;
      const entry = left ? shown[[...el.children].indexOf(left.element) - leading] : undefined;
      places.delete(placeKey);
      if (left && entry) places.set(placeKey, { key: entryKey(entry), offset: left.offset });
      while (places.size > PLACES_KEPT) places.delete(places.keys().next().value!);
    };
  }, [placeKey, pinned]);

  // ⌘F finds text in the thread, unless the focus is in the panel beside
  // it, where a review's view has its own find
  const {
    open: finding,
    focus: findFocus,
    query: findQuery,
    setQuery: setFindQuery,
    show: showFind,
    hide: hideFind,
  } = useFindBar();
  useEffect(() => {
    if (finding) countFeature("find_in_thread");
  }, [finding]);
  const [found, setFound] = useState<Found | null>(null);
  const finderRef = useRef<Finder | null>(null);
  useWindowKey((event) => {
    if (!hasMod(event) || event.shiftKey || event.altKey || (event.key !== "f" && event.key !== "F")) return;
    if (showTerminalRef.current) return;
    // the thread may itself be in the Sessions page's panel
    const panel = document.activeElement?.closest(".review-panel");
    if (modalOpen() || (panel && !panel.contains(timeline.current))) return;
    event.preventDefault();
    showFind();
  });
  useEffect(() => {
    const el = timeline.current;
    if (!finding || !el) return;
    const made = finder(el, setFound);
    finderRef.current = made;
    return () => {
      made.stop();
      finderRef.current = null;
    };
  }, [finding]);
  const find = useCallback((text: string, backwards?: boolean) => {
    const found = finderRef.current?.find(text, backwards) ?? null;
    setFound(text ? found : null);
  }, []);
  const closeFind = () => {
    hideFind();
    setFound(null);
  };

  const agent = named?.agent ?? focus?.requested_by ?? null;
  // the agent at work, as its hooks report it, which the thread says at
  // its end, also while something waits on the person
  const agentWorking = !!session && agentWorks(session);
  const agentName = agentOf(agent)?.label ?? agent ?? "The agent";
  // a review opened from here names the session in its breadcrumb
  // the same objects from one render to the next, for the memoized entries
  const namedRef = useMemo(
    () => (named ? { agent: named.agent, id: named.id } : null),
    [named?.agent, named?.id], // eslint-disable-line react-hooks/exhaustive-deps -- the names, not the object
  );
  // from the session's name alone: a new presence or status is a new
  // session object, which would draw every entry again
  const label = session ? sessionLabel(session) : null;
  const from = useMemo(() => (namedRef ? fromSession({ ...namedRef, title: label }) : undefined), [namedRef, label]);
  // each review once, by its newest round
  const newest = useMemo(() => newestRounds(items), [items]);
  const waiting = newest.filter((r) => r.status === "pending");
  const started = useMemo(() => stages(statuses), [statuses]);
  // the reviews each stage sent, for its tooltip
  // the messages the agent has not received yet, oldest first, which the
  // message box shows at its top
  const waitingMessages = useMemo(() => messages.filter(waitsOnAgent), [messages]);
  const sent = useMemo(() => sentTexts(messages, turns), [messages, turns]);
  // the runs and what it did with other sessions are read on their own, and
  // can answer long before a long thread: they are drawn with it
  const entries = useMemo(
    () =>
      entriesOf(items, statuses, messages, comments, itemEvents, turns, loaded ? runs : [], loaded ? delegated : []),
    [items, statuses, messages, comments, itemEvents, turns, loaded, runs, delegated],
  );
  // a long thread draws its newest entries, and the rest as the person
  // scrolls up or, a chunk a frame, while find searches them, unless it
  // opens at one further up
  const openedAt = useMemo(() => {
    if (focus)
      return entries.findIndex(
        (entry) => (entry.kind === "item" || entry.kind === "revised") && entry.review.id === focus.id,
      );
    if (stage) return entries.findIndex((entry) => entry.kind === "started" && entry.status.id === stage);
    return place ? entries.findIndex((entry) => entryKey(entry) === place.key) : -1;
  }, [entries, focus, stage, place]);
  const { shown, whole, drawAll, jumping } = useNewestFirst(entries, timeline, {
    // the entry it opens at, the question or stage asked for or the one it
    // was left at, and older ones above it, so that it opens away from the
    // top, where older ones would be drawn at once; every entry when that
    // entry is not among them
    least: openedAt >= 0 ? entries.length - openedAt + 100 : 0,
    all: (!!focus || !!stage) && openedAt < 0,
    grow: finding,
    thread: named ? `${named.agent}/${named.id}` : null,
  });
  // the session's start is drawn before the entries, in a line of its own
  // unless its first run is joined to it
  const startedAt = session && loaded && whole ? session.first_at : null;
  const leading = startedAt && !joinedStart(shown, startedAt) ? 1 : 0;
  useLayoutEffect(() => {
    drawnRef.current = { shown, leading };
  });
  // where it was left, once it is drawn
  useLayoutEffect(() => {
    if (!place || !session || !loaded) return;
    const i = shown.findIndex((entry) => entryKey(entry) === place.key);
    holdAt(i < 0 ? null : (timeline.current?.children[leading + i] ?? null), place.offset);
  }, [place, session, loaded, shown, leading, holdAt]);

  /** Scrolls to an entry's element, drawing every entry first if it is not. */
  const jump = useCallback(
    (id: string, block: ScrollLogicalPosition) => {
      release();
      if (!document.getElementById(id)) drawAll();
      document.getElementById(id)?.scrollIntoView({ block, behavior: "smooth" });
    },
    [drawAll, release],
  );
  // a jump asked for from the Terminal view shows the summary first, and
  // scrolls once it is shown
  const [pendingJump, setPendingJump] = useState<{ id: string; block: ScrollLogicalPosition } | null>(null);
  const jumpInSummary = useCallback(
    (id: string, block: ScrollLogicalPosition) => {
      if (!showTerminalRef.current) return jump(id, block);
      setPendingJump({ id, block });
      chooseView("summary");
    },
    [jump, chooseView, showTerminalRef],
  );
  // a question asked for, such as from a link to it, is shown once the
  // thread has it
  const jumpedTo = useRef<string | null>(null);
  useEffect(() => {
    if (!question || jumpedTo.current === question || !items.some((r) => r.id === question)) return;
    jumpedTo.current = question;
    jumpInSummary(`set-${question}`, "start");
  }, [question, items, jumpInSummary]);
  useEffect(() => {
    if (!pendingJump || showTerminal) return;
    const frame = requestAnimationFrame(() => {
      jump(pendingJump.id, pendingJump.block);
      setPendingJump(null);
    });
    return () => cancelAnimationFrame(frame);
  }, [pendingJump, showTerminal, jump]);

  // the session's details beside the thread: shown or hidden with the
  // button or ⌘⇧B, and as wide as their edge is dragged; a side panel keeps
  // its own choice, and hides them at first
  const shownKey = inPanel ? DETAILS_SHOWN_PANEL : DETAILS_SHOWN;
  const [details, setDetails] = useState(() =>
    inPanel ? stored(DETAILS_SHOWN_PANEL) === "shown" : stored(DETAILS_SHOWN) !== "hidden",
  );
  const {
    width: storedDetailsWidth,
    onKeyDown: resizeDetailsBy,
    edgeProps: detailsEdge,
  } = useResizableWidth({
    key: DETAILS_WIDTH,
    min: DETAILS_MIN,
    max: DETAILS_MAX,
    fallback: 280,
    grows: "left",
    anchor: (edge) => edge.parentElement?.getBoundingClientRect().right ?? window.innerWidth,
    // while dragging, the width goes to the CSS variable alone: the thread
    // is not drawn again for every pointer move
    preview: (width) => body.current?.style.setProperty("--details-width", `${width}px`),
  });
  const detailsWidth = storedDetailsWidth ?? 280;
  // in a narrow page the details open over the thread, for the moment: the
  // choice kept for wider pages stays as it was
  const [narrow, setNarrow] = useState(false);
  const [overDetails, setOverDetails] = useState(false);
  // a side panel keeps its own choice, as narrow as it always is
  useEffect(() => {
    const el = body.current;
    if (!el || inPanel) return;
    // widened, the details over the thread close: beside it, they follow
    // the choice kept for wide pages
    const observer = new ResizeObserver(([entry]) => {
      const isNarrow = entry.contentRect.width < NARROW_PAGE;
      setNarrow(isNarrow);
      if (!isNarrow) setOverDetails(false);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [inPanel]);
  const detailsShown = narrow ? overDetails : details;
  const toggleDetails = useCallback(() => {
    if (narrow) {
      setOverDetails((shown) => !shown);
      return;
    }
    setDetails((shown) => {
      store(shownKey, shown ? "hidden" : "shown");
      return !shown;
    });
  }, [shownKey, narrow]);
  useWindowKey(
    (event) => {
      if (event.key !== "Escape" || modalOpen()) return;
      event.preventDefault();
      setOverDetails(false);
    },
    { enabled: narrow && overDetails },
  );
  useWindowKey(
    (event) => {
      if (modalOpen() || !hasMod(event) || !event.shiftKey || event.altKey) return;
      if (event.key !== "b" && event.key !== "B") return;
      event.preventDefault();
      toggleDetails();
    },
    { enabled: !!hasDetails },
  );
  // E archives the session open on its page or in the side panel, or brings
  // it back, when the focus is not in a text field. With a work item open
  // beside the thread, E is the item's, which edits its description.
  const toggleArchive = useToggleArchive();
  const archivable = !focus && !openItem && named && session ? { ...named, archived_at: session.archived_at } : null;
  const archivableRef = useLatest(archivable);
  useWindowKey(
    (event) => {
      if (event.key !== "e" && event.key !== "E") return;
      if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || modalOpen()) return;
      const el = event.target as HTMLElement | null;
      if (isTyping(el)) return;
      if (!archivableRef.current) return;
      event.preventDefault();
      toggleArchive(archivableRef.current);
    },
    { enabled: !focus },
  );
  const repo = session?.repo ?? focus?.origin.repo ?? null;
  usePageRepo(repo);
  usePageFolder(session?.folder ? { folder: session.folder, host: session.host, repo } : null);
  const ref = session?.ref ?? focus?.origin.ref ?? null;
  const stateLine = waitingFor ? (
    <WaitingLine name={agentName} wait={waitingFor} onOpen={() => chooseView("terminal")} />
  ) : wait ? (
    // an agent in a terminal of its own, which its hooks report
    <WaitingLine name={agentName} wait={wait} />
  ) : agentWorking ? (
    <WorkingLine name={agentName} />
  ) : null;

  return (
    <PathHost.Provider value={session?.host ?? null}>
      <ItemOpener.Provider value={panelMode ? showItem : null}>
        <ReviewOpener.Provider value={panelMode ? showReview : null}>
          <div className={`thread ${inPanel ? "in-panel" : ""}`} data-testid="thread">
            <header className="thread-head">
              {/* the element it is named after, with its agent on its corner,
            or else the agent */}
              {element ? (
                <ElementTile element={element} size="lg" card badge={<AgentIcon requestedBy={agent} size={10} />} />
              ) : (
                <span className="thread-avatar">
                  <AgentIcon requestedBy={agent} size={18} />
                </span>
              )}
              <div className="thread-title">
                {/* the stage the agent works on names the session, with the agent
              and where it works under it; without one, those are the title */}
                <div className="thread-title-row">
                  <h1
                    className={
                      session && (session.name || session.title || session.generated_name) ? "thread-stage" : undefined
                    }
                    title={session && !renaming ? sessionLabel(session) : undefined}
                  >
                    {session && named && !focus ? (
                      <SessionName
                        session={session}
                        editing={renaming}
                        onEdit={setRenaming}
                        onRename={rename}
                        onFailed={load}
                      />
                    ) : session && (session.name || session.title || session.generated_name) ? (
                      sessionLabel(session)
                    ) : (
                      <Where agent={agent} repo={repo} reference={ref} />
                    )}
                  </h1>
                  {session ? <PresenceChip session={session} /> : null}
                  {session?.host ? <SessionHost host={session.host} /> : null}
                  {session?.archived_at ? <span className="archived-chip">Archived</span> : null}
                  {/* what can be done with the session, beside its name */}
                  {session && !focus ? (
                    <SessionMenuButton session={session} onRename={() => setRenaming(true)} />
                  ) : null}
                </div>
                {/* one quiet line, kept when it is short, so that the header
              keeps its height and the terminal under it its size: where it
              works, since when, and the items it holds */}
                <div className="thread-meta">
                  {/* the stage it is on, when a name the person gave heads it */}
                  {session && stageBeside(session) ? (
                    <span className="thread-meta-stage" title={stageBeside(session) ?? undefined}>
                      {stageBeside(session)}
                    </span>
                  ) : null}
                  {repo && (session?.name || session?.title || session?.generated_name) ? (
                    // without the agent, which the icon beside it names
                    <span className="thread-meta-where">
                      <Repo repo={repo} reference={ref} />
                    </span>
                  ) : null}
                  {session ? (
                    <span className="thread-meta-started" title={stamp(session.first_at)}>
                      started {age(session.first_at)} ago
                    </span>
                  ) : null}
                  {session?.parent ? (
                    <span className="thread-meta-parent">
                      from{" "}
                      <Link
                        to={sessionPath(session.parent)}
                        title={`Open ${session.parent.name ?? "the session that started it"}`}
                      >
                        {session.parent.name ?? "another session"}
                      </Link>
                    </span>
                  ) : null}
                  {session && !focus ? <StartedSessions session={session} /> : null}
                  {held.length ? <HeldItems items={held} /> : null}
                  {session && !focus ? <SharedTabs agent={session.agent} id={session.id} /> : null}
                  {named && focus ? (
                    // from a question, the session's own page
                    <Link
                      to={sessionPath(named)}
                      className="thread-session"
                      title={session ? `Open ${sessionLabel(session)}` : "Open the session"}
                    >
                      open the session
                    </Link>
                  ) : null}
                </div>
              </div>
              <span className="thread-head-end">
                {live ? (
                  <StopButton
                    run={live}
                    working={working}
                    keys={[MOD, SHIFT, "X"]}
                    asking={askingStop}
                    onAsking={setAskingStop}
                  />
                ) : null}
                {resumable && named && !endedShown ? (
                  <ResumeButton agent={named.agent} resuming={resuming} onResume={() => void resume()} />
                ) : null}
                {openable && named ? (
                  <OpenInPinrail
                    agent={named.agent}
                    unsure={unsure}
                    opening={resuming}
                    asking={askingOpen}
                    onAsking={setAskingOpen}
                    onOpen={() => void resume(true)}
                  />
                ) : null}
                {hasTerminalView ? <ViewSwitch view={view} onView={chooseView} /> : null}
                {inPanel && named ? (
                  <Tooltip label="Open as a page" side="bottom">
                    <button
                      type="button"
                      className="bar-button"
                      onClick={() => navigate(sessionPath(named))}
                      aria-label="Open as a page"
                    >
                      <Expand size={15} />
                    </button>
                  </Tooltip>
                ) : null}
                {/* its notifications, muted or not, before the details' button */}
                {session && !focus ? (
                  <MuteToggle subject={{ session: { agent: session.agent, id: session.id } }} className="bar-button" />
                ) : null}
                {hasDetails ? (
                  <Tooltip
                    label={detailsShown ? "Hide the details" : "Show the details"}
                    keys={[MOD, SHIFT, "B"]}
                    side="bottom"
                  >
                    <button
                      type="button"
                      className="bar-button"
                      aria-label={detailsShown ? "Hide the session's details" : "Show the session's details"}
                      aria-pressed={detailsShown}
                      onClick={toggleDetails}
                    >
                      {detailsShown ? <PanelRightClose size={15} /> : <PanelRightOpen size={15} />}
                    </button>
                  </Tooltip>
                ) : null}
                {inPanel && onClose ? (
                  <Tooltip label="Close" keys={["Esc"]} side="bottom">
                    <button type="button" className="bar-button" onClick={onClose} aria-label="Close the panel">
                      <X size={15} />
                    </button>
                  </Tooltip>
                ) : null}
              </span>
            </header>
            {error ? <p className="notice notice-danger">{error}</p> : null}
            {resumeError ? (
              <ResumeProblem
                message={resumeError}
                busy={resuming}
                onChooseFolder={shownFailure?.folderGone && inTauri() ? () => void resumeElsewhere() : undefined}
              />
            ) : null}
            <div
              className="thread-body"
              ref={body}
              style={{ "--details-width": `${detailsWidth}px` } as React.CSSProperties}
            >
              <div
                className={`thread-views ${split ? "is-split" : ""}`}
                style={split ? { gridTemplateRows: splitRows.rows } : undefined}
                {...(split ? { id: "session-view", role: "tabpanel", "aria-labelledby": "view-tab-split" } : {})}
              >
                {showTerminal || split ? (
                  <div
                    className="thread-terminal"
                    {...(split ? {} : { id: "session-view", role: "tabpanel", "aria-labelledby": "view-tab-terminal" })}
                  >
                    {runsLoading ? (
                      <div
                        className="thread-terminal-loading"
                        data-testid="terminal-loading"
                        role="status"
                        aria-label="Loading"
                      >
                        <WaitMark />
                      </div>
                    ) : terminal ? (
                      <TerminalPane terminal={terminal} autoFocus />
                    ) : failed ? (
                      <FailedStart run={failed} />
                    ) : movedOn ? (
                      <MovedRun agent={named!.agent} to={movedOn} />
                    ) : ended && outside !== "open" ? (
                      <EndedRun
                        run={ended}
                        session={session}
                        onResume={resumable ? () => void resume() : undefined}
                        resuming={resuming}
                      />
                    ) : outside ? (
                      <OutsideRun
                        agent={named!.agent}
                        outside={outside}
                        session={session}
                        unsure={unsure}
                        resuming={resuming}
                        onResume={() => (outside === "open" ? setAskingOpen(true) : void resume())}
                      />
                    ) : null}
                  </div>
                ) : null}
                <div
                  className="thread-main"
                  // behind the terminal it stays as it is, which costs nothing
                  // to show again; a live terminal keeps the keyboard, Tab
                  // included, and anything else in its place leaves the summary
                  // out of the keyboard's way
                  aria-hidden={showTerminal || undefined}
                  inert={showTerminal && !terminal}
                  {...(hasTerminalView && !showTerminal && !split
                    ? { id: "session-view", role: "tabpanel", "aria-labelledby": "view-tab-summary" }
                    : {})}
                >
                  {movedOn && !split ? (
                    <p className="notice thread-moved" role="status" data-testid="run-moved">
                      The agent went on in a new session, as it does after /clear.{" "}
                      <Link to={sessionPath(movedOn)}>Open the new session</Link>
                    </p>
                  ) : null}
                  {finding ? (
                    <FindBar
                      label="Find in the thread"
                      query={findQuery}
                      onQuery={setFindQuery}
                      found={found}
                      onFind={find}
                      onClose={closeFind}
                      focus={findFocus}
                    />
                  ) : null}
                  <div className={`thread-items ${finding ? "is-finding" : ""}`} ref={timeline}>
                    <ThreadEntries
                      entries={shown}
                      startedAt={startedAt}
                      named={namedRef}
                      agent={agent}
                      active={active}
                      footer={footer}
                      openReview={openReview}
                      panelMode={panelMode}
                      reviewTo={reviewTo}
                      from={from}
                      load={load}
                      onPick={setPicked}
                      showReview={showReview}
                      openFromLink={openFromLink}
                    />
                  </div>
                  {/* keeps the timeline in place as older entries are drawn above */}
                  <KeepInPlace timelineRef={timeline} drawn={shown.length} pinned={pinned} jumping={jumping} />
                  <div className={`thread-footer ${split ? "is-bare" : ""}`} ref={setFooter}>
                    {/* what the agent is doing now, on a line of its own whose
                  height is kept, so that nothing moves as it changes; in the
                  split, with no chat box under it, only while there is one */}
                    {split && !stateLine ? null : <div className="thread-state">{stateLine}</div>}
                    {atEnd ? null : (
                      <button
                        type="button"
                        className="thread-to-end"
                        aria-label="Scroll to the newest message"
                        onClick={() => {
                          const el = timeline.current;
                          el?.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
                        }}
                      >
                        <ArrowDown size={15} />
                      </button>
                    )}
                    {/* in the split, the terminal is where the person types */}
                    {active || split ? null : composeTo ? (
                      <MessageComposer
                        session={composeTo}
                        repo={session?.repo ?? null}
                        typed={!!live && !!session?.types}
                        waiting={waitingMessages}
                        sent={sent}
                        onSent={load}
                      />
                    ) : (
                      <IdleComposer />
                    )}
                  </div>
                </div>
                {split ? (
                  <div className="thread-split-divider" {...splitRows.divider}>
                    <span aria-hidden="true" />
                  </div>
                ) : null}
              </div>
              {openReview && reviewPanel ? (
                <SidePanel split={body}>
                  {reviewPanel({
                    id: openReview,
                    linkTo: reviewTo,
                    onEnded: () => showReview(null, { replace: true }),
                    onClose: () => showReview(null),
                  })}
                </SidePanel>
              ) : null}
              {openItem && !openReview ? (
                <SidePanel split={body} label="Work item">
                  <SessionItemPanel
                    key={openItem}
                    itemKey={openItem}
                    onOpen={showItem}
                    onClose={() => showItem(null)}
                    // the review shows in the item's place, which closing it shows again
                    onOpenReview={(id) => updateParams((next) => next.set("review", id))}
                  />
                </SidePanel>
              ) : null}
              {!hasDetails || !detailsShown || narrow || openReview || openItem ? null : (
                <div
                  className="panel-resizer thread-aside-resizer"
                  {...detailsEdge}
                  aria-label="Resize the session's details"
                  onKeyDown={(event) => resizeDetailsBy(event)}
                />
              )}
              {!hasDetails || !detailsShown || openReview || openItem ? null : (
                <ThreadDetails
                  over={narrow}
                  session={session}
                  waiting={waiting}
                  newest={newest}
                  messages={messages}
                  sessionItems={sessionItems}
                  started={started}
                  stage={stage}
                  entries={entries}
                  onWaiting={(r) => {
                    if (r.kind === "review" && panelMode) showReview(r.id);
                    else if (r.kind === "review") navigate(`/reviews/${r.id}`, { state: from });
                    else jumpInSummary(`set-${r.id}`, "start");
                  }}
                  onJump={(id) => jumpInSummary(id, "center")}
                  reviewLink={(r) => ({
                    to: reviewTo(r.id),
                    state: panelMode ? undefined : from,
                    onClick: (e) => openFromLink(e, r.id),
                  })}
                  onItemLink={onItemLink}
                />
              )}
            </div>
          </div>
        </ReviewOpener.Provider>
      </ItemOpener.Provider>
    </PathHost.Provider>
  );
}

/** The agent and the project it works in, with the branch. */
function Where({ agent, repo, reference }: { agent: string | null; repo: string | null; reference: string | null }) {
  return (
    <>
      {agent ?? "Questions"}
      {repo ? (
        <>
          {" "}
          <span className="faint thread-in">in</span> <Repo repo={repo} reference={reference} />
        </>
      ) : null}
    </>
  );
}

/** A repository, and the branch checked out there. */
function Repo({ repo, reference }: { repo: string; reference: string | null }) {
  return (
    <>
      {repo}
      {reference ? (
        <span className="thread-ref" title={`Branch ${reference}`}>
          <GitBranch size={13} aria-label="Branch" />
          {reference}
        </span>
      ) : null}
    </>
  );
}

/** The work items a session holds, on its header's meta line: one by its
 *  key and title, several by their first two keys and how many more, with
 *  every title on hover. */
/** The sessions this session started, as a button that lists them with
 *  their states. Nothing shows while it has started none. */
function StartedSessions({ session }: { session: Session }) {
  const [total, setTotal] = useState(0);
  const listed = useSessionList(50, true, null, (_, all) => setTotal(all), `${session.agent}/${session.id}`);
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const navigate = useNavigate();
  // those that need the person first, then the rest as listed, newest first
  const started = useMemo(
    () =>
      listed && [
        ...listed.filter((s) => stateOf(s) === "needs_you"),
        ...listed.filter((s) => stateOf(s) !== "needs_you"),
      ],
    [listed],
  );
  if (!started?.length) return null;
  const all = Math.max(total, started.length);
  const count = all === 1 ? "1 started session" : `${all} started sessions`;
  const agents = [...new Set(started.map((s) => s.agent))];
  return (
    <span className="thread-meta-children">
      <button
        type="button"
        className="thread-meta-children-button"
        aria-haspopup="menu"
        aria-expanded={anchor !== null}
        data-testid="thread-started-sessions"
        onClick={(e) => setAnchor(anchor ? null : e.currentTarget)}
      >
        <span className="thread-meta-children-agents" aria-hidden>
          {agents.slice(0, 3).map((agent) => (
            <AgentIcon key={agent} requestedBy={agent} size={13} />
          ))}
        </span>
        {agents.length > 3 ? <span className="thread-meta-children-more">+{agents.length - 3}</span> : null}
        {count}
        <ChevronDown size={12} aria-hidden />
      </button>
      {anchor ? (
        <PopoverMenu
          anchor={anchor}
          label="Started sessions"
          onClose={() => setAnchor(null)}
          entries={started.map((s) => {
            const state = stateOf(s);
            return {
              label: sessionLabel(s),
              mark: (
                <span className={`agent-mark is-${state}`} role="img" aria-label={STATE_LABEL[state]}>
                  <AgentIcon requestedBy={s.agent} size={14} />
                </span>
              ),
              hint: `${STATE_LABEL[state]} · ${age(s.last_at)} ago`,
              onPick: () => navigate(sessionPath(s)),
            };
          })}
        />
      ) : null}
    </span>
  );
}

function HeldItems({ items }: { items: { key: string; title: string }[] }) {
  const onLinkClick = useItemLinkClick();
  const shown = items.length === 1 ? items : items.slice(0, 2);
  const rest = items.slice(shown.length);
  return (
    <span
      className="thread-meta-items"
      data-testid="thread-held-item"
      // a title is cut before its key is
      style={items.length === 1 ? { minWidth: `calc(${items[0].key.length}ch + 24px)` } : { flexShrink: 0 }}
    >
      {shown.map((item) => (
        <span key={item.key} className="thread-meta-item">
          <Link
            to={itemPath(item.key)}
            className="item-ref"
            title={`${item.key} ${item.title}`}
            onClick={(e) => onLinkClick(e, item.key)}
          >
            {item.key}
          </Link>
          {items.length === 1 ? <span className="thread-meta-item-title">{item.title}</span> : null}
        </span>
      ))}
      {rest.length ? (
        <span className="thread-meta-more" title={rest.map((i) => `${i.key} ${i.title}`).join("\n")}>
          +{rest.length}
        </span>
      ) : null}
    </span>
  );
}

/** The session's name in its header, which a click turns into a field to
 *  rename it in place: Enter or a click elsewhere saves, Esc cancels, and
 *  an empty name gives back the name Pinrail gave it. */
function SessionName({
  session,
  editing,
  onEdit,
  onRename,
  onFailed,
}: {
  session: Session;
  editing: boolean;
  onEdit: (editing: boolean) => void;
  /** shows the new name, or with null the generated one */
  onRename: (name: string | null) => void;
  onFailed: () => void;
}) {
  const label = sessionLabel(session);
  const toast = useToast();
  // Esc ends the edit before the blur that follows would save it
  const cancelled = useRef(false);
  // each edit starts uncancelled, however it was opened
  useEffect(() => {
    if (editing) cancelled.current = false;
  }, [editing]);
  const save = async (text: string) => {
    onEdit(false);
    const name = text.trim();
    if (cancelled.current || name === label) return;
    // shown at once; a rename that fails loads the session's name again
    onRename(name || null);
    try {
      await api.renameSession(session.agent, session.id, name || null);
    } catch (e) {
      onFailed();
      toast(`Could not rename the session: ${errorMessage(e)}`, "danger");
    }
  };
  if (!editing)
    return (
      <button type="button" className="thread-name" onClick={() => onEdit(true)} title="Rename">
        <span className="thread-name-text">{label}</span>
        <Pencil size={12} className="thread-name-pencil" aria-hidden="true" />
      </button>
    );
  return (
    <NameField
      label={label}
      onSave={(text) => void save(text)}
      onCancel={() => {
        cancelled.current = true;
        onEdit(false);
      }}
    />
  );
}

/** The field that renames the session, as wide as its text: a hidden copy
 *  of the text beside it sets its width, since WebKit cannot size a field
 *  to its content. */
function NameField({
  label,
  onSave,
  onCancel,
}: {
  label: string;
  onSave: (text: string) => void;
  onCancel: () => void;
}) {
  const [text, setText] = useState(label);
  return (
    <span className="thread-name-edit">
      <span className="thread-name-sizer" aria-hidden="true">
        {text || " "}
      </span>
      <input
        className="thread-name-field"
        aria-label="Session name"
        // no width of its own: the copy of the text sets it
        size={1}
        value={text}
        maxLength={60}
        autoFocus
        onChange={(e) => setText(e.target.value)}
        onFocus={(e) => e.currentTarget.select()}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            e.currentTarget.blur();
          } else if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            onCancel();
          }
        }}
        onBlur={(e) => onSave(e.currentTarget.value)}
      />
    </span>
  );
}

/** The ⋯ button of a session's header, with the menu its sidebar row has. */
function SessionMenuButton({ session, onRename }: { session: Session; onRename: () => void }) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  return (
    <>
      <button
        type="button"
        className="bar-button thread-menu"
        aria-label="Session actions"
        aria-haspopup="menu"
        aria-expanded={!!anchor}
        data-testid="thread-menu"
        onClick={(event) => {
          const button = event.currentTarget;
          setAnchor((open) => (open ? null : button));
        }}
      >
        <MoreHorizontal size={15} />
      </button>
      {anchor ? (
        <SessionMenu session={session} anchor={anchor} onRename={onRename} onClose={() => setAnchor(null)} />
      ) : null}
    </>
  );
}
