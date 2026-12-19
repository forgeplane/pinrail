// The Plugins section: the registered plugins, each with where it came
// from, a Notify toggle and its own settings folded under it; and the way
// in, the install panel.

import type { SettingMatch } from "./SettingsSearch";
import {
  Bell,
  BellOff,
  BookCheck,
  BookOpenText,
  ChevronRight,
  Send,
  CircleCheck,
  FolderOpen,
  Link2,
  PackagePlus,
  Trash2,
  TriangleAlert,
  Wrench,
  X,
} from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { api, inTauri, errorMessage } from "../../api/client";
import type { CatalogEntry, Plugin, SettingProperty } from "../../api/types";
import { takes } from "../../lib/format";
import { REVEAL, composing } from "../../lib/keys";
import { sourceOf } from "../../lib/links";
import { PluginBadge } from "../Badges";
import { PluginIcon } from "../PluginIcon";
import { Select } from "../Select";
import { Tooltip } from "../Tooltip";
import { useLive } from "../../state/live";
import { useToast } from "../../state/toasts";
import { useSettings } from "../../state/settings";
import { Segmented, Toggle } from "./controls";
import { InstallPanel } from "./InstallPanel";
import { SettingsGroup, SettingsPage, SettingsRow } from "./layout";

/** `focus` comes from the palette or a pick in Settings search. */
export function PluginsSection({
  focus,
  onOpenReview,
}: {
  focus: string | SettingMatch | null;
  onOpenReview: (id: string) => void;
}) {
  const focusedPlugin = typeof focus === "string" ? focus : focus?.plugin;
  const live = useLive();
  const { settings, update } = useSettings();
  const [plugins, setPlugins] = useState<Plugin[]>([]);
  /** the official plugins the app carries, to install or update */
  const [catalog, setCatalog] = useState<CatalogEntry[]>([]);
  /** a source for the install panel to open on, from a row; `n` remounts it for each */
  const [copying, setCopying] = useState<{ source: string; n: number } | null>(null);
  /** the plugin just installed, marked in the list for a moment */
  const [fresh, setFresh] = useState<string | null>(null);
  const notify = useToast();
  const native = inTauri();
  const muted = settings.notifications.muted_plugins;

  const load = useCallback(async () => {
    const [{ plugins }, { plugins: offered }] = await Promise.all([api.plugins(), api.catalog()]);
    setPlugins(plugins);
    setCatalog(offered);
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- loads from the core
    load().catch(() => {});
  }, [load, live.plugins]);

  const reveal = async (path: string) => {
    const { revealItemInDir } = await import("@tauri-apps/plugin-opener");
    revealItemInDir(path).catch(() => {});
  };
  // the folder of a plugin's skill, in the file manager
  const openSkill = async (name: string) => {
    const { invoke } = await import("@tauri-apps/api/core");
    invoke("open_plugin_skill", { name }).catch(() => {});
  };

  // the origins a plugin may open without asking, while it keeps its source
  const allowedOrigins = (p: Plugin) => {
    const permission = settings.links[p.name];
    return permission && permission.source === sourceOf(p) ? permission.origins : [];
  };
  const forgetLink = (p: Plugin, origin: string) => {
    const rest = allowedOrigins(p).filter((o) => o !== origin);
    update({ links: { [p.name]: rest.length ? { source: sourceOf(p), origins: rest } : null } });
  };

  const setNotify = (name: string, on: boolean) => {
    const next = on ? muted.filter((n) => n !== name) : [...muted.filter((n) => n !== name), name];
    update({ notifications: { muted_plugins: next } });
  };

  useEffect(() => {
    if (!fresh) return;
    const timer = window.setTimeout(() => setFresh(null), 4000);
    return () => window.clearTimeout(timer);
  }, [fresh]);

  const installed = (plugin: Plugin) => {
    notify(`${plugin.title || plugin.name} ${plugin.version} is installed`);
    setCopying(null);
    setFresh(plugin.name);
    load().catch(() => {});
  };

  const broken = plugins.filter((p) => !p.usable).length;

  return (
    <SettingsPage title="Plugins">
      <SettingsGroup caption="Install">
        <InstallPanel key={copying?.n ?? 0} initial={copying?.source} catalog={catalog} onInstalled={installed} />
      </SettingsGroup>

      <SettingsGroup
        target="Installed"
        caption={plugins.length ? `Installed (${plugins.length}${broken ? `, ${broken} broken` : ""})` : "Installed"}
      >
        {plugins.length === 0 ? (
          <SettingsRow
            label="No plugins installed"
            description="Install a plugin to let agents submit reviews of that kind"
          />
        ) : null}
        {plugins.map((p) => (
          <PluginEntry
            key={p.name}
            plugin={p}
            native={native}
            muted={muted.includes(p.name)}
            stored={settings.plugins[p.name] ?? {}}
            openRequest={focusedPlugin === p.name ? focus : null}
            fresh={fresh === p.name}
            onReveal={() => reveal(p.install?.link ? p.install.source : p.path)}
            onOpenSkill={() => openSkill(p.name)}
            onReload={() => load().catch(() => {})}
            onNotify={(on) => setNotify(p.name, on)}
            links={allowedOrigins(p)}
            onForgetLink={(origin) => forgetLink(p, origin)}
            onChange={(values) => update({ plugins: { [p.name]: values } })}
            onCopy={() => setCopying((c) => ({ source: p.install?.source ?? p.path, n: (c?.n ?? 0) + 1 }))}
            onUpdated={installed}
            onMessage={notify}
            onOpenReview={onOpenReview}
          />
        ))}
      </SettingsGroup>
    </SettingsPage>
  );
}

/** What a property's value is right now: stored, else its default. */
const valueOf = (property: SettingProperty, stored: Record<string, unknown>, key: string) =>
  key in stored ? stored[key] : property.default;

/** The choices a string property offers, when it offers any. */
const choicesOf = (property: SettingProperty): { value: string; label: string }[] | null => {
  if (property.oneOf) return property.oneOf.map((c) => ({ value: String(c.const), label: c.title ?? String(c.const) }));
  if (property.enum) return property.enum.map((v) => ({ value: String(v), label: String(v) }));
  return null;
};

/** Where a plugin came from: how, in words, and from where. */
function originOf(p: Plugin): { how: string; where: string | null } {
  const i = p.install;
  if (!i) return { how: "Built into Pinrail", where: null };
  if (i.source_kind === "index") return { how: "Installed from Pinrail's plugins as", where: i.source };
  if (i.link) return { how: "Linked to", where: i.source };
  if (i.source_kind === "archive") return { how: "Installed from the zip", where: i.source };
  return { how: "Copied from", where: i.source };
}

/** One installed plugin: its row, and its settings folded under it when it declares any. */
function PluginEntry({
  plugin: p,
  native,
  muted,
  stored,
  openRequest,
  fresh,
  onReveal,
  onOpenSkill,
  onReload,
  onNotify,
  links,
  onForgetLink,
  onChange,
  onCopy,
  onUpdated,
  onMessage,
  onOpenReview,
}: {
  plugin: Plugin;
  native: boolean;
  muted: boolean;
  stored: Record<string, unknown>;
  openRequest: string | SettingMatch | null;
  /** just installed: marked, and scrolled to */
  fresh: boolean;
  onReveal: () => void;
  /** shows the plugin's SKILL.md in the file manager */
  onOpenSkill: () => void;
  /** reads the installed plugins again */
  onReload: () => void;
  onNotify: (on: boolean) => void;
  links: string[];
  onForgetLink: (origin: string) => void;
  onChange: (values: Record<string, unknown>) => void;
  onCopy: () => void;
  /** an official plugin was updated to the version the app carries */
  onUpdated: (plugin: Plugin) => void;
  onMessage: (text: string, tone?: "ok" | "danger") => void;
  onOpenReview: (id: string) => void;
}) {
  const schema = p.usable ? p.settings_schema : null;
  const entries = schema ? Object.entries(schema.properties) : [];
  const changed = entries.filter(([key, property]) => key in stored && stored[key] !== property.default);
  const [open, setOpen] = useState(!!openRequest);
  const [removing, setRemoving] = useState<"asking" | "busy" | null>(null);
  const box = useRef<HTMLDivElement>(null);

  // asked to open by a link after the list showed: opened, and scrolled to
  const [askedOpen, setAskedOpen] = useState(openRequest);
  if (openRequest !== askedOpen) {
    setAskedOpen(openRequest);
    if (openRequest) setOpen(true);
  }
  useLayoutEffect(() => {
    if (openRequest) box.current?.scrollIntoView({ block: "start" });
  }, [openRequest]);

  useEffect(() => {
    if (fresh) box.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [fresh]);

  const resetAll = () => onChange(Object.fromEntries(entries.map(([key, property]) => [key, property.default])));
  const toggle = () => setOpen((o) => !o);

  // one of its samples, sent as a review and opened
  const [sending, setSending] = useState(false);
  const sendSample = async (sample?: string) => {
    setSending(true);
    try {
      const review = await api.sendSample(p.name, sample ? { sample } : {});
      onOpenReview(review.id);
    } catch (e) {
      setSending(false);
      onMessage(errorMessage(e, `The ${p.title || p.name} sample could not be sent`), "danger");
    }
  };

  // the plugin's skill, added to the agents' pinrail skill or taken out
  // shown at once, until the reloaded plugin agrees or the change fails
  const [skillWanted, setSkillWanted] = useState<boolean | null>(null);
  const skillStored = p.install?.skill_allowed === true;
  if (skillWanted !== null && skillWanted === skillStored) setSkillWanted(null);
  const allowSkill = async (allowed: boolean) => {
    setSkillWanted(allowed);
    try {
      await api.allowSkill(p.name, allowed);
      onReload();
    } catch (e) {
      setSkillWanted(null);
      onMessage(errorMessage(e, `The ${p.title || p.name} skill could not be changed`), "danger");
    }
  };
  const skillOn = skillWanted ?? skillStored;

  // an official plugin, to the newer version the app carries
  const [updating, setUpdating] = useState(false);
  const updateNow = async () => {
    if (!p.install) return;
    setUpdating(true);
    try {
      onUpdated(await api.installPlugin({ id: p.install.source }));
    } catch (e) {
      onMessage(errorMessage(e, `${p.title || p.name} could not be updated`), "danger");
    } finally {
      setUpdating(false);
    }
  };

  const remove = async () => {
    setRemoving("busy");
    try {
      await api.removePlugin(p.name);
      // the row goes with the plugins_reloaded notice
      onMessage(`${p.title || p.name} plugin was removed`);
    } catch (e) {
      setRemoving(null);
      onMessage(errorMessage(e, `The ${p.title || p.name} plugin could not be removed`), "danger");
    }
  };

  const linked = p.install?.link ?? false;
  // installed by the person: every installed plugin, official or not
  const ownInstall = p.install;
  const origin = originOf(p);
  // asked before a removal, in place of whatever the line says
  const ask = removing ? (
    <span className="settings-plugin-ask" data-testid="plugin-remove-ask">
      Remove {p.title || p.name}?
      {linked ? " The folder stays where it is." : " Reviews that rendered from it keep doing so."}
      <button type="button" className="settings-reset-link danger" onClick={remove} disabled={removing === "busy"}>
        {removing === "busy" ? "Removing…" : "Remove"}
      </button>
      <button
        type="button"
        className="settings-reset-link"
        onClick={() => setRemoving(null)}
        disabled={removing === "busy"}
      >
        Keep
      </button>
    </span>
  ) : null;
  // Under the badge, only what answers a click and what was dropped; where
  // the plugin came from and what it takes are in its details.
  const note =
    ask ??
    (p.settings_error ? (
      <span className="danger">Settings ignored: {p.settings_error}</span>
    ) : p.sample_errors?.length ? (
      <span className="danger">Sample ignored: {p.sample_errors.join("; ")}</span>
    ) : p.attachment_errors?.length ? (
      <span className="danger">Files: {p.attachment_errors.join("; ")}</span>
    ) : p.capabilities_error ? (
      <span className="danger">Capabilities: {p.capabilities_error}</span>
    ) : null);

  return (
    <div
      ref={box}
      className={`settings-plugin ${open ? "is-open" : ""} ${fresh ? "is-fresh" : ""}`}
      data-testid={`plugin-row-${p.name}`}
    >
      <SettingsRow
        icon={<PluginIcon icon={p.icon} size={16} strokeWidth={1.75} />}
        target={`plugin:${p.name}`}
        label={p.title || p.name}
        description={
          <span className="settings-plugin-line">
            <PluginBadge name={p.name} version={p.version} icon={p.icon} />
            {p.error ? (
              // why it is broken, on hover or keyboard focus
              <Tooltip label={p.error} tone="danger">
                <span className="with-icon danger" tabIndex={0} data-testid="plugin-broken">
                  <TriangleAlert size={12} />
                  broken
                </span>
              </Tooltip>
            ) : (
              <span className="with-icon ok">
                {linked ? <Link2 size={12} /> : p.dev ? <Wrench size={12} /> : <CircleCheck size={12} />}
                {linked ? "linked" : p.dev ? "development" : "ready"}
              </span>
            )}
            {p.skill ? (
              // a skill for the agents, and whether it reaches them yet
              <Tooltip
                label={
                  skillOn
                    ? "Has a skill for your agents, which is in their pinrail skill."
                    : "Has a skill for your agents, which is turned off."
                }
              >
                <span
                  className={`with-icon ${skillOn ? "ok" : "settings-skill-off"}`}
                  tabIndex={0}
                  aria-label={skillOn ? "Skill turned on" : "Skill turned off"}
                  data-testid="plugin-has-skill"
                >
                  {skillOn ? <BookCheck size={12} /> : <BookOpenText size={12} />}
                  skill
                </span>
              </Tooltip>
            ) : null}
          </span>
        }
        note={note}
        onClick={toggle}
      >
        {p.update && p.install?.source_kind === "index" ? (
          <button
            type="button"
            className="chrome-button settings-plugin-update"
            onClick={updateNow}
            disabled={updating}
          >
            {updating ? "Updating…" : `Update to ${p.update}`}
          </button>
        ) : null}
        {native ? (
          <Tooltip label={REVEAL}>
            <button type="button" className="bar-button" onClick={onReveal} aria-label={`Reveal ${p.name}`}>
              <FolderOpen size={15} />
            </button>
          </Tooltip>
        ) : null}
        {ownInstall && linked ? (
          <Tooltip label="Install a copy of this linked plugin">
            <button type="button" className="bar-button" onClick={onCopy} aria-label={`Install a copy of ${p.name}`}>
              <PackagePlus size={15} />
            </button>
          </Tooltip>
        ) : null}
        {ownInstall ? (
          <Tooltip label="Remove">
            <button
              type="button"
              className="bar-button"
              onClick={() => setRemoving("asking")}
              aria-label={`Remove ${p.name}`}
              disabled={removing !== null}
            >
              <Trash2 size={15} />
            </button>
          </Tooltip>
        ) : null}
        <Tooltip
          label={
            muted
              ? "Notifications are off for this plugin. Click to turn them on"
              : "Notifies you when a review for this plugin arrives. Click to turn notifications off"
          }
        >
          <button
            type="button"
            role="switch"
            aria-checked={!muted}
            aria-label={`Notify for ${p.name}`}
            data-setting={`notify:${p.name}`}
            className={`bar-button settings-notify ${muted ? "is-muted" : ""}`}
            onClick={() => onNotify(muted)}
          >
            {muted ? <BellOff size={15} /> : <Bell size={15} />}
          </button>
        </Tooltip>
        <Tooltip label={open ? "Hide the details" : "Show the details and settings"}>
          <button
            type="button"
            className="bar-button settings-plugin-toggle"
            aria-expanded={open}
            aria-label={`Details of ${p.name}`}
            onClick={toggle}
          >
            <ChevronRight size={15} className={open ? "is-open" : ""} />
          </button>
        </Tooltip>
      </SettingsRow>
      {open ? (
        <div className="settings-subrows" data-testid="plugin-details">
          {p.error ? (
            <p className="notice notice-danger settings-plugin-error" data-testid="plugin-error">
              This plugin is broken: {p.error}
            </p>
          ) : null}
          <dl className="settings-plugin-details">
            <dt>Version</dt>
            <dd>{p.version}</dd>
            <dt>Source</dt>
            <dd className="settings-plugin-origin">
              <span>
                {origin.how} {origin.where ? <span className="mono">{origin.where}</span> : null}
              </span>
              {p.install?.modified ? (
                <span className="danger with-icon">
                  <TriangleAlert size={11} /> Modified since installation
                </span>
              ) : null}
            </dd>
            {p.attachments ? (
              <>
                <dt>Files</dt>
                <dd data-testid="plugin-takes">{takes(p.attachments)}</dd>
              </>
            ) : null}
            {p.capabilities?.includes("clipboard") ? (
              <>
                <dt>Clipboard</dt>
                <dd data-testid="plugin-clipboard">Can copy text and images from its reviews</dd>
              </>
            ) : null}
            {p.skill ? (
              <>
                <dt>Skill</dt>
                <dd data-setting={`skill:${p.name}`} className="settings-plugin-skill" data-testid="plugin-skill">
                  <Toggle label={`Skill of ${p.name}`} checked={skillOn} onChange={allowSkill} />
                  <span>{skillOn ? "In your agents' pinrail skill" : "Off. Read it before you turn it on."}</span>
                  {native ? (
                    <Tooltip label="Open the skill's folder">
                      <button
                        type="button"
                        className="bar-button"
                        onClick={onOpenSkill}
                        aria-label={`Open the folder of the ${p.name} skill`}
                      >
                        <FolderOpen size={15} />
                      </button>
                    </Tooltip>
                  ) : null}
                </dd>
              </>
            ) : p.skill_error ? (
              <>
                <dt>Skill</dt>
                <dd className="danger" data-testid="plugin-skill">
                  Not used: {p.skill_error}
                </dd>
              </>
            ) : null}
            {links.length ? (
              <>
                <dt>Opens without asking</dt>
                <dd className="settings-plugin-links" data-testid="plugin-links">
                  {links.map((origin) => (
                    <span key={origin} className="settings-link-chip mono">
                      {origin}
                      <button
                        type="button"
                        className="settings-link-forget"
                        aria-label={`Ask again before opening ${origin}`}
                        onClick={() => onForgetLink(origin)}
                      >
                        <X size={12} />
                      </button>
                    </span>
                  ))}
                </dd>
              </>
            ) : null}
          </dl>
          {p.usable && p.samples?.length ? (
            <div className="settings-plugin-actions">
              {p.samples.length === 1 ? (
                <button type="button" className="chrome-button" onClick={() => sendSample()} disabled={sending}>
                  <Send size={13} /> Send a sample
                </button>
              ) : (
                p.samples.map((sample) => (
                  <button
                    key={sample}
                    type="button"
                    className="chrome-button"
                    onClick={() => sendSample(sample)}
                    disabled={sending}
                  >
                    <Send size={13} /> {sample}
                  </button>
                ))
              )}
              <span className="dim">
                {p.samples.length === 1 ? "A review" : "Reviews"} with made-up content, to see how it looks
              </span>
            </div>
          ) : null}
          {entries.length ? (
            <div className="settings-subrows-head">
              <span className="settings-subrows-title">Settings</span>
              {changed.length ? (
                <button type="button" className="settings-reset-link" onClick={resetAll}>
                  Reset all to defaults
                </button>
              ) : null}
            </div>
          ) : null}
          {entries.map(([key, property]) => (
            <SettingRow
              key={key}
              plugin={p.name}
              name={key}
              property={property}
              value={valueOf(property, stored, key)}
              onChange={(v) => onChange({ [key]: v })}
            />
          ))}
        </div>
      ) : null}
    </div>
  );
}

/** A row for one property, its control from the property's type. */
function SettingRow({
  plugin,
  name,
  property,
  value,
  onChange,
}: {
  plugin: string;
  name: string;
  property: SettingProperty;
  value: unknown;
  onChange: (value: unknown) => void;
}) {
  const label = property.title ?? name;
  const id = `plugin-setting-${plugin}-${name}`;
  const isDefault = value === property.default;
  const choices = property.type === "string" ? choicesOf(property) : null;
  const [text, setText] = useState(String(value ?? ""));
  // a value changed elsewhere replaces what the field shows
  const [shown, setShown] = useState(value);
  if (value !== shown) {
    setShown(value);
    setText(String(value ?? ""));
  }

  const commitText = () => {
    if (property.type === "string") {
      if (text !== value) onChange(text);
      return;
    }
    const n = property.type === "integer" ? parseInt(text, 10) : parseFloat(text);
    if (Number.isNaN(n)) {
      setText(String(value ?? ""));
      return;
    }
    const bounded = Math.min(property.maximum ?? Infinity, Math.max(property.minimum ?? -Infinity, n));
    if (bounded !== value) onChange(bounded);
    else setText(String(bounded));
  };

  let control: React.ReactNode;
  if (property.type === "boolean") {
    control = <Toggle label={label} checked={value === true} onChange={onChange} />;
  } else if (choices && choices.length <= 4) {
    control = <Segmented label={label} value={String(value)} options={choices} onChange={onChange} />;
  } else if (choices) {
    control = <Select label={label} value={String(value)} options={choices} onChange={onChange} />;
  } else {
    control = (
      <input
        id={id}
        className="settings-input"
        type={property.type === "string" ? "text" : "number"}
        aria-label={label}
        value={text}
        min={property.minimum}
        max={property.maximum}
        step={property.type === "integer" ? 1 : "any"}
        onChange={(e) => setText(e.target.value)}
        onBlur={commitText}
        onKeyDown={(e) => e.key === "Enter" && !composing(e) && commitText()}
      />
    );
  }

  return (
    <SettingsRow
      target={`property:${plugin}:${name}`}
      label={label}
      description={property.description}
      note={
        isDefault ? undefined : (
          <button type="button" className="settings-reset-link" onClick={() => onChange(property.default)}>
            {property.default === "" ? "Reset to empty" : `Reset to ${String(property.default)}`}
          </button>
        )
      }
    >
      {control}
    </SettingsRow>
  );
}
