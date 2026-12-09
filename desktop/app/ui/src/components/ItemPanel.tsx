// A work item in the side panel beside the list: its title and description,
// edited in place; where it stands, its claim, repository and parent; what
// it depends on and blocks; its sub-items, reviews and sessions; and its
// comments with what happened around them, in one timeline.

import {
  ArrowUpRight,
  Copy,
  CornerDownRight,
  ExternalLink,
  FileText,
  FolderGit2,
  Link2,
  ListOrdered,
  MessagesSquare,
  MoreHorizontal,
  Unlink,
  Pencil,
  SquareArrowOutUpRight,
  Trash2,
  X,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { ApiError, api, errorMessage } from "../api/client";
import type { ItemComment, ItemDetail, ItemStatus, WorkItem } from "../api/types";
import { age, ordinal, stamp } from "../lib/format";
import { MOD, modalOpen, isTyping } from "../lib/keys";
import { reviewPath } from "../lib/url";
import { aboutItems, useNoticeCount } from "../state/live";
import { useSettings } from "../state/settings";
import { useToast } from "../state/toasts";
import { MuteToggle } from "./MuteToggle";
import { AgentIcon } from "@pinrail/agent-icons";
import { ComposeField } from "./ComposeField";
import { AttachButton } from "./AttachButton";
import { useAttach, type Attached } from "../lib/attach";
import { Activity } from "./ItemActivity";
import { ItemFileLink, Markdown, useFileUrl, useOpenItemFile } from "./ItemMarkdown";
import { CancelItemDialog, openSubItems } from "./CancelItemDialog";
import { HoldItemDialog, stoppedByHold } from "./HoldItemDialog";
import { ItemQuickStart } from "./ItemQuickStart";
import { DeleteItemDialog } from "./DeleteItemDialog";
import { DependencyGraph } from "./DependencyGraph";
import { useItemPicker } from "./ItemPicker";
import { ItemStatusIcon, STATUS_LABEL } from "./ItemStatusIcon";
import { ReviewStatusIcon } from "./ReviewStatusIcon";
import { PopoverMenu } from "./PopoverMenu";
import { Select } from "./Select";
import { sessionPath } from "./Thread";
import { Tooltip } from "./Tooltip";
import { useWindowKey } from "../lib/useWindowKey";
import { ProgressRing } from "./ProgressRing";
import { editKeys } from "../lib/editKeys";
import { usePageRepo } from "../lib/pageRepo";

export function ItemPanel({
  itemKey,
  items,
  repos,
  onOpen,
  onClose,
  onChanged,
  onOpenPage,
  onOpenReview,
}: {
  itemKey: string;
  /** the items the pickers offer */
  items: WorkItem[];
  /** the repositories an item can move to */
  repos: string[];
  onOpen: (key: string) => void;
  onClose: () => void;
  /** the item changed here, for the list to show it */
  onChanged: () => void;
  /** opens the item on the Work items page, from a panel outside it */
  onOpenPage?: () => void;
  /** shows a review in this panel, in the item's place */
  onOpenReview?: (id: string) => void;
}) {
  const toast = useToast();
  const { settings } = useSettings();
  const [item, setItem] = useState<ItemDetail | null>(null);
  const [missing, setMissing] = useState(false);
  const [reloads, setReloads] = useState(0);
  const [editingTitle, setEditingTitle] = useState(false);
  const [editingBody, setEditingBody] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  // the work in progress a hold would stop, while the person is asked
  const [holding, setHolding] = useState<WorkItem[] | null>(null);
  const fileUrl = useFileUrl(item?.key);
  const openFile = useOpenItemFile(item?.key, fileUrl);

  // the notices that can change the item, its sub-items or its reviews
  const itemNotices = useNoticeCount(aboutItems);
  useEffect(() => {
    let cancelled = false;
    api
      .item(itemKey)
      .then((d) => {
        if (cancelled) return;
        setItem(d);
        setMissing(false);
        // an old key, or a number moved: the address follows the item
        if (d.key !== itemKey) onOpen(d.key);
      })
      .catch((e) => !cancelled && e instanceof ApiError && e.status === 404 && setMissing(true));
    return () => {
      cancelled = true;
    };
  }, [itemKey, itemNotices, reloads, onOpen]);

  // the menu of a review's row, and the button it opened from
  const [reviewMenu, setReviewMenu] = useState<{ id: string; title: string; anchor: HTMLElement } | null>(null);

  /** Takes a review, with all its rounds, out of this item; it stays on
   *  the other items it belongs to. */
  const removeReview = useCallback(
    async (id: string) => {
      if (!item) return;
      try {
        const review = await api.getReview(id);
        await api.setReviewItems(
          id,
          (review.items ?? []).map((i) => i.key).filter((key) => key !== item.key),
        );
        setReloads((n) => n + 1);
        onChanged();
      } catch (error) {
        toast(errorMessage(error), "danger");
      }
    },
    [item, onChanged, toast],
  );

  /** A change the person makes, then shown here and in the list. */
  const change = useCallback(
    async (body: Record<string, unknown>) => {
      if (!item) return false;
      try {
        const done = await api.editItem(item.key, body);
        setItem(done.item);
        if (done.item.key !== item.key) onOpen(done.item.key);
        onChanged();
        return true;
      } catch (error) {
        toast(errorMessage(error), "danger");
        return false;
      }
    },
    [item, onOpen, onChanged, toast],
  );

  // the item as its row in the list has it, shown while its details load
  const row = items.find((i) => i.key === itemKey);
  // the quick add starts on the item's repository while it shows, also
  // before its details arrive
  usePageRepo(item?.repo ?? row?.repo);

  // Esc closes, T edits the title, E the description
  useWindowKey((event) => {
    if (event.metaKey || event.ctrlKey || event.altKey || modalOpen()) return;
    const el = event.target as HTMLElement | null;
    if (isTyping(el)) return;
    if (event.key === "Escape") {
      event.preventDefault();
      onClose();
    } else if (event.key === "t" || event.key === "T") {
      event.preventDefault();
      setEditingTitle(true);
    } else if (event.key === "e" || event.key === "E") {
      event.preventDefault();
      setEditingBody(true);
    }
  });

  if (missing)
    return (
      <div className="item-panel" data-testid="item-panel">
        <div className="item-panel-top">
          <span className="item-panel-key mono">{itemKey}</span>
          <span className="grow" />
          <PanelButton key="close" label="Close" onClick={onClose} icon={<X size={15} />} />
        </div>
        <p className="dim">This work item is no longer here.</p>
      </div>
    );
  if (!item) {
    // the item as its row in the list has it, while its details load, so
    // that walking the list shows each item at once
    if (!row) return <div className="item-panel" data-testid="item-panel" aria-busy="true" />;
    return (
      <div className="item-panel" data-testid="item-panel" aria-label={`${row.key} ${row.title}`} aria-busy="true">
        <div className="item-panel-top">
          <span className="item-panel-key mono">{row.key}</span>
          <span className="grow" />
          <PanelButton key="close" label="Close" onClick={onClose} icon={<X size={15} />} />
        </div>
        <h2 className="item-panel-title">{row.title}</h2>
        <div className="item-pills" role="group" aria-label="Properties">
          <span className="item-pill pill">
            <ItemStatusIcon status={row.status} decorative /> {STATUS_LABEL[row.status]}
          </span>
          <span className="item-pill pill">
            <FolderGit2 size={13} aria-hidden /> {row.repo}
          </span>
        </div>
      </div>
    );
  }

  const others = items.filter((i) => i.key !== item.key);
  // every file name the item uses, in its description and its comments: a
  // new file takes another, since the core refuses a name in use elsewhere
  const fileNames = [
    ...item.files.map((f) => f.name),
    ...item.timeline.flatMap((e) => (e.type === "comment" ? e.files.map((f) => f.name) : [])),
  ];
  const copy = async () => {
    const text = `# ${item.key} ${item.title}\n\n${item.body}`.trim() + "\n";
    try {
      await navigator.clipboard.writeText(text);
      toast(`Copied ${item.key} as Markdown`);
    } catch {
      toast("The item could not be copied", "danger");
    }
  };

  return (
    <div className="item-panel" data-testid="item-panel" aria-label={`${item.key} ${item.title}`}>
      <div className="item-panel-top">
        <span className="item-panel-key mono">{item.key}</span>
        <span className="grow" />
        <PanelButton label="Copy as Markdown" onClick={() => void copy()} icon={<Copy size={14} />} />
        {item.link ? (
          <PanelButton
            label="Open the link"
            onClick={() => window.open(item.link ?? "", "_blank")}
            icon={<ExternalLink size={14} />}
          />
        ) : null}
        <PanelButton label="Delete…" onClick={() => setDeleting(true)} icon={<Trash2 size={14} />} />
        <MuteToggle subject={{ item: itemKey }} className="chrome-button item-panel-button" />
        {onOpenPage ? (
          <PanelButton label="Open in Work items" onClick={onOpenPage} icon={<SquareArrowOutUpRight size={14} />} />
        ) : null}
        <PanelButton key="close" label="Close" onClick={onClose} icon={<X size={15} />} />
      </div>
      {item.ancestors.length ? (
        <nav className="item-crumbs" aria-label="Part of">
          {item.ancestors.map((a) => (
            <button key={a.key} type="button" className="item-crumb" onClick={() => onOpen(a.key)}>
              <span className="mono">{a.key}</span> {a.title}
            </button>
          ))}
        </nav>
      ) : null}

      <EditableTitle
        title={item.title}
        editing={editingTitle}
        onEdit={setEditingTitle}
        onSave={(title) => change({ title })}
      />

      <div className="item-pills" role="group" aria-label="Properties">
        <Select
          id="item-status"
          label="Status"
          value={item.status}
          onChange={(v) => {
            if (v === "cancelled" && openSubItems(item) > 0) setCancelling(true);
            else if (v === "on_hold")
              void stoppedByHold(item)
                .then((stopped) => {
                  if (stopped.length) setHolding(stopped);
                  else void change({ status: v });
                })
                .catch(() => {});
            else void change({ status: v });
          }}
          options={(["open", "in_progress", "on_hold", "done", "cancelled"] as ItemStatus[]).map((s) => ({
            value: s,
            label: STATUS_LABEL[s],
            icon: <ItemStatusIcon status={s} decorative />,
          }))}
        />
        {item.claim ? (
          <span className="item-claimant">
            {item.claim.agent === "person" ? (
              "by you"
            ) : (
              <>
                <AgentIcon requestedBy={item.claim.agent} size={13} /> {item.claim.agent}
              </>
            )}
          </span>
        ) : null}
        {item.status === "in_progress" ? (
          <button type="button" className="item-pill pill" onClick={() => void change({ claim: "release" })}>
            Release
          </button>
        ) : item.status === "open" ? (
          <button type="button" className="item-pill pill" onClick={() => void change({ claim: "take" })}>
            Claim
          </button>
        ) : null}
        {item.status !== "done" && item.status !== "cancelled" ? <ItemQuickStart item={item} /> : null}
        <Select
          id="item-repo"
          searchable
          label="Repository"
          icon={<FolderGit2 size={13} />}
          value={item.repo}
          onChange={(v) => void change({ repo: v })}
          options={[...new Set([item.repo, ...repos])].sort().map((r) => ({ value: r, label: r }))}
        />
        <span className={item.parent ? "item-parent" : undefined}>
          <Select
            id="item-parent"
            searchable
            label="Parent"
            icon={<CornerDownRight size={13} />}
            value={item.parent ?? ""}
            onChange={(v) => void change({ parent: v || null })}
            options={[
              { value: "", label: "No parent" },
              ...others.map((o) => ({ value: o.key, label: `${o.key} ${o.title}` })),
              ...(item.parent && !others.some((o) => o.key === item.parent)
                ? [{ value: item.parent, label: item.parent }]
                : []),
            ]}
          />
          {item.parent ? (
            <Tooltip label="Open the parent">
              <button
                type="button"
                className="item-parent-open"
                aria-label="Open the parent"
                onClick={() => item.parent && onOpen(item.parent)}
              >
                <ArrowUpRight size={13} aria-hidden="true" />
              </button>
            </Tooltip>
          ) : null}
        </span>
        <EditableLink link={item.link} onSave={(link) => change({ link })} />
        {item.status !== "done" && item.status !== "cancelled" ? (
          <button
            type="button"
            className={`item-pill pill ${item.queue ? "is-queued" : ""}`}
            title={item.queue ? "Take it out of the queue (Q)" : "Queue it: agents take it first (Q)"}
            onClick={async () => {
              try {
                await (item.queue ? api.unqueueItem(item.key) : api.queueItem(item.key));
                setReloads((n) => n + 1);
                onChanged();
              } catch (error) {
                toast(errorMessage(error), "danger");
              }
            }}
          >
            <ListOrdered size={13} aria-hidden="true" />
            {item.queue ? `Queued · ${ordinal(item.queue)}` : "Queue"}
          </button>
        ) : null}
      </div>
      <p className="item-created" data-testid="item-created" title={stamp(item.created_at)}>
        {item.created_by === "person" ? null : <AgentIcon requestedBy={item.created_by} size={12} />}
        Added by {item.created_by === "person" ? "you" : item.created_by} · {age(item.created_at)} ago
      </p>

      <section className="item-section">
        <h3>
          Description
          {!editingBody ? (
            <button type="button" className="item-section-action" onClick={() => setEditingBody(true)}>
              <Pencil size={11} /> Edit
            </button>
          ) : null}
        </h3>
        {editingBody ? (
          <EditableBody
            body={item.body}
            repo={item.repo}
            taken={fileNames}
            onCancel={() => setEditingBody(false)}
            onSave={async (body, attachments) => {
              const files = Object.keys(attachments).length ? { attachments } : {};
              if (await change({ body, ...files })) setEditingBody(false);
            }}
          />
        ) : item.body.trim() ? (
          <Markdown text={item.body} files={item.files} fileUrl={fileUrl} onOpenFile={(name) => void openFile(name)} />
        ) : (
          <p className="dim">No description yet.</p>
        )}
        {item.files.length ? (
          <ul className="item-files">
            {item.files.map((f) => (
              <li key={f.name}>
                <ItemFileLink name={f.name} fileUrl={fileUrl} onOpen={(name) => void openFile(name)}>
                  <FileText size={12} /> {f.name}
                </ItemFileLink>
                <button
                  type="button"
                  className="item-file-remove"
                  aria-label={`Remove ${f.name}`}
                  title={`Remove ${f.name}`}
                  onClick={() => void change({ detach: [f.name], body: withoutFile(item.body, f.name) })}
                >
                  <X size={12} />
                </button>
              </li>
            ))}
          </ul>
        ) : null}
      </section>

      <section className="item-section" aria-label="Dependencies">
        <h3>
          Dependencies
          <AddPicker
            label="Add a dependency"
            options={others.filter((o) => !item.depends_on.some((d) => d.key === o.key))}
            onPick={(key) => void change({ depends_on: [key] })}
          />
        </h3>
        {item.depends_on.length || item.blocks.length ? (
          <DependencyGraph
            item={item}
            dependsOn={item.depends_on}
            blocks={item.blocks}
            onOpen={onOpen}
            onRemove={(key) => void change({ no_depends_on: [key] })}
          />
        ) : (
          <p className="dim">It depends on nothing, and nothing depends on it.</p>
        )}
        {item.depends_on
          .filter((d) => d.status === "cancelled")
          .map((d) => (
            <p key={d.key} className="item-warning" data-testid="cancelled-dependency">
              {d.key} was cancelled: the work it was to do will not happen.
            </p>
          ))}
      </section>

      <section className="item-section" aria-label="Sub-items">
        <h3>
          Sub-items
          {item.sub_items.total ? (
            <span className="item-section-progress" data-testid="item-sub-progress">
              <ProgressRing done={item.sub_items.closed} total={item.sub_items.total} />
              {item.sub_items.closed} of {item.sub_items.total} closed
              {item.sub_items.in_progress ? ` · ${item.sub_items.in_progress} in progress` : ""}
              {item.sub_items.all
                ? ` · ${item.sub_items.all.closed} of ${item.sub_items.all.total} at every level`
                : ""}
            </span>
          ) : null}
        </h3>
        {item.sub_items_list.length ? (
          <ul className="item-related">
            {item.sub_items_list.map((s) => (
              <li key={s.key}>
                <button type="button" onClick={() => onOpen(s.key)}>
                  <ItemStatusIcon status={s.status} />
                  <span className="mono">{s.key}</span> {s.title}
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        <AddSubItem
          onAdd={async (title) => {
            try {
              await api.addItem({ repo: item.repo, title, parent: item.key });
              setReloads((n) => n + 1);
              onChanged();
              return true;
            } catch (error) {
              toast(errorMessage(error), "danger");
              return false;
            }
          }}
        />
      </section>

      {item.reviews.length ? (
        <section className="item-section" aria-label="Reviews">
          <h3>Reviews</h3>
          <ul className="item-related">
            {waitingFirst(item.reviews).map((r) => {
              // a question opens in its session, where it is answered
              const inSession = r.kind === "question" && r.requested_by && r.session;
              return (
                <li key={r.id}>
                  <Link
                    className={r.status === "pending" ? undefined : "is-ended"}
                    to={
                      inSession
                        ? sessionPath({ agent: r.requested_by!, id: r.session! })
                        : reviewPath(r.id, settings.inbox.open_in)
                    }
                    onClick={(event) => {
                      // another review shows in this panel, while a modified
                      // click opens the link as usual
                      if (inSession || !onOpenReview || event.button !== 0) return;
                      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                      event.preventDefault();
                      onOpenReview(r.id);
                    }}
                  >
                    <ReviewStatusIcon review={r} size={14} />
                    <span className="item-related-title truncate">{r.title}</span>
                    <span className="item-review-kind">{r.kind === "question" ? "question" : r.plugin}</span>
                  </Link>
                  <button
                    type="button"
                    className="bar-button item-related-menu"
                    aria-label={`${r.title} actions`}
                    aria-haspopup="menu"
                    aria-expanded={reviewMenu?.id === r.id}
                    onClick={(event) => setReviewMenu({ id: r.id, title: r.title, anchor: event.currentTarget })}
                  >
                    <MoreHorizontal size={14} aria-hidden="true" />
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}

      {reviewMenu ? (
        <PopoverMenu
          anchor={reviewMenu.anchor}
          label={reviewMenu.title}
          align="right"
          onClose={() => setReviewMenu(null)}
          entries={[
            {
              label: `Remove from ${item.key}`,
              icon: Unlink,
              onPick: () => void removeReview(reviewMenu.id),
            },
          ]}
        />
      ) : null}

      {item.sessions.length ? (
        <section className="item-section" aria-label="Sessions">
          <h3>Sessions</h3>
          <ul className="item-related">
            {item.sessions.map((s) => (
              <li key={`${s.agent}/${s.session}`}>
                <Link to={sessionPath({ agent: s.agent, id: s.session })}>
                  <AgentIcon requestedBy={s.agent} size={13} />
                  {s.agent_session ? <span className="mono dim">{s.agent_session.slice(0, 8)}</span> : null}
                  <span className="item-related-title truncate">{s.label ?? s.agent}</span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section className="item-section" aria-label="Comments and activity">
        <h3>
          <MessagesSquare size={12} /> Comments and activity
        </h3>
        <Activity
          entries={item.timeline}
          renderComment={(entry) => (
            <CommentCard
              key={entry.id}
              comment={entry}
              repo={item.repo}
              files={item.files}
              fileUrl={fileUrl}
              onOpenFile={(name) => void openFile(name)}
              onEdit={async (body) => {
                try {
                  await api.editComment(item.key, entry.id, body);
                  setReloads((n) => n + 1);
                  return true;
                } catch (error) {
                  toast(errorMessage(error), "danger");
                  return false;
                }
              }}
              onDelete={async () => {
                try {
                  await api.deleteComment(item.key, entry.id);
                  setReloads((n) => n + 1);
                } catch (error) {
                  toast(errorMessage(error), "danger");
                }
              }}
            />
          )}
          field={
            <CommentField
              repo={item.repo}
              taken={fileNames}
              onPost={async (body, attachments) => {
                try {
                  await api.commentItem(item.key, body, attachments);
                  setReloads((n) => n + 1);
                  onChanged();
                  return true;
                } catch (error) {
                  toast(errorMessage(error), "danger");
                  return false;
                }
              }}
            />
          }
        />
      </section>

      {holding ? (
        <HoldItemDialog
          item={item}
          stopped={holding}
          onClose={() => setHolding(null)}
          onConfirm={() => {
            setHolding(null);
            void change({ status: "on_hold" });
          }}
        />
      ) : null}
      {cancelling ? (
        <CancelItemDialog
          item={item}
          onClose={() => setCancelling(false)}
          onConfirm={() => {
            setCancelling(false);
            void change({ status: "cancelled" });
          }}
        />
      ) : null}
      {deleting ? (
        <DeleteItemDialog
          item={item}
          onClose={() => setDeleting(false)}
          onDone={() => {
            setDeleting(false);
            onChanged();
            onClose();
          }}
        />
      ) : null}
    </div>
  );
}

function PanelButton({ label, onClick, icon }: { label: string; onClick: () => void; icon: React.ReactNode }) {
  return (
    <Tooltip label={label} side="bottom">
      <button type="button" className="chrome-button item-panel-button" aria-label={label} onClick={onClick}>
        {icon}
      </button>
    </Tooltip>
  );
}

/** The title, which a click or T turns into a field: Enter saves, Esc leaves. */
function EditableTitle({
  title,
  editing,
  onEdit,
  onSave,
}: {
  title: string;
  editing: boolean;
  onEdit: (on: boolean) => void;
  onSave: (title: string) => Promise<boolean>;
}) {
  if (!editing)
    return (
      <h2 className="item-panel-title">
        <button type="button" onClick={() => onEdit(true)} title="Edit the title (T)">
          {title}
        </button>
      </h2>
    );
  return <TitleField title={title} onDone={() => onEdit(false)} onSave={onSave} />;
}

/** The title's field, which starts from the title as it is when it opens. */
function TitleField({
  title,
  onDone,
  onSave,
}: {
  title: string;
  onDone: () => void;
  onSave: (title: string) => Promise<boolean>;
}) {
  const [draft, setDraft] = useState(title);
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    field.current?.focus();
    field.current?.select();
  }, []);
  const save = async () => {
    if (!draft.trim() || draft.trim() === title) return onDone();
    if (await onSave(draft.trim())) onDone();
  };
  return (
    <input
      ref={field}
      className="item-title-field"
      aria-label="Title"
      value={draft}
      autoComplete="off"
      autoCorrect="off"
      spellCheck={false}
      onChange={(e) => setDraft(e.target.value)}
      onKeyDown={editKeys({ onSave: () => void save(), onCancel: onDone })}
      onBlur={onDone}
    />
  );
}

/** An item's reviews as its panel lists them: those that wait on the person
 *  first, then those that ended, each newest first. A review's id grows
 *  with the time it was sent. */
function waitingFirst<R extends { id: string; status: string }>(reviews: R[]): R[] {
  const ended = (r: R) => (r.status === "pending" ? 0 : 1);
  return [...reviews].sort((a, b) => ended(a) - ended(b) || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
}

/** The description as Markdown source: ⌘Enter saves, Esc leaves. */
function EditableBody({
  body,
  repo,
  taken,
  onSave,
  onCancel,
}: {
  body: string;
  /** the item's repository, whose items the picker offers first */
  repo: string;
  /** the names of the files the description carries already */
  taken: string[];
  onSave: (body: string, attachments: Record<string, Attached>) => Promise<void>;
  onCancel: () => void;
}) {
  const toast = useToast();
  const [draft, setDraft] = useState(body);
  const field = useRef<HTMLTextAreaElement>(null);
  const files = useAttach({ box: field, onChange: setDraft, taken, onError: (m) => toast(m, "danger") });
  const picker = useItemPicker({ box: field, value: draft, onChange: setDraft, repo });
  useEffect(() => {
    field.current?.focus();
  }, []);
  const save = () => void onSave(draft, files.linked(draft));
  return (
    <div className="item-body-edit" {...files.handlers}>
      <textarea
        ref={field}
        aria-label="Description"
        value={draft}
        rows={8}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={editKeys({ onSave: () => !files.busy && save(), onCancel, saveOn: "mod-enter" })}
      />
      {picker}
      <div className="item-edit-actions">
        <AttachButton label="Attach a file to the description" onFiles={(f) => void files.attach(f)} />
        <span className="dim item-edit-hint">{files.busy ? "Uploading…" : "Drop or paste files to attach them"}</span>
        <span className="grow" />
        <button type="button" className="chrome-button" onClick={onCancel}>
          Cancel
        </button>
        <button type="button" className="chrome-button button-primary" disabled={files.busy} onClick={save}>
          Save
        </button>
      </div>
    </div>
  );
}

/** The description without the images and links that show a file. */
function withoutFile(body: string, name: string): string {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return body.replace(new RegExp(`!?\\[[^\\]]*\\]\\(attachment:${escaped}\\)\\n?`, "g"), "");
}

/** The link, or a field to give one; an empty one removes it. */
function EditableLink({ link, onSave }: { link: string | null; onSave: (link: string | null) => Promise<boolean> }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(link ?? "");
  const edit = () => {
    setDraft(link ?? "");
    setEditing(true);
  };
  if (!editing)
    return link ? (
      <button
        type="button"
        className="item-pill pill item-link"
        aria-label="Change the link"
        title={link}
        onClick={edit}
      >
        <Link2 size={13} aria-hidden="true" />
        <span className="item-pill-text">{link.replace(/^https?:\/\//, "")}</span>
      </button>
    ) : (
      <button type="button" className="item-pill pill is-empty" onClick={edit}>
        <Link2 size={13} aria-hidden="true" />
        Add link
      </button>
    );
  return (
    <input
      autoFocus
      className="item-link-field"
      aria-label="Link"
      placeholder="https://"
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onKeyDown={editKeys({
        onSave: () => void onSave(draft.trim() || null).then((saved) => saved && setEditing(false)),
        onCancel: () => setEditing(false),
      })}
      onBlur={() => setEditing(false)}
    />
  );
}

/** A searchable menu of items to add, behind a small button. */
function AddPicker({ label, options, onPick }: { label: string; options: WorkItem[]; onPick: (key: string) => void }) {
  return (
    <span className="item-section-action item-add-picker">
      <Select
        id="item-add-dependency"
        searchable
        label={label}
        value=""
        onChange={(v) => v && onPick(v)}
        options={[
          { value: "", label: "Add…" },
          ...options.map((o) => ({ value: o.key, label: `${o.key} ${o.title}` })),
        ]}
      />
    </span>
  );
}

/** A field that adds a sub-item: Enter adds it, and the field stays for the next. */
function AddSubItem({ onAdd }: { onAdd: (title: string) => Promise<boolean> }) {
  const [title, setTitle] = useState("");
  return (
    <input
      className="item-sub-field"
      aria-label="Add a sub-item"
      placeholder="Add a sub-item…"
      value={title}
      autoComplete="off"
      autoCorrect="off"
      spellCheck={false}
      onChange={(e) => setTitle(e.target.value)}
      onKeyDown={editKeys({
        onSave: () => {
          if (title.trim()) void onAdd(title.trim()).then((added) => added && setTitle(""));
        },
        onCancel: () => (document.activeElement as HTMLElement | null)?.blur(),
      })}
    />
  );
}

function CommentCard({
  comment,
  repo,
  files,
  fileUrl,
  onOpenFile,
  onEdit,
  onDelete,
}: {
  comment: ItemComment;
  repo: string;
  files: { name: string; media_type: string }[];
  fileUrl: (n: string) => string | null;
  onOpenFile: (name: string) => void;
  onEdit: (body: string) => Promise<boolean>;
  onDelete: () => Promise<void>;
}) {
  const [editing, setEditing] = useState(false);
  const mine = comment.author === "person";
  return (
    <div className={`item-comment ${mine ? "is-mine" : ""}`} data-testid="item-comment">
      <div className="item-comment-head">
        {mine ? <span className="item-me">You</span> : <AgentIcon requestedBy={comment.author} size={13} />}
        <b>{mine ? "You" : comment.author}</b>
        <time dateTime={comment.created_at} title={stamp(comment.created_at)}>
          {age(comment.created_at)} ago
        </time>
        {comment.edited_at ? <span className="dim">edited</span> : null}
        <span className="grow" />
        {mine && !editing ? (
          <>
            <button type="button" className="item-section-action" onClick={() => setEditing(true)}>
              Edit
            </button>
            <button type="button" className="item-section-action" onClick={() => void onDelete()}>
              Delete
            </button>
          </>
        ) : null}
      </div>
      {editing ? (
        <CommentEdit body={comment.body} repo={repo} onSave={onEdit} onDone={() => setEditing(false)} />
      ) : (
        <Markdown text={comment.body} files={[...files, ...comment.files]} fileUrl={fileUrl} onOpenFile={onOpenFile} />
      )}
      {comment.files.length ? (
        <ul className="item-files">
          {comment.files.map((f) => (
            <li key={f.name}>
              <ItemFileLink name={f.name} fileUrl={fileUrl} onOpen={onOpenFile}>
                <FileText size={12} /> {f.name}
              </ItemFileLink>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

/** A comment's text being edited, from the comment as it is when it opens:
 *  ⌘Enter saves, Esc leaves. */
function CommentEdit({
  body,
  repo,
  onSave,
  onDone,
}: {
  body: string;
  repo: string;
  onSave: (body: string) => Promise<boolean>;
  onDone: () => void;
}) {
  const [draft, setDraft] = useState(body);
  const field = useRef<HTMLTextAreaElement>(null);
  const picker = useItemPicker({ box: field, value: draft, onChange: setDraft, repo });
  return (
    <div className="item-body-edit">
      <textarea
        ref={field}
        aria-label="Comment"
        value={draft}
        rows={3}
        autoFocus
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={editKeys({
          onSave: () => void onSave(draft).then((saved) => saved && onDone()),
          onCancel: onDone,
          saveOn: "mod-enter",
        })}
      />
      {picker}
    </div>
  );
}

/** The field at the end of the timeline: ⌘Enter posts the comment. */
function CommentField({
  repo,
  taken,
  onPost,
}: {
  repo: string;
  /** the names the item's files already have */
  taken: string[];
  onPost: (body: string, attachments: Record<string, Attached>) => Promise<boolean>;
}) {
  const toast = useToast();
  const [draft, setDraft] = useState("");
  const box = useRef<HTMLTextAreaElement>(null);
  const files = useAttach({ box, onChange: setDraft, taken, onError: (m) => toast(m, "danger") });
  const picker = useItemPicker({ box, value: draft, onChange: setDraft, repo });
  const post = async () => {
    const text = draft.trim();
    if (!text || files.busy) return;
    if (await onPost(text, files.linked(text))) {
      setDraft("");
      files.reset();
    }
  };
  return (
    <div className="item-comment-drop" {...files.handlers}>
      <ComposeField
        className="item-comment-field"
        value={draft}
        onChange={setDraft}
        label="Add a comment"
        placeholder="Add a comment…"
        onSubmit={() => void post()}
        submitKey="mod-enter"
        keys={`${MOD === "⌘" ? "⌘" : "Ctrl+"}Enter to comment`}
        boxRef={box}
        tools={<AttachButton label="Attach a file to the comment" onFiles={(f) => void files.attach(f)} />}
        send={{ label: "Comment", keys: [MOD, "Enter"], disabled: !draft.trim() || files.busy }}
      />
      {picker}
    </div>
  );
}
