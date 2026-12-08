import React, { useEffect, useRef, useState } from "react";
import { Arrangement, Position } from "./arrangement.jsx";
import { PianoRoll } from "./pianoroll.jsx";
import { createRoot } from "react-dom/client";
import { BAR, migrate, score, starter, validate } from "./model.js";
import { render, wav } from "./audio.js";
import { compose, models, providers } from "./agent.js";
import "./style.css";

function download(blob, name) {
  const url = URL.createObjectURL(blob),
    a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}
const fresh = (song = starter()) => ({
  id: crypto.randomUUID(),
  version: 2,
  song,
  history: [],
});
function read(doc) {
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
/** Reads the stored library; throws when it is missing or invalid. */
function parse(raw) {
  const docs = JSON.parse(raw);
  if (
    !Array.isArray(docs) ||
    !docs.length ||
    docs.some((d) => typeof d?.id !== "string" || !d.id)
  )
    throw Error("Invalid library.");
  return docs.map((d) => ({ ...read(d), id: d.id }));
}
const Icon = ({ d }) => (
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
  const [draft, setDraft] = useState(null);
  const [dark, setDark] = useState(
    () => localStorage.getItem("daisic.theme") === "dark",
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
  const stored = useRef(localStorage.getItem(storage));
  const [library, setLibrary] = useState(() => {
    const raw = localStorage.getItem(storage);
    return raw ? parse(raw) : [fresh()];
  });
  // The newest saved library, for async work that outlives a render.
  const latest = useRef(library);
  latest.current = library;
  const [id, select] = useState(library[0].id),
    doc = library.find((d) => d.id === id),
    song = doc.song;
  useEffect(() => setDraft(null), [id]);
  const [tab, tabTo] = useState("Create"),
    [panel, open] = useState(""),
    [message, status] = useState("Ready"),
    [prompt, ask] = useState("");
  const [config, cfg] = useState({
      provider: "OpenRouter",
      endpoint: "",
      key: "",
      model: "",
      limit: 2048,
    }),
    [choices, list] = useState([]);
  const [busy, work] = useState(false),
    [playing, playState] = useState(false),
    [past, setPast] = useState([]),
    [future, setFuture] = useState([]),
    [trackIndex, setTrack] = useState(0);
  const merged = useRef(null),
    current = Math.min(trackIndex, song.tracks.length - 1);
  const active = useRef(),
    sound = useRef(),
    clock = useRef(null),
    version = useRef(0),
    file = useRef();
  function stop() {
    version.current++;
    if (sound.current) {
      void sound.current.close();
      sound.current = null;
    }
    clock.current = null;
    playState(false);
  }
  function save(next) {
    if (localStorage.getItem(storage) !== stored.current)
      throw Error("Another tab changed the library. Reload before editing.");
    const serialized = JSON.stringify(next);
    localStorage.setItem(storage, serialized);
    stored.current = serialized;
    latest.current = next;
    setLibrary(next);
  }
  function forget() {
    setPast([]);
    setFuture([]);
    setTrack(0);
    merged.current = null;
  }
  function put(next) {
    validate(next.song);
    save(latest.current.map((d) => (d.id === id ? next : d)));
  }
  const saved = () => {
    const d = latest.current.find((d) => d.id === id);
    if (!d) throw Error("This project was deleted in another window.");
    return d;
  };
  /** Saves an edit. Edits sharing a merge key within 1.5 s form one undo step. */
  function change(next, merge) {
    const before = saved();
    put(next);
    const now = Date.now(),
      last = merged.current;
    if (!(merge && last?.key === merge && now - last.at < 1500))
      setPast((p) => [...p.slice(-99), before]);
    merged.current = merge ? { key: merge, at: now } : null;
    setFuture([]);
  }
  const edit = (next, merge) => change({ ...doc, song: next }, merge);
  function undo() {
    if (!past.length) return;
    put(past.at(-1));
    setPast((p) => p.slice(0, -1));
    setFuture((f) => [doc, ...f].slice(0, 100));
    merged.current = null;
  }
  function redo() {
    if (!future.length) return;
    put(future[0]);
    setFuture((f) => f.slice(1));
    setPast((p) => [...p, doc]);
    merged.current = null;
  }
  function add(next) {
    save([...latest.current, next]);
    stop();
    select(next.id);
    forget();
    open("");
  }
  async function run(fn) {
    try {
      await fn();
    } catch (e) {
      status(
        e.name === "AbortError" ? "Cancelled" : e.message || "Operation failed",
      );
    }
  }
  /** Loops the mix from a fraction of the song; replaces any running playback. */
  async function play(at = 0) {
    const token = ++version.current,
      ctx = new AudioContext();
    try {
      await ctx.resume();
      const buffer = await render(song);
      if (token !== version.current) {
        void ctx.close();
        return;
      }
      const src = ctx.createBufferSource(),
        from = (at % 1) * buffer.duration;
      src.buffer = buffer;
      src.loop = true;
      src.connect(ctx.destination);
      src.start(0, from);
      if (sound.current) void sound.current.close();
      sound.current = ctx;
      clock.current = {
        ctx,
        t0: ctx.currentTime - from,
        length: buffer.duration,
      };
      playState(true);
    } catch (e) {
      void ctx.close();
      if (token === version.current) stop();
      throw e;
    }
  }
  // Edits while playing are heard right away, from the same position.
  useEffect(() => {
    if (!clock.current) return;
    const timer = setTimeout(() => {
      const c = clock.current;
      if (c)
        run(() =>
          play(((((c.ctx.currentTime - c.t0) / c.length) % 1) + 1) % 1),
        );
    }, 60);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [song]);
  // Another browser window saved the library: show its version here.
  useEffect(() => {
    const onStorage = (e) => {
      if (
        e.storageArea !== localStorage ||
        (e.key !== storage && e.key !== null)
      )
        return;
      const raw = localStorage.getItem(storage);
      if (raw === stored.current) return;
      let next;
      try {
        next = parse(raw);
      } catch {
        status(
          "Another window saved an unreadable library. Reload before editing.",
        );
        return;
      }
      const before = latest.current.find((d) => d.id === id),
        mine = next.find((d) => d.id === id);
      stored.current = raw;
      latest.current = next;
      setLibrary(next);
      if (!mine) {
        stop();
        select(next[0].id);
        forget();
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
    const onKey = (e) => {
      if (panel || e.defaultPrevented) return;
      if (e.target.closest?.("input, textarea, select, button, dialog")) return;
      const mod = e.ctrlKey || e.metaKey,
        key = e.key.toLowerCase();
      if (e.key === " " && !mod) {
        e.preventDefault();
        run(playing ? stop : play);
      } else if (mod && !busy && (key === "z" || key === "y")) {
        e.preventDefault();
        run(key === "y" || e.shiftKey ? redo : undo);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });
  async function task(fn) {
    const controller = new AbortController();
    active.current = controller;
    work(true);
    const timer = setTimeout(() => controller.abort(), 90000);
    try {
      await fn(controller.signal);
    } finally {
      clearTimeout(timer);
      active.current = null;
      work(false);
    }
  }
  async function create(signal) {
    const result = await compose(config, song, prompt.trim(), signal);
    signal.throwIfAborted();
    const base = saved();
    const receipt = [
      result.usage != null ? result.usage + " tokens" : "usage unavailable",
      result.cost != null ? "USD " + result.cost : null,
    ]
      .filter(Boolean)
      .join(" · ");
    change({
      ...base,
      song: result.song,
      history: [
        ...base.history,
        (prompt + " — " + receipt).slice(0, 2000),
      ].slice(-50),
    });
    ask("");
    status("Arrangement saved · " + receipt);
    // The model may only ask for audio; the user decides whether a file is saved.
    if (
      result.renderWav &&
      confirm(
        "The model asked to export " + result.song.name + ".wav. Download it?",
      )
    ) {
      const buffer = await render(result.song);
      signal.throwIfAborted();
      download(wav(buffer), result.song.name + ".wav");
    }
  }
  const btn = (label, fn, disabled = false, className) => (
    <button className={className} disabled={disabled} onClick={() => run(fn)}>
      {label}
    </button>
  );
  const wavFile = async (track) => {
    const b = await render(song, track);
    download(wav(b), (track?.name || song.name) + ".wav");
    status("WAV exported");
  };
  const json = JSON.stringify(song, null, 2),
    dirty = draft !== null && draft.text !== draft.base && draft.text !== json,
    // The song changed in another tab, by undo or by the AI after editing began.
    stale = dirty && draft.base !== json;
  let problem = "";
  if (dirty)
    try {
      validate(JSON.parse(draft.text));
    } catch (e) {
      problem = e.message;
    }
  const applyDraft = () =>
    run(() => {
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
          <Position clock={clock} playing={playing} bars={song.bars} />
          <small>{song.bpm} BPM</small>
        </div>
        <span className="spacer" />
        {btn("Export", () => open("Export"))}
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
      <main>
        {tab === "Create" ? (
          <section className="composer">
            <h1>Make music with AI</h1>
            <p>Describe a song or a change to your arrangement.</p>
            <label>
              Describe your music
              <textarea
                maxLength={1800}
                value={prompt}
                onChange={(e) => ask(e.target.value)}
                placeholder="Something quiet for reading on a rainy afternoon…"
              />
            </label>
            <div className="row">
              <button
                className="primary"
                disabled={busy || !prompt.trim()}
                onClick={() => run(() => task(create))}
              >
                Create song
              </button>
              {busy && btn("Cancel", () => active.current?.abort())}
              {btn("Connect provider", () => open("Settings"), busy)}
            </div>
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
                    : song.tracks.length + " tracks · " + song.bars + " bars"}
              </small>
            </div>
            <p>
              Edit the arrangement data in place, then apply it. The Strudel
              score is generated from the applied data.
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
                    download(new Blob([score(song)]), "score.strudel"),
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
                {song.tracks.length} tracks ·{" "}
                {((song.bars * 240) / song.bpm).toFixed(1)} s loop
              </small>
            </div>
            <div className="toolbar">
              <label>
                Tempo
                <span>
                  <input
                    key={id + song.bpm}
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
                          e.target.value = song.bpm;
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
                      end = bars * BAR;
                    // Shortening the song trims notes that would run past the end.
                    run(() =>
                      edit({
                        ...song,
                        bars,
                        tracks: song.tracks.map((t) => ({
                          ...t,
                          notes: t.notes
                            .filter((n) => n.start < end)
                            .map((n) => ({
                              ...n,
                              length: Math.min(n.length, end - n.start),
                            })),
                        })),
                      }),
                    );
                  }}
                >
                  {Array.from({ length: 16 }, (_, i) => (
                    <option key={i} value={i + 1}>
                      {i + 1} {i ? "bars" : "bar"}
                    </option>
                  ))}
                </select>
              </label>
              <div className="meter">
                <b>Meter</b>
                <span>4/4</span>
              </div>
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
                busy || song.tracks.length >= 12,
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
        <span role="status">{busy ? "Contacting provider…" : message}</span>
        <span>
          {playing ? "Playing" : "Stopped"} · {song.bpm} BPM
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
            if (!busy) open("");
          }}
          aria-label={panel}
        >
          <div className="row">
            <h2>{panel}</h2>
            <span className="spacer" />
            {btn("Close", () => open(""), busy)}
          </div>
          {panel === "Settings" ? (
            <>
              <label>
                Provider
                <select
                  disabled={busy}
                  value={config.provider}
                  onChange={(e) => {
                    cfg({
                      ...config,
                      provider: e.target.value,
                      key: "",
                      model: "",
                    });
                    list([]);
                  }}
                >
                  {Object.keys(providers).map((p) => (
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
                      cfg({ ...config, endpoint: e.target.value, key: "" })
                    }
                  />
                </label>
              )}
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
                  onChange={(e) => cfg({ ...config, model: e.target.value })}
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
                  max="16000"
                  value={config.limit}
                  onChange={(e) => cfg({ ...config, limit: e.target.value })}
                />
              </label>
              <small>{message}</small>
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
                    forget();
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
                if (name) change({ ...doc, song: { ...song, name } });
              })}
              {btn("Delete project", () => {
                if (!confirm("Delete " + song.name + "?")) return;
                const next = latest.current.filter((d) => d.id !== id);
                if (!next.length) next.push(fresh());
                save(next);
                stop();
                select(next[0].id);
                forget();
                open("");
              })}
              {btn("Import project", () => file.current.click())}
              <input
                hidden
                type="file"
                ref={file}
                accept=".json"
                onChange={(e) =>
                  run(async () => {
                    const f = e.target.files[0];
                    if (!f) return;
                    if (f.size > 1000000) throw Error("File too large");
                    add(read(JSON.parse(await f.text())));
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
              {btn("Mix WAV", () => wavFile())}
              {native &&
                btn("Rustel WAV · render on host", async () => {
                  const response = await fetch("/api/render", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify(song),
                  });
                  if (!response.ok)
                    throw Error("Rustel returned HTTP " + response.status);
                  download(await response.blob(), song.name + ".wav");
                })}
              {song.tracks.map((t, i) => (
                <p key={i}>{btn(t.name + " WAV", () => wavFile(t))}</p>
              ))}
            </>
          )}
        </dialog>
      )}
    </>
  );
}
class Recovery extends React.Component {
  state = { error: false };
  static getDerivedStateFromError() {
    return { error: true };
  }
  render() {
    return this.state.error ? (
      <main>
        <h1>Cannot open the local library</h1>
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
createRoot(document.getElementById("root")).render(
  <Recovery>
    <Studio />
  </Recovery>,
);
