import React, { useEffect, useMemo, useRef, useState } from "react";
import type { PlaybackClock, Run } from "./arrangement.tsx";
import type { Provider, ProviderConfig } from "./agent.ts";
import type { Song, Track } from "./model.ts";
import { Arrangement, Position } from "./arrangement.tsx";
import { PianoRoll } from "./pianoroll.tsx";
import { createRoot } from "react-dom/client";
import {
  MAX_BARS,
  MAX_TRACKS,
  commonMeters,
  meterOf,
  migrate,
  parseMeter,
  score,
  songDuration,
  starter,
  validate,
} from "./model.ts";
import { liveMixer, measure, render, wav } from "./audio.ts";
import { compose, models, providers } from "./agent.ts";
import { analyze } from "./analysis.ts";
import type { ChatGPTSession } from "./chatgpt.ts";
import {
  callbackPath,
  chatGPTAvailable,
  chatGPTModels,
  connectChatGPT,
  relayChatGPTCallback,
} from "./chatgpt.ts";
import "./style.css";

function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob),
    a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}
interface Project {
  id: string;
  version: 2;
  song: Song;
  history: string[];
}

// A session-only identity follows immutable track edits and never enters project JSON.
const identity = Symbol("track");
type SessionTrack = Track & { [identity]?: symbol };
function identify(song: Song, before?: Song): Song {
  const previous = (before?.tracks ?? []) as SessionTrack[];
  const used = new Set(song.tracks.map((t) => (t as SessionTrack)[identity]));
  return {
    ...song,
    tracks: song.tracks.map((t, i) => {
      if ((t as SessionTrack)[identity]) return t;
      const named = previous.filter(
        (p) => p.name === t.name && !used.has(p[identity]),
      );
      const match =
        named.length === 1
          ? named[0]
          : previous.length === song.tracks.length
            ? previous[i]
            : undefined;
      const token =
        match?.[identity] && !used.has(match[identity])
          ? match[identity]
          : Symbol();
      used.add(token);
      return { ...t, [identity]: token };
    }),
  };
}
const fresh = (song = starter()): Project => ({
  id: crypto.randomUUID(),
  version: 2,
  song: identify(song),
  history: [],
});
function read(input: unknown): Project {
  const doc = input as {
    version?: unknown;
    history?: unknown;
    song?: unknown;
  } | null;
  if (
    (doc?.version !== 1 && doc?.version !== 2) ||
    !Array.isArray(doc.history) ||
    doc.history.length > 50 ||
    doc.history.some((s) => typeof s !== "string" || s.length > 2000)
  )
    throw Error("Unsupported project file.");
  const song = doc.version === 1 ? migrate(doc.song) : validate(doc.song);
  return { ...fresh(song), history: doc.history };
}
const storage = "daisic.web.projects.v1";
/** Keep unreadable records intact alongside the editable projects. */
function parse(
  raw: string | null,
  unreadable: React.RefObject<unknown[]>,
): Project[] {
  const docs: unknown = JSON.parse(raw ?? "null");
  if (!Array.isArray(docs)) throw Error("Invalid library.");
  const valid: Project[] = [],
    skipped: unknown[] = [],
    ids = new Set<string>();
  for (const entry of docs) {
    try {
      if (typeof entry?.id !== "string" || !entry.id || ids.has(entry.id))
        throw Error("Invalid project ID");
      valid.push({ ...read(entry), id: entry.id });
      ids.add(entry.id);
    } catch {
      skipped.push(entry);
    }
  }
  if (!valid.length) throw Error("No readable projects.");
  unreadable.current = skipped;
  return valid;
}
function trimTrackToEnd(t: Track, end: number): Track {
  const auto = t.automation
    ?.map((l) => ({
      ...l,
      points: l.points.filter((p) => p.tick <= end),
    }))
    .filter((l) => l.points.length > 0);
  const copy: Track = {
    ...t,
    notes: t.notes
      .filter((n) => n.start < end)
      .map((n) => ({
        ...n,
        length: Math.min(n.length, end - n.start),
      })),
  };
  if (auto?.length) copy.automation = auto;
  else delete copy.automation;
  return copy;
}
const Icon = ({ d }: { d: string }) => (
  <svg viewBox="0 0 24 24" aria-hidden="true">
    <path d={d} />
  </svg>
);
const moon = "M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z",
  sun =
    "M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4";
function Studio() {
  const [native, setNative] = useState(false);
  // Unapplied Code tab text and the arrangement JSON it was written against.
  type Draft = { text: string; base: string };
  const [drafts, setDrafts] = useState<Record<string, Draft | null>>({});
  const [dark, setDark] = useState(
    () =>
      (localStorage.getItem("daisic.theme") ??
        (matchMedia("(prefers-color-scheme: dark)").matches
          ? "dark"
          : "light")) === "dark",
  );
  useEffect(() => {
    document.documentElement.dataset.theme = dark ? "dark" : "light";
  }, [dark]);
  useEffect(() => {
    fetch("/api/native")
      .then((r) => (r.ok ? r.json() : false))
      .then((v) => setNative(v === true))
      .catch(() => {});
  }, []);
  useEffect(() => {
    const media = matchMedia("(prefers-color-scheme: dark)");
    const sync = () => {
      const theme = localStorage.getItem("daisic.theme");
      setDark(theme ? theme === "dark" : media.matches);
    };
    media.addEventListener("change", sync);
    window.addEventListener("storage", sync);
    return () => {
      media.removeEventListener("change", sync);
      window.removeEventListener("storage", sync);
    };
  }, []);
  const unreadable = useRef<unknown[]>([]);
  const stored = useRef(localStorage.getItem(storage));
  const [library, setLibrary] = useState(() => {
    const raw = localStorage.getItem(storage);
    if (raw) return parse(raw, unreadable);
    const initial = [fresh()];
    stored.current = JSON.stringify(initial);
    localStorage.setItem(storage, stored.current);
    return initial;
  });
  // The newest saved library, for async work that outlives a render.
  const latest = useRef(library);
  latest.current = library;
  const [id, select] = useState<string>(
      () =>
        library.find((d) => d.id === sessionStorage.getItem("daisic.active"))
          ?.id ?? library[0].id,
    ),
    doc = library.find((d) => d.id === id)!,
    song = doc.song;
  useEffect(() => {
    sessionStorage.setItem("daisic.active", id);
  }, [id]);
  const draft = drafts[id] ?? null;
  const setDraft = (value: Draft | null) =>
    setDrafts((d) => ({ ...d, [id]: value }));
  const [tab, tabTo] = useState("Create"),
    [panel, open] = useState(""),
    [message, status] = useState("Ready"),
    [prompt, ask] = useState("");
  const [config, cfg] = useState<ProviderConfig>(() => {
      const defaults: ProviderConfig = {
        provider: "OpenRouter",
        endpoint: "",
        key: "",
        model: "",
        limit: 8000,
      };
      try {
        const prefs = JSON.parse(
          localStorage.getItem("daisic.provider") ?? "null",
        );
        if (!prefs || !Object.hasOwn(providers, prefs.provider))
          return defaults;
        return {
          ...defaults,
          provider: prefs.provider,
          model: typeof prefs.model === "string" ? prefs.model : "",
          limit: Number(prefs.limit) || defaults.limit,
          endpoint: typeof prefs.endpoint === "string" ? prefs.endpoint : "",
        };
      } catch {
        return defaults;
      }
    }),
    [choices, list] = useState<string[]>([]);
  useEffect(() => {
    const { provider, model, limit, endpoint } = config;
    let base = "";
    if (URL.canParse(endpoint)) {
      const url = new URL(endpoint);
      if (
        url.protocol === "https:" &&
        !url.username &&
        !url.password &&
        !url.search &&
        !url.hash
      )
        base = endpoint;
    }
    localStorage.setItem(
      "daisic.provider",
      JSON.stringify({ provider, model, limit, endpoint: base }),
    );
  }, [config.provider, config.model, config.limit, config.endpoint]);
  const [hasChatGPT, setHasChatGPT] = useState(false);
  const [chatGPT, setChatGPT] = useState<ChatGPTSession | null>(null);
  const [planModels, setPlanModels] = useState<{ id: string; name: string }[]>(
    [],
  );
  useEffect(() => {
    const controller = new AbortController();
    void chatGPTAvailable(controller.signal)
      .then(setHasChatGPT)
      .catch(() => {});
    return () => controller.abort();
  }, []);
  const [steps, setSteps] = useState<string[]>([]);
  const [outcome, setOutcome] = useState<{
    summary: string;
    steps: string[];
    knowledge: string[];
  } | null>(null);
  const [busy, work] = useState(false),
    [playing, playState] = useState(false),
    [past, setPast] = useState<Project[]>([]),
    [future, setFuture] = useState<Project[]>([]),
    [trackIndex, setTrack] = useState(0);
  const merged = useRef<{ key: string; at: number } | null>(null),
    current = Math.min(trackIndex, song.tracks.length - 1);
  const active = useRef<AbortController | null>(null),
    sound = useRef<AudioContext | null>(null),
    clock = useRef<PlaybackClock | null>(null),
    scheduler = useRef<number | undefined>(undefined),
    version = useRef(0),
    file = useRef<HTMLInputElement>(null);
  function stop() {
    version.current++;
    window.clearInterval(scheduler.current);
    if (sound.current) {
      void sound.current.close();
      sound.current = null;
    }
    clock.current = null;
    playState(false);
  }
  function save(next: Project[]) {
    if (localStorage.getItem(storage) !== stored.current)
      throw Error("Another tab changed the library. Reload before editing.");
    const serialized = JSON.stringify([...next, ...unreadable.current]);
    localStorage.setItem(storage, serialized);
    stored.current = serialized;
    latest.current = next;
    setLibrary(next);
  }
  const histories = useRef(
    new Map<string, { base: string; past: Project[]; future: Project[] }>(),
  );
  function forget(nextId: string) {
    if (latest.current.some((p) => p.id === id))
      histories.current.set(id, { base: JSON.stringify(doc), past, future });
    else histories.current.delete(id);
    const previous = histories.current.get(nextId);
    const valid =
      previous?.base ===
      JSON.stringify(latest.current.find((p) => p.id === nextId));
    ask("");
    setPast(valid ? previous!.past : []);
    setFuture(valid ? previous!.future : []);
    setTrack(0);
    merged.current = null;
  }
  function put(next: Project) {
    validate(next.song);
    save(latest.current.map((d) => (d.id === id ? next : d)));
  }
  const saved = () => {
    const d = latest.current.find((d) => d.id === id);
    if (!d) throw Error("This project was deleted in another window.");
    return d;
  };
  /** Pointer gestures start separate undo steps. Repeated nudges are grouped briefly. */
  function change(next: Project, merge?: string) {
    const before = saved();
    if (JSON.stringify(next) === JSON.stringify(before)) return;
    next = { ...next, song: identify(next.song, before.song) };
    put(next);
    if (merge === "mute" || merge === "solo" || merge === "project-name") {
      const updateSnapshot = (snapshot: Project): Project => {
        if (merge === "project-name")
          return {
            ...snapshot,
            song: { ...snapshot.song, name: next.song.name },
          };
        const changed = next.song.tracks.find(
          (t, i) => t[merge] !== before.song.tracks[i][merge],
        ) as SessionTrack;
        return {
          ...snapshot,
          song: {
            ...snapshot.song,
            tracks: snapshot.song.tracks.map((t: SessionTrack) =>
              t[identity] === changed[identity]
                ? { ...t, [merge]: changed[merge] }
                : t,
            ),
          },
        };
      };
      setPast((p) => p.map(updateSnapshot));
      setFuture((f) => f.map(updateSnapshot));
      merged.current = null;
      return;
    }
    const now = Date.now(),
      last = merged.current;
    if (
      !(
        merge &&
        last?.key === merge &&
        (merge !== "nudge" || now - last.at < 1500)
      )
    )
      setPast((p) => [...p.slice(-99), before]);
    merged.current = merge ? { key: merge, at: now } : null;
    setFuture([]);
  }
  const edit = (next: Song, merge?: string) =>
    change({ ...doc, song: next }, merge);
  function undo() {
    if (!past.length) return;
    put({ ...past.at(-1)!, history: doc.history });
    setPast((p) => p.slice(0, -1));
    setFuture((f) => [doc, ...f].slice(0, 100));
    merged.current = null;
  }
  function redo() {
    if (!future.length) return;
    put({ ...future[0], history: doc.history });
    setFuture((f) => f.slice(1));
    setPast((p) => [...p, doc]);
    merged.current = null;
  }
  function add(next: Project, others: Project[] = []) {
    save([...latest.current, next, ...others]);
    stop();
    select(next.id);
    forget(next.id);
    open("");
  }
  const run: Run = async (fn) => {
    try {
      await fn();
    } catch (e) {
      if (e instanceof Error && e.message.includes("Reconnect in Settings"))
        setChatGPT(null);
      status(
        e instanceof Error && e.name === "AbortError"
          ? "Cancelled"
          : (e instanceof Error && e.message) || "Operation failed",
      );
    }
  };
  /** Loops the mix from a fraction of the song; replaces any running playback. */
  async function play(at = 0) {
    stop();
    const token = version.current;
    const ctx = new AudioContext();
    sound.current = ctx;
    playState(true);
    try {
      await ctx.resume();
      if (version.current !== token) return;
      let previous = saved().song;
      let length = songDuration(previous);
      let origin = ctx.currentTime - at * length;
      let scheduled = ctx.currentTime;
      const mixer = liveMixer(ctx);
      function fill() {
        const current = saved().song;
        const now = ctx.currentTime;
        if (
          previous.bpm !== current.bpm ||
          previous.bars !== current.bars ||
          previous.meter !== current.meter
        ) {
          const elapsed = (((now - origin) % length) + length) % length;
          const beat = (elapsed * previous.bpm) / 60;
          length = songDuration(current);
          origin = now - (((beat * 60) / current.bpm) % length);
        }
        previous = current;
        clock.current = { ctx, t0: origin, length };
        const until = now + 0.12;
        mixer.schedule(
          current,
          origin,
          Math.max(now, scheduled),
          until,
          scheduled === first,
        );
        scheduled = until;
      }
      const first = scheduled;
      fill();
      scheduler.current = window.setInterval(fill, 35);
    } catch (error) {
      if (version.current === token) {
        stop();
        throw error;
      }
    }
  }
  // Another browser window saved the library: show its version here.
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (
        e.storageArea !== localStorage ||
        (e.key !== storage && e.key !== null)
      )
        return;
      const raw = localStorage.getItem(storage);
      if (raw === stored.current) return;
      let next;
      try {
        next = parse(raw, unreadable);
      } catch {
        status(
          "Another window saved an unreadable library. Reload before editing.",
        );
        return;
      }
      // Preserve track identities and history for projects untouched by another tab.
      next = next.map((project) => {
        const old = latest.current.find((p) => p.id === project.id);
        return old && JSON.stringify(old) === JSON.stringify(project)
          ? old
          : project;
      });
      const before = latest.current.find((d) => d.id === id),
        mine = next.find((d) => d.id === id);
      stored.current = raw;
      latest.current = next;
      setLibrary(next);
      if (!mine) {
        stop();
        select(next[0].id);
        forget(next[0].id);
        status("The open project was deleted in another window");
      } else if (JSON.stringify(mine) !== JSON.stringify(before)) {
        // Undo steps were taken against the replaced version.
        setPast([]);
        setFuture([]);
        merged.current = null;
        status("Updated from another window");
      }
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  });
  // Keep the same track selected when other edits reorder or remove tracks.
  const picked = useRef({ id, song, index: trackIndex, name: "" });
  useEffect(() => {
    const p = picked.current;
    let i = current;
    if (
      p.id === id &&
      p.index === trackIndex &&
      p.song !== song &&
      !song.tracks.some(
        (t) => t.notes === p.song.tracks[p.index]?.notes && t.name !== p.name,
      ) &&
      song.tracks[current].name !== p.name
    ) {
      const found = song.tracks
        .map((t, j) => (t.name === p.name ? j : -1))
        .filter((j) => j >= 0)
        .sort((a, b) => Math.abs(a - current) - Math.abs(b - current))[0];
      if (found !== undefined) {
        i = found;
        setTrack(found);
      }
    }
    picked.current = {
      id,
      song,
      index: i === current ? trackIndex : i,
      name: song.tracks[i].name,
    };
  }, [id, song, trackIndex, current]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (panel || e.defaultPrevented) return;
      if (
        e.target instanceof Element &&
        e.target.closest(
          "input:not([type=range]), textarea, [contenteditable=true], dialog",
        )
      )
        return;
      const mod = e.ctrlKey || e.metaKey,
        key = e.key.toLowerCase();
      if (e.key === " " && !mod) {
        e.preventDefault();
        if (e.repeat) return;
        run(playing ? stop : play);
      } else if (mod && !busy && (key === "z" || key === "y")) {
        e.preventDefault();
        run(key === "y" || e.shiftKey ? redo : undo);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });
  async function task(
    fn: (signal: AbortSignal) => Promise<void>,
    deadline: number | null = 90000,
  ) {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    work(true);
    status(
      deadline === 300000 ? "Signing in to ChatGPT…" : "Contacting provider…",
    );
    const timer =
      deadline === null
        ? undefined
        : setTimeout(
            () =>
              controller.abort(new Error("Connection timed out. Try again.")),
            deadline,
          );
    try {
      await fn(controller.signal);
    } catch (error) {
      controller.signal.throwIfAborted();
      throw error;
    } finally {
      clearTimeout(timer);
      active.current = null;
      work(false);
    }
  }
  async function refreshPlanModels(
    session: ChatGPTSession,
    signal: AbortSignal,
  ) {
    const found = await chatGPTModels(session, signal);
    setPlanModels(found);
    cfg((current) => ({
      ...current,
      model: found.some(({ id }) => id === current.model)
        ? current.model
        : (found[0]?.id ?? ""),
    }));
    status(
      found.length
        ? "Connected to ChatGPT"
        : "No models available on this ChatGPT plan.",
    );
  }
  function signInChatGPT(newAccount = false) {
    return task(async (signal) => {
      const session = await connectChatGPT(signal, newAccount);
      setChatGPT(session);
      setPlanModels([]);
      cfg((current) => ({ ...current, model: "" }));
      await refreshPlanModels(session, signal);
    }, 300000);
  }
  async function create() {
    let exportSong: Song | undefined;
    setSteps([]);
    setOutcome(null);
    const started = Date.now();
    await task(async (signal) => {
      // Guides load with the first request so opening the studio stays light.
      const { knowledge } = await import("./knowledge-bundle.ts");
      const result = await compose(
        config,
        song,
        prompt.trim(),
        signal,
        chatGPT,
        {
          knowledge,
          history: doc.history,
          onProgress: (step) => {
            status(step + "…");
            setSteps((all) => [...all, step]);
          },
          measure: async (s) => measure(await render(s)),
        },
      );
      signal.throwIfAborted();
      const base = saved();
      if (JSON.stringify(base) !== JSON.stringify(doc))
        throw Error(
          "The project changed during generation. Send the request again.",
        );
      const receipt = [
        result.usage != null ? result.usage + " tokens" : "usage unavailable",
        result.cost != null ? "USD " + result.cost : null,
        result.turns + (result.turns === 1 ? " round" : " rounds"),
        Math.round((Date.now() - started) / 1000) + " s",
      ]
        .filter(Boolean)
        .join(" · ");
      setOutcome({
        summary: result.summary,
        steps: result.steps,
        knowledge: result.knowledge,
      });
      if (!result.changed) {
        status("No changes · " + receipt);
        return;
      }
      change({
        ...base,
        song: result.song,
        history: [
          ...base.history,
          (prompt + " — " + result.summary + " — " + receipt).slice(0, 2000),
        ].slice(-50),
      });
      ask("");
      status("Arrangement saved · " + receipt);
      if (result.renderWav) exportSong = result.song;
    }, null);
    // The export is a separate user action after the provider request finishes.
    if (
      exportSong &&
      confirm(
        "The model asked to export " + exportSong.name + ".wav. Download it?",
      )
    ) {
      const buffer = await render(exportSong);
      download(wav(buffer), exportSong.name + ".wav");
    }
  }
  const btn = (
    label: string,
    fn: Parameters<Run>[0],
    disabled = false,
    className?: string,
  ) => (
    <button className={className} disabled={disabled} onClick={() => run(fn)}>
      {label}
    </button>
  );
  const [exporting, setExporting] = useState(false);
  const report = useMemo(() => analyze(song), [song]);
  const [level, setLevel] = useState<{
    song: Song;
    text: string;
  } | null>(null);
  async function exportAudio(action: () => Promise<void>) {
    setExporting(true);
    status("Rendering WAV…");
    try {
      await action();
      status("WAV exported");
    } finally {
      setExporting(false);
    }
  }
  const wavFile = async (track?: Track) => {
    const b = await render(song, track);
    download(wav(b), (track?.name || song.name) + ".wav");
    status("WAV exported");
  };
  const meter = meterOf(song);
  const meterChoices = (commonMeters as readonly string[]).includes(meter.label)
    ? (commonMeters as readonly string[])
    : [meter.label, ...commonMeters];
  const json = JSON.stringify(song, null, 2),
    dirty = draft !== null && draft.text !== draft.base && draft.text !== json,
    // The song changed in another tab, by undo or by the AI after editing began.
    stale = dirty && draft.base !== json;
  let problem = "";
  if (dirty)
    try {
      validate(JSON.parse(draft.text));
    } catch (e) {
      problem = e instanceof Error ? e.message : "Invalid arrangement.";
    }
  const applyDraft = () =>
    run(() => {
      if (!draft) return;
      if (stale)
        throw Error("The arrangement changed. Revert before applying.");
      change({ ...doc, song: validate(JSON.parse(draft.text)) });
      setDraft(null);
      status("Arrangement data applied");
    });
  return (
    <>
      <header>
        <strong className="wordmark">daisic</strong>
        {btn(song.name + " ▾", () => open("Projects"), busy)}
        <span className="spacer" />
        <div className="transport">
          {btn(
            playing ? "■ Stop" : "▶ Play",
            playing ? stop : play,
            false,
            "play",
          )}
          <Position clock={clock} playing={playing} />
          <small>{song.bpm} BPM</small>
        </div>
        <span className="spacer" />
        {btn("Export", () => open("Export"), busy)}
        {btn("Settings", () => open("Settings"), busy)}
        <button
          className="icon"
          aria-label={dark ? "Light theme" : "Dark theme"}
          title={dark ? "Light theme" : "Dark theme"}
          onClick={() => {
            localStorage.setItem("daisic.theme", dark ? "light" : "dark");
            setDark(!dark);
          }}
        >
          <Icon d={dark ? sun : moon} />
        </button>
      </header>
      <nav>
        <div className="tabs">
          {["Create", "Song", "Code"].map((x) => (
            <button key={x} aria-pressed={tab === x} onClick={() => tabTo(x)}>
              {x}
            </button>
          ))}
        </div>
        <span className="spacer" />
        {btn("Undo", undo, busy || !past.length)}
        {btn("Redo", redo, busy || !future.length)}
      </nav>
      <main
        onPointerDownCapture={() => {
          merged.current = null;
        }}
        onKeyDownCapture={(e) => {
          if (
            !e.repeat &&
            e.target instanceof HTMLInputElement &&
            e.target.type === "range"
          )
            merged.current = null;
        }}
      >
        {tab === "Create" ? (
          <section className="composer">
            <h1>Make music with AI</h1>
            <p>Describe a song or a change to your arrangement.</p>
            <label>
              Describe your music
              <textarea
                maxLength={1800}
                disabled={busy}
                value={prompt}
                onChange={(e) => ask(e.target.value)}
                placeholder="Something quiet for reading on a rainy afternoon…"
              />
            </label>
            {!prompt && !busy && (
              <div className="row examples">
                {[
                  "Music for a rainy dawn",
                  "132 BPM, F# minor UK garage with a syncopated bass and drums",
                  "Make the chorus bigger and add a counter-melody",
                ].map((example) => (
                  <button
                    key={example}
                    className="sm"
                    onClick={() => ask(example)}
                  >
                    {example}
                  </button>
                ))}
              </div>
            )}
            <div className="row">
              <button
                className="primary"
                disabled={busy || !prompt.trim()}
                onClick={() => run(create)}
              >
                Create song
              </button>
              {busy && btn("Cancel", () => active.current?.abort())}
              {btn("Connect provider", () => open("Settings"), busy)}
            </div>
            {(busy ? steps.length > 0 : outcome) && (
              <div className="process" aria-live="polite">
                {!busy && outcome && <p>{outcome.summary}</p>}
                <ol>
                  {(busy ? steps : outcome!.steps).map((step, i) => (
                    <li key={i}>{step}</li>
                  ))}
                </ol>
                {!busy && outcome && outcome.knowledge.length > 0 && (
                  <small>Guides used: {outcome.knowledge.join(", ")}</small>
                )}
              </div>
            )}
            <h2 className="activity">Arrangement check</h2>
            <p>
              Measured from the notes: {report.key.declared ?? "no key set"}
              {report.key.detected && ` · notes suggest ${report.key.detected}`}
              {report.key.fit !== undefined &&
                ` · ${Math.round(report.key.fit * 100)}% in key`}
              {" · "}
              {report.sections
                .map((s) => `${s.name} ${Math.round(s.energy * 100)}`)
                .join(" › ")}{" "}
              energy
            </p>
            <div className="log">
              {report.issues.map((issue, i) => (
                <p key={i} className={issue.level === "warn" ? "warn" : ""}>
                  {issue.message}
                </p>
              ))}
            </div>
            {!report.issues.length && <p>No findings.</p>}
            <div className="row">
              {btn(
                "Measure mix",
                async () => {
                  status("Rendering to measure the mix…");
                  const m = measure(await render(song));
                  setLevel({
                    song,
                    text: `Rendered mix peaks at ${m.peakDb} dBFS, RMS ${m.rmsDb} dBFS${m.clipped ? `, ${m.clipped} clipped samples` : ""}.`,
                  });
                  status("Mix measured");
                },
                busy,
              )}
              {report.issues.some((i) => i.level === "warn") &&
                btn(
                  "Ask AI to fix",
                  () =>
                    ask(
                      "Fix these findings where they are unintended, keep everything else: " +
                        report.issues
                          .filter((i) => i.level === "warn")
                          .map((i) => i.message)
                          .join(" ")
                          .slice(0, 1500),
                    ),
                  busy,
                )}
            </div>
            {level?.song === song && <p>{level.text}</p>}
            <h2 className="activity">Recent changes</h2>
            {!doc.history.length && (
              <p>Changes your AI makes to the song show up here.</p>
            )}
            <div className="log">
              {doc.history
                .slice()
                .reverse()
                .map((h, i) => (
                  <p key={i}>{h}</p>
                ))}
            </div>
          </section>
        ) : tab === "Code" ? (
          <section className="wide">
            <div className="title">
              <h1>Code</h1>
              <small>
                {stale
                  ? "Changed elsewhere"
                  : dirty
                    ? "Unapplied edits"
                    : `${song.tracks.length} tracks · ${song.bars} bars · ${meter.label}`}
              </small>
            </div>
            <p>
              Edit the arrangement data in place, then apply it. The Strudel
              score is generated from the applied data with Daisic's
              instruments, drum kits, meter, effects and automation curves.
            </p>
            <div className="code">
              <div>
                <label htmlFor="arrangement">Arrangement data</label>
                <textarea
                  id="arrangement"
                  className={problem || stale ? "mono invalid" : "mono"}
                  spellCheck={false}
                  disabled={busy}
                  aria-invalid={!!problem}
                  aria-describedby="arrangement-help"
                  value={dirty ? draft.text : json}
                  onChange={(e) =>
                    setDraft({
                      text: e.target.value,
                      base: dirty ? draft.base : json,
                    })
                  }
                  onKeyDown={(e) => {
                    if (
                      e.key === "Enter" &&
                      (e.ctrlKey || e.metaKey) &&
                      dirty &&
                      !stale &&
                      !problem
                    ) {
                      e.preventDefault();
                      applyDraft();
                    }
                  }}
                />
                <p
                  id="arrangement-help"
                  className={problem || stale ? "error" : ""}
                  role={problem || stale ? "alert" : undefined}
                >
                  {stale
                    ? "The arrangement changed since you started editing. Copy your edits if needed, then revert to load the current data."
                    : problem ||
                      "Ctrl+Enter applies. Changes are validated first."}
                </p>
                <div className="row">
                  <button
                    className="primary"
                    disabled={busy || !dirty || stale || !!problem}
                    onClick={applyDraft}
                  >
                    Apply changes
                  </button>
                  {btn("Revert", () => setDraft(null), !dirty)}
                </div>
              </div>
              <div>
                <label htmlFor="score">Strudel score</label>
                <pre id="score" className="mono">
                  {score(song)}
                </pre>
                <div className="row">
                  {btn("Download score", () =>
                    download(new Blob([score(song)]), song.name + ".strudel"),
                  )}
                </div>
              </div>
            </div>
          </section>
        ) : (
          <section className="wide">
            <div className="title">
              <h1>{song.name}</h1>
              <small>
                {song.tracks.length} tracks · {meter.label} ·{" "}
                {songDuration(song).toFixed(1)} s loop
              </small>
            </div>
            <div className="toolbar">
              <label>
                Tempo
                <span>
                  <input
                    key={id + song.bpm}
                    onChange={(e) => {
                      const bpm = e.target.valueAsNumber;
                      if (
                        !(e.nativeEvent instanceof InputEvent) &&
                        Math.abs(bpm - song.bpm) === 1 &&
                        bpm >= 40 &&
                        bpm <= 240
                      )
                        run(() => edit({ ...song, bpm }));
                    }}
                    disabled={busy}
                    type="number"
                    min="40"
                    max="240"
                    defaultValue={song.bpm}
                    onKeyDown={(e) =>
                      e.key === "Enter" && e.currentTarget.blur()
                    }
                    aria-label="Tempo"
                    onBlur={(e) => {
                      const bpm = Number(e.target.value);
                      if (bpm === song.bpm) return;
                      run(() => {
                        try {
                          edit({ ...song, bpm });
                        } catch (err) {
                          e.target.value = String(song.bpm);
                          throw err;
                        }
                      });
                    }}
                  />{" "}
                  BPM
                </span>
              </label>
              <label>
                Length
                <select
                  disabled={busy}
                  value={song.bars}
                  onChange={(e) => {
                    const bars = Number(e.target.value),
                      end = bars * meter.barTicks;
                    // Shortening the song trims notes and automation past the end.
                    const { sections: oldSections, ...rest } = song;
                    const nextSections = oldSections
                      ?.filter((s) => s.start < bars)
                      .map((s) => ({
                        ...s,
                        bars: Math.min(s.bars, bars - s.start),
                      }));
                    run(() =>
                      edit({
                        ...rest,
                        bars,
                        ...(nextSections?.length
                          ? { sections: nextSections }
                          : {}),
                        tracks: song.tracks.map((t) => trimTrackToEnd(t, end)),
                      }),
                    );
                  }}
                >
                  {Array.from({ length: MAX_BARS }, (_, i) => (
                    <option key={i} value={i + 1}>
                      {i + 1} {i ? "bars" : "bar"}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Meter
                <select
                  aria-label="Meter"
                  disabled={busy}
                  value={meter.label}
                  onChange={(e) => {
                    const nextMeter = parseMeter(e.target.value);
                    if (!nextMeter) return;
                    const end = song.bars * nextMeter.barTicks;
                    run(() =>
                      edit({
                        ...song,
                        meter: nextMeter.label,
                        tracks: song.tracks.map((t) => trimTrackToEnd(t, end)),
                      }),
                    );
                  }}
                >
                  {meterChoices.map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>
              </label>
              {song.key && (
                <div className="meter">
                  <b>Key</b>
                  <span>{song.key}</span>
                </div>
              )}
              <span className="spacer" />
              {btn(
                "Add track",
                () => {
                  edit({
                    ...song,
                    tracks: [
                      ...song.tracks,
                      {
                        name: "Track " + (song.tracks.length + 1),
                        instrument: "sine",
                        gain: 0.35,
                        notes: [],
                      },
                    ],
                  });
                  setTrack(song.tracks.length);
                },
                busy || song.tracks.length >= MAX_TRACKS,
              )}
            </div>
            <Arrangement
              song={song}
              busy={busy}
              playing={playing}
              clock={clock}
              edit={edit}
              run={run}
              play={play}
              selected={current}
              select={setTrack}
            />
            <PianoRoll
              key={id}
              song={song}
              index={current}
              busy={busy}
              playing={playing}
              clock={clock}
              edit={edit}
              run={run}
              play={play}
            />
          </section>
        )}
      </main>
      <footer>
        <span role="status">{message}</span>
        <span>
          {playing ? "Playing" : "Stopped"} · {song.bpm} BPM · {meter.label}
        </span>
        <a href="/source.zip">Source & licenses</a>
      </footer>
      {panel && (
        <dialog
          ref={(node) => {
            if (node && !node.open) node.showModal();
          }}
          onCancel={(e) => {
            e.preventDefault();
            open("");
          }}
          onClick={(e) => {
            if (e.target !== e.currentTarget) return;
            const r = e.currentTarget.getBoundingClientRect();
            if (
              e.clientX < r.left ||
              e.clientX > r.right ||
              e.clientY < r.top ||
              e.clientY > r.bottom
            )
              open("");
          }}
          aria-label={panel}
        >
          <div className="row">
            <h2>{panel}</h2>
            <span className="spacer" />
            {btn("Close", () => open(""))}
          </div>
          {panel === "Settings" ? (
            <>
              {location.hostname === "localhost" && (
                <small>
                  For ChatGPT plan sign-in, open this studio at 127.0.0.1 using
                  the same port.
                </small>
              )}
              <label>
                Provider
                <select
                  disabled={busy}
                  value={config.provider}
                  onChange={(e) => {
                    cfg({
                      ...config,
                      provider: e.target.value as Provider,
                      key: "",
                      model:
                        e.target.value === "ChatGPT plan"
                          ? (planModels[0]?.id ?? "")
                          : "",
                    });
                    list([]);
                  }}
                >
                  {Object.keys(providers)
                    .filter((p) => p !== "ChatGPT plan" || hasChatGPT)
                    .map((p) => (
                      <option key={p}>{p}</option>
                    ))}
                </select>
              </label>
              {config.provider === "Compatible" && (
                <label>
                  HTTPS API base URL
                  <input
                    value={config.endpoint}
                    disabled={busy}
                    onChange={(e) =>
                      cfg({ ...config, endpoint: e.target.value })
                    }
                  />
                </label>
              )}
              {config.provider === "ChatGPT plan" ? (
                <>
                  {chatGPT ? (
                    <>
                      <small>{chatGPT.account}</small>
                      <div className="row">
                        {btn(
                          "Refresh models",
                          () =>
                            task((signal) =>
                              refreshPlanModels(chatGPT, signal),
                            ),
                          busy,
                        )}
                        {btn(
                          "Disconnect ChatGPT",
                          () =>
                            task(async (signal) => {
                              setChatGPT(null);
                              setPlanModels([]);
                              cfg((current) => ({ ...current, model: "" }));
                              await chatGPT.disconnect(signal);
                              status("ChatGPT disconnected");
                            }),
                          busy,
                        )}
                      </div>
                      <label>
                        ChatGPT model
                        <select
                          disabled={busy || !planModels.length}
                          value={config.model}
                          onChange={(e) =>
                            cfg({ ...config, model: e.target.value })
                          }
                        >
                          {planModels.map(({ id, name }) => (
                            <option key={id} value={id}>
                              {name}
                            </option>
                          ))}
                        </select>
                      </label>
                    </>
                  ) : (
                    <>
                      <small>Use your eligible ChatGPT plan in this tab.</small>
                      <div className="row">
                        {btn(
                          "Continue with ChatGPT",
                          () => signInChatGPT(),
                          busy,
                        )}
                        {btn(
                          "Use another account",
                          () => signInChatGPT(true),
                          busy,
                        )}
                      </div>
                    </>
                  )}
                  <a
                    href="https://chatgpt.com/settings/usage"
                    target="_blank"
                    rel="noreferrer"
                  >
                    ChatGPT usage and access
                  </a>
                </>
              ) : (
                <>
                  <label>
                    API key · this tab only
                    <input
                      disabled={busy}
                      type="password"
                      autoComplete="off"
                      value={config.key}
                      onChange={(e) => cfg({ ...config, key: e.target.value })}
                    />
                  </label>
                  <div className="row">
                    {btn(
                      "Test connection",
                      () =>
                        task(async (signal) => {
                          const found = await models(config, signal);
                          list(found);
                          status("Connected · " + found.length + " models");
                        }),
                      busy,
                    )}
                    {btn(
                      "Delete key",
                      () => {
                        cfg({ ...config, key: "" });
                        list([]);
                      },
                      busy,
                    )}
                  </div>
                  <label>
                    Tool-capable model
                    <input
                      disabled={busy}
                      list="models"
                      value={config.model}
                      onChange={(e) =>
                        cfg({ ...config, model: e.target.value })
                      }
                    />
                    <datalist id="models">
                      {choices.map((m) => (
                        <option key={m}>{m}</option>
                      ))}
                    </datalist>
                  </label>
                  <label>
                    Maximum output tokens per task
                    <input
                      disabled={busy}
                      type="number"
                      min="128"
                      max="128000"
                      value={config.limit}
                      onChange={(e) =>
                        cfg({ ...config, limit: e.target.value })
                      }
                    />
                  </label>
                </>
              )}
              {busy && btn("Cancel", () => active.current?.abort())}
            </>
          ) : panel === "Projects" ? (
            <>
              <label>
                Open project
                <select
                  value={id}
                  onChange={(e) => {
                    stop();
                    select(e.target.value);
                    forget(e.target.value);
                    ask("");
                    open("");
                  }}
                >
                  {library.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.song.name}
                    </option>
                  ))}
                </select>
              </label>
              {unreadable.current.length > 0 && (
                <p>
                  {unreadable.current.length} unreadable project(s) preserved.{" "}
                  {btn("Download library backup", () =>
                    download(
                      new Blob([stored.current ?? "[]"]),
                      "library-backup.json",
                    ),
                  )}
                </p>
              )}
              {btn("New project", () => add(fresh()))}
              {btn("Duplicate", () =>
                add({
                  ...doc,
                  id: crypto.randomUUID(),
                  song: { ...song, name: song.name.slice(0, 74) + " copy" },
                }),
              )}
              {btn("Rename", () => {
                const name = window.prompt("Project name", song.name);
                if (name !== null) {
                  change({ ...doc, song: { ...song, name } }, "project-name");
                  open("");
                }
              })}
              {btn("Delete project", () => {
                if (!confirm("Delete " + song.name + "?")) return;
                const next = latest.current.filter((d) => d.id !== id);
                if (!next.length) next.push(fresh());
                save(next);
                stop();
                select(next[0].id);
                forget(next[0].id);
                open("");
              })}
              {btn("Import project", () => file.current?.click())}
              <input
                hidden
                type="file"
                ref={file}
                accept=".json"
                onChange={(e) =>
                  run(async () => {
                    const f = e.target.files?.[0];
                    e.target.value = "";
                    if (!f) return;
                    if (f.size > 10000000) throw Error("File too large");
                    const input = JSON.parse(await f.text());
                    const imported = (
                      Array.isArray(input) ? input : [input]
                    ).map(read);
                    if (!imported.length)
                      throw Error("The backup contains no projects.");
                    add(imported[0], imported.slice(1));
                  })
                }
              />
            </>
          ) : (
            <>
              {btn("Project JSON", () =>
                download(
                  new Blob([JSON.stringify(doc, null, 2)]),
                  song.name + ".daisic.json",
                ),
              )}
              {btn("Mix WAV", () => exportAudio(() => wavFile()), exporting)}
              {native &&
                btn(
                  "Rustel WAV · render on host",
                  () =>
                    exportAudio(async () => {
                      const response = await fetch("/api/render", {
                        method: "POST",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify(song),
                      });
                      if (!response.ok)
                        throw Error("Rustel returned HTTP " + response.status);
                      download(await response.blob(), song.name + ".wav");
                    }),
                  exporting,
                )}
              {song.tracks.map((t, i) => (
                <p key={i}>
                  {btn(
                    t.name + " WAV",
                    () => exportAudio(() => wavFile(t)),
                    exporting,
                  )}
                </p>
              ))}
            </>
          )}
          <small role="status">{message}</small>
        </dialog>
      )}
    </>
  );
}
class Recovery extends React.Component<React.PropsWithChildren> {
  state = { error: false };
  static getDerivedStateFromError() {
    return { error: true };
  }
  render() {
    return this.state.error ? (
      <main>
        <h1>Unable to open the studio</h1>
        <button onClick={() => location.reload()}>Retry</button>
        <button
          onClick={() => {
            try {
              const raw = localStorage.getItem(storage);
              const docs: unknown = JSON.parse(raw ?? "null");
              if (!Array.isArray(docs)) throw Error();
              const valid = docs.flatMap((d) => {
                try {
                  return [read(d)];
                } catch {
                  return [];
                }
              });
              if (!valid.length) throw Error();
              if (
                !confirm(
                  "Recover " +
                    valid.length +
                    " readable projects? A copy of the original library will be downloaded.",
                )
              )
                return;
              download(new Blob([raw!]), "library-backup.json");
              localStorage.setItem(storage, JSON.stringify(valid));
              location.reload();
            } catch {
              alert(
                "No readable projects could be recovered. Download your backup before resetting.",
              );
            }
          }}
        >
          Recover readable projects
        </button>
        <button
          onClick={() => {
            if (confirm("Reset the local library? Download a backup first.")) {
              localStorage.removeItem(storage);
              location.reload();
            }
          }}
        >
          Reset library
        </button>
        <button
          onClick={() =>
            download(
              new Blob([localStorage.getItem(storage) || ""]),
              "library-backup.json",
            )
          }
        >
          Download library backup
        </button>
      </main>
    ) : (
      this.props.children
    );
  }
}
if (location.pathname === callbackPath) {
  document.getElementById("root")!.textContent =
    "Return to Daisic to finish connecting ChatGPT.";
  relayChatGPTCallback();
} else
  createRoot(document.getElementById("root")!).render(
    <Recovery>
      <Studio />
    </Recovery>,
  );
