import React, {
  memo,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  BAR,
  TICKS,
  instruments,
  pitchName,
  parsePitch,
  formatPosition,
  parsePosition,
  formatLength,
  parseLength,
} from "./model.ts";
import type { Instrument, Note, Track } from "./model.ts";
import type { EditorProps } from "./arrangement.tsx";
import { audition } from "./audio.ts";
import { useClock } from "./arrangement.tsx";

const TOP = 108, // highest pitch row
  ROW = 14,
  KEYS = 56,
  VEL = 72;
const black = new Set([1, 3, 6, 8, 10]);
export const snaps: [string, number][] = [
  ["1/4", 24],
  ["1/8", 12],
  ["1/16", 6],
  ["1/32", 3],
  ["1/8T", 8],
  ["1/16T", 4],
  ["Off", 1],
];
const clamp = (v: number, lo: number, hi: number) =>
  Math.min(hi, Math.max(lo, v));
const Off = 1;
const inRange = (v: number, lo: number, hi: number) =>
  v >= lo && v <= hi ? v : NaN;

// Static background: pitch rows, beat and snap lines. Memoized so drags stay cheap.
const Grid = memo(function Grid({
  end,
  zoom,
  snap,
}: {
  end: number;
  zoom: number;
  snap: number;
}) {
  const rows = [],
    cols = [];
  for (let p = TOP; p >= 0; p--)
    if (black.has(p % 12) || p % 12 === 0)
      rows.push(
        <i
          key={p}
          className={black.has(p % 12) ? "black" : "octave"}
          style={{ top: (TOP - p) * ROW }}
        />,
      );
  const every =
    [snap === Off ? 3 : snap, 6, 8, 12, TICKS].find(
      (step) => step >= snap && step * zoom >= 6,
    ) ?? TICKS;
  for (let t = every; t < end; t += every)
    cols.push(
      <b
        key={t}
        className={t % BAR ? (t % TICKS ? "sub" : "beat") : "bar"}
        style={{ left: t * zoom }}
      />,
    );
  return (
    <div className="roll-bg" aria-hidden="true">
      {rows}
      {cols}
    </div>
  );
});

const Keys = memo(function Keys({ track }: { track: Track }) {
  const keys = [];
  for (let p = TOP; p >= 0; p--)
    keys.push(
      <div
        key={p}
        className={"key" + (black.has(p % 12) ? " black" : "")}
        title={pitchName(p)}
        onPointerDown={(e) => {
          e.preventDefault();
          audition(track, p);
        }}
      >
        {p % 12 === 0 && <span>{pitchName(p)}</span>}
      </div>,
    );
  return (
    <div className="keys" aria-hidden="true">
      {keys}
    </div>
  );
});

type Drag =
  | {
      mode: "move" | "resize";
      x0: number;
      y0: number;
      ids: number[];
      hit: number;
      at: number;
      shift: boolean;
      dt: number;
      dp: number;
      dl: number;
      moved: boolean;
    }
  | ({ mode: "create"; x0: number; dragged?: boolean } & Note)
  | {
      mode: "marquee";
      x0: number;
      y0: number;
      x1: number;
      y1: number;
      base: Set<number>;
    }
  | { mode: "velocity"; ids: number[]; v: number };

type PointerEvent = React.PointerEvent<HTMLDivElement>;
type NoteEdit = (note: Note) => Note;
type NoteStyle = React.CSSProperties & { "--v": number };

interface FieldProps {
  label: string;
  value: string;
  parse: (text: string) => number;
  apply: (value: number, reset: () => void) => void;
  invalid: () => void;
  disabled: boolean;
  width?: number;
}

/** Apply an in-progress gesture to the notes without committing it. */
function preview(notes: Note[], drag: Drag | null, end: number) {
  if (!drag) return notes;
  const ids = new Set("ids" in drag ? drag.ids : undefined);
  if (drag.mode === "move")
    return notes.map((n, i) =>
      ids.has(i)
        ? { ...n, start: n.start + drag.dt, pitch: n.pitch + drag.dp }
        : n,
    );
  if (drag.mode === "resize")
    return notes.map((n, i) =>
      ids.has(i)
        ? { ...n, length: clamp(n.length + drag.dl, 1, end - n.start) }
        : n,
    );
  if (drag.mode === "velocity")
    return notes.map((n, i) => (ids.has(i) ? { ...n, velocity: drag.v } : n));
  if (drag.mode === "create")
    return [
      ...notes,
      {
        pitch: drag.pitch,
        start: drag.start,
        length: drag.length,
        velocity: drag.velocity,
      },
    ];
  return notes;
}

function Field({
  label,
  value,
  parse,
  apply,
  invalid,
  disabled,
  width = 76,
}: FieldProps) {
  return (
    <label className="field">
      <span>{label}</span>
      <input
        key={value}
        defaultValue={value}
        disabled={disabled}
        aria-label={"Note " + label.toLowerCase()}
        style={{ width }}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.currentTarget.blur();
          if (e.key === "Escape") {
            e.currentTarget.value = value;
            e.currentTarget.blur();
          }
        }}
        onBlur={(e) => {
          const v = parse(e.target.value);
          if (e.target.value === value) return;
          if (Number.isNaN(v)) {
            e.target.value = value;
            invalid();
          } else if (v === parse(value)) e.target.value = value;
          else apply(v, () => (e.target.value = value));
        }}
      />
    </label>
  );
}

/**
 * Note editor for one track: piano keys, snap grid, notes you can draw, drag,
 * resize and delete, a velocity lane and an inspector for exact values.
 */
export function PianoRoll({
  song,
  index,
  busy,
  playing,
  clock,
  edit,
  run,
  play,
}: EditorProps & { index: number }) {
  const track = song.tracks[index],
    end = song.bars * BAR;
  const [sel, setSel] = useState(() => new Set<number>());
  const [drag, setDrag] = useState<Drag | null>(null);
  const [snap, setSnap] = useState(6);
  const [zoom, setZoom] = useState<number | null>(null); // px per tick, null until fitted
  const [lastLength, setLastLength] = useState(TICKS);
  const lastPress = useRef<{ i: number; at: number } | null>(null);
  const roll = useRef<HTMLDivElement>(null),
    area = useRef<HTMLDivElement>(null),
    vel = useRef<HTMLDivElement>(null),
    velInner = useRef<HTMLDivElement>(null),
    playhead = useRef<HTMLDivElement>(null);

  // Fit the song to the visible width until the user zooms by hand.
  const manual = useRef(false);
  const fit = () => {
    manual.current = false;
    const w = roll.current!.clientWidth - KEYS - 2;
    setZoom(clamp(w / end, 0.25, 16));
  };
  const zoomTo = (v: number) => {
    manual.current = true;
    setZoom(clamp(v, 0.25, 16));
  };
  useLayoutEffect(() => {
    if (!manual.current) fit();
  }, [end]);
  // Ctrl+wheel zooms the grid; needs a non-passive listener to keep the page still.
  const zoomRef = useRef(1);
  useEffect(() => {
    const el = roll.current!;
    const wheel = (e: WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      zoomTo(zoomRef.current * (e.deltaY < 0 ? 1.25 : 0.8));
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, []);
  useEffect(() => {
    const observer = new ResizeObserver(() => manual.current || fit());
    observer.observe(roll.current!);
    return () => observer.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [end]);
  const ownNotes = useRef<Note[] | null>(null);
  useLayoutEffect(() => {
    if (ownNotes.current === track.notes) return;
    ownNotes.current = track.notes;
    lastPress.current = null;
    setSel(new Set());
    setDrag(null);
    const ps = track.notes.map((n) => n.pitch);
    const mid = ps.length ? (Math.min(...ps) + Math.max(...ps)) / 2 : 60;
    const el = roll.current!;
    el.scrollTop = (TOP - mid) * ROW - el.clientHeight / 2 + 24;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [index, track.notes]);
  useClock(clock, playing, (f) => {
    const el = playhead.current;
    if (!el) return;
    el.hidden = f === null;
    if (f !== null && zoom) el.style.left = f * end * zoom + "px";
  });

  const notes = preview(track.notes, drag, end);
  const z = zoom ?? 1;
  const chords = new Map<number, number[]>();
  track.notes.forEach((note, i) => {
    const group = chords.get(note.start);
    if (group) group.push(i);
    else chords.set(note.start, [i]);
  });
  const stems = track.notes.map((note) => note.start * z);
  for (const [start, group] of chords) {
    if (group.length < 2) continue;
    const gap = Math.min(9, (end * z - 7) / (group.length - 1));
    const left = Math.max(
      0,
      Math.min(start * z, end * z - 7 - (group.length - 1) * gap),
    );
    group.forEach((i, j) => (stems[i] = left + j * gap));
  }
  zoomRef.current = z;
  const free = (e: Pick<PointerEvent, "altKey">) => e.altKey || snap === Off;
  const quant = (t: number, e: PointerEvent) =>
    free(e) ? Math.round(t) : Math.round(t / snap) * snap;
  const floorQ = (t: number, e: PointerEvent) =>
    free(e) ? Math.floor(t) : Math.floor(t / snap) * snap;

  function commit(next: Note[], merge?: string) {
    ownNotes.current = next;
    run(() =>
      edit(
        {
          ...song,
          tracks: song.tracks.map((t, j) =>
            j === index ? { ...t, notes: next } : t,
          ),
        },
        merge,
      ),
    );
  }
  const selected = [...sel].filter((i) => i < track.notes.length);
  const update = (fn: NoteEdit, merge?: string) =>
    commit(
      track.notes.map((n, i) => (sel.has(i) ? fn(n) : n)),
      merge,
    );
  function remove() {
    if (!selected.length) return;
    commit(track.notes.filter((_, i) => !sel.has(i)));
    setSel(new Set());
  }
  function add(at?: number) {
    const ref = selected.length ? track.notes[selected.at(-1)!] : null;
    if (track.notes.length >= 256)
      throw Error("Each track supports up to 256 notes.");
    if (at === undefined && ref && ref.start + ref.length >= end)
      throw Error("No room after the selected note.");
    const start = clamp(at ?? (ref ? ref.start + ref.length : 0), 0, end - 1);
    const n = {
      pitch: ref?.pitch ?? 60,
      start,
      length: Math.min(lastLength, end - start),
      velocity: ref?.velocity ?? 100,
    };
    commit([...track.notes, n]);
    setSel(new Set([track.notes.length]));
    audition(track, n.pitch, n.velocity);
  }
  function quantize() {
    const ids = selected.length ? new Set(selected) : null;
    commit(
      track.notes.map((n, i) => {
        if (ids && !ids.has(i)) return n;
        const start = clamp(Math.round(n.start / snap) * snap, 0, end - snap);
        const length = clamp(
          Math.round(n.length / snap) * snap,
          snap,
          end - start,
        );
        return { ...n, start, length };
      }),
    );
  }
  function duplicate() {
    if (!selected.length) return;
    const group = selected.map((i) => track.notes[i]),
      from = Math.min(...group.map((n) => n.start)),
      to = Math.max(...group.map((n) => n.start + n.length));
    if (to + (to - from) > end) throw Error("No room after the selection");
    if (track.notes.length + group.length > 256)
      throw Error("Each track supports up to 256 notes.");
    const copies = group.map((n) => ({ ...n, start: n.start + to - from }));
    commit([...track.notes, ...copies]);
    setSel(new Set(copies.map((_, k) => track.notes.length + k)));
  }

  function point(e: PointerEvent, el = area.current!) {
    const r = el.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }
  function down(e: PointerEvent) {
    if (busy || e.button > 0 || !zoom) return;
    roll.current!.focus({ preventScroll: true });
    const { x, y } = point(e);
    const hit = (e.target as Element).closest<HTMLElement>(".note");
    if (hit) {
      const i = Number(hit.dataset.i),
        n = track.notes[i];
      // A second click on the same note within 400 ms deletes it. Pointer
      // capture retargets dblclick events, so this is tracked by hand; only a
      // press released without moving counts as the first click.
      const last = lastPress.current,
        now = performance.now();
      lastPress.current = null;
      if (
        x <= (n.start + n.length) * z - Math.min(6, (n.length * z) / 3) &&
        last?.i === i &&
        now - last.at < 400 &&
        !e.shiftKey
      ) {
        lastPress.current = null;
        commit(track.notes.filter((_, k) => k !== i));
        setSel(new Set());
        return;
      }
      let ids = sel;
      if (e.shiftKey) {
        ids = new Set(sel);
        ids.has(i) ? ids.delete(i) : ids.add(i);
      } else if (!sel.has(i)) ids = new Set([i]);
      setSel(ids);
      if (!ids.has(i)) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      const right = (n.start + n.length) * z;
      const mode =
        x > right - Math.min(6, (n.length * z) / 3) ? "resize" : "move";
      if (mode === "move") audition(track, n.pitch, n.velocity);
      setDrag({
        mode,
        x0: x,
        y0: y,
        ids: [...ids],
        hit: i,
        at: now,
        shift: e.shiftKey,
        dt: 0,
        dp: 0,
        dl: 0,
        moved: false,
      });
    } else if (e.ctrlKey || e.metaKey || e.shiftKey) {
      e.currentTarget.setPointerCapture(e.pointerId);
      setDrag({
        mode: "marquee",
        x0: x,
        y0: y,
        x1: x,
        y1: y,
        base: e.shiftKey ? sel : new Set(),
      });
    } else {
      e.currentTarget.setPointerCapture(e.pointerId);
      if (selected.length) {
        setSel(new Set());
        return;
      }
      if (track.notes.length >= 256) {
        run(() => {
          throw Error("Each track supports up to 256 notes.");
        });
        return;
      }
      const start = clamp(floorQ(x / z, e), 0, end - 1),
        pitch = clamp(TOP - Math.floor(y / ROW), 0, TOP);
      const velocity = selected.length
        ? track.notes[selected.at(-1)!].velocity
        : 100;
      audition(track, pitch, velocity);
      setDrag({
        mode: "create",
        x0: x,
        start,
        pitch,
        velocity,
        length: Math.min(lastLength, end - start),
      });
    }
  }
  function move(e: PointerEvent) {
    if (!drag) return;
    const { x, y } = point(e);
    if (drag.mode === "move") {
      const ns = drag.ids.map((i) => track.notes[i]);
      const dt = clamp(
        quant((x - drag.x0) / z, e),
        -Math.min(...ns.map((n) => n.start)),
        end - Math.max(...ns.map((n) => n.start + n.length)),
      );
      const dp = clamp(
        -Math.round((y - drag.y0) / ROW),
        -Math.min(...ns.map((n) => n.pitch)),
        TOP - Math.max(...ns.map((n) => n.pitch)),
      );
      if (dp !== drag.dp) audition(track, ns[0].pitch + dp, ns[0].velocity);
      setDrag({ ...drag, dt, dp, moved: drag.moved || dt !== 0 || dp !== 0 });
    } else if (drag.mode === "resize") {
      const dl = quant((x - drag.x0) / z, e);
      setDrag({ ...drag, dl, moved: dl !== 0 });
    } else if (drag.mode === "create") {
      const length = clamp(
        Math.max(free(e) ? 1 : snap, quant(x / z - drag.start, e)),
        1,
        end - drag.start,
      );
      if (drag.dragged || Math.abs(x - drag.x0) > 3)
        setDrag({ ...drag, length, dragged: true });
    } else if (drag.mode === "marquee") setDrag({ ...drag, x1: x, y1: y });
  }
  function up() {
    if (!drag) return;
    const d = drag;
    setDrag(null);
    lastPress.current =
      d.mode === "move" && !d.moved ? { i: d.hit, at: d.at } : null;
    if (d.mode === "create") {
      commit(preview(track.notes, d, end));
      setSel(new Set([track.notes.length]));
      if (d.dragged) setLastLength(d.length);
    } else if ((d.mode === "move" || d.mode === "resize") && d.moved) {
      commit(preview(track.notes, d, end));
      if (d.mode === "resize" && d.ids.length === 1)
        setLastLength(
          clamp(
            track.notes[d.ids[0]].length + d.dl,
            1,
            end - track.notes[d.ids[0]].start,
          ),
        );
    } else if (d.mode === "move") {
      // A plain click inside a selection narrows it to the clicked note.
      if (!d.shift) setSel(new Set([d.hit]));
      setLastLength(track.notes[d.hit].length);
    } else if (d.mode === "marquee") {
      const [x0, x1] = [d.x0, d.x1].sort((a, b) => a - b),
        [y0, y1] = [d.y0, d.y1].sort((a, b) => a - b);
      const ids = new Set(d.base);
      track.notes.forEach((n, i) => {
        const top = (TOP - n.pitch) * ROW;
        if (
          n.start * z < x1 &&
          (n.start + n.length) * z > x0 &&
          top < y1 &&
          top + ROW > y0
        )
          ids.add(i);
      });
      setSel(ids);
    }
  }
  function velocityDown(e: PointerEvent) {
    if (busy || e.button !== 0 || !zoom) return;
    const { x, y } = point(e, velInner.current!);
    const near = (i: number) => Math.abs(stems[i] - x);
    const target = 127 * (1 - y / VEL);
    const closest = (a: number, b: number) =>
      near(a) - near(b) ||
      Math.abs(track.notes[a].velocity - target) -
        Math.abs(track.notes[b].velocity - target);
    const pool = selected.filter((i) => near(i) < 8).sort(closest);
    const stem = (e.target as Element).closest<HTMLElement>("[data-stem]");
    const hit = stem
      ? Number(stem.dataset.stem)
      : (pool[0] ??
        track.notes
          .map((_, i) => i)
          .filter((i) => near(i) < 8)
          .sort(closest)[0]);
    if (hit === undefined) return;
    const ids = sel.has(hit) ? selected : [hit];
    if (!sel.has(hit)) setSel(new Set([hit]));
    e.currentTarget.setPointerCapture(e.pointerId);
    setDrag({
      mode: "velocity",
      ids,
      v: clamp(Math.round(127 * (1 - y / VEL)), 1, 127),
    });
  }
  function velocityMove(e: PointerEvent) {
    if (drag?.mode !== "velocity") return;
    const { y } = point(e, velInner.current!);
    setDrag({ ...drag, v: clamp(Math.round(127 * (1 - y / VEL)), 1, 127) });
  }
  function velocityUp() {
    if (drag?.mode !== "velocity") return;
    commit(preview(track.notes, drag, end));
    setDrag(null);
  }

  function keys(e: React.KeyboardEvent<HTMLDivElement>) {
    if (busy) return;
    const mod = e.ctrlKey || e.metaKey;
    const step = e.altKey || snap === Off ? 1 : snap;
    let act;
    if (mod && e.key.toLowerCase() === "a")
      act = () => setSel(new Set(track.notes.map((_, i) => i)));
    else if (mod && e.key.toLowerCase() === "d") act = duplicate;
    else if (e.key === "Escape") act = () => setSel(new Set());
    else if (!selected.length || mod) return;
    else if (e.key === "Delete" || e.key === "Backspace") act = remove;
    else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      const d = (e.key === "ArrowUp" ? 1 : -1) * (e.shiftKey ? 12 : 1);
      const ps = selected.map((i) => track.notes[i].pitch + d);
      if (Math.min(...ps) < 0 || Math.max(...ps) > TOP)
        return e.preventDefault();
      act = () => {
        update((n) => ({ ...n, pitch: n.pitch + d }), "nudge");
        const first = track.notes[selected[0]];
        audition(track, first.pitch + d, first.velocity);
      };
    } else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      const d = (e.key === "ArrowRight" ? 1 : -1) * step;
      const ns = selected.map((i) => track.notes[i]);
      if (e.shiftKey)
        act = () =>
          update(
            (n) => ({
              ...n,
              length: clamp(
                (d > 0
                  ? Math.floor(n.length / step)
                  : Math.ceil(n.length / step)) *
                  step +
                  d,
                1,
                end - n.start,
              ),
            }),
            "nudge",
          );
      else {
        const lo = Math.min(...ns.map((n) => n.start)),
          hi = Math.max(...ns.map((n) => n.start + n.length));
        if (lo + d < 0 || hi + d > end) return e.preventDefault();
        act = () => update((n) => ({ ...n, start: n.start + d }), "nudge");
      }
    } else return;
    e.preventDefault();
    e.stopPropagation();
    run(act);
  }

  // Inspector values: one note shows its own; several show the first and move as a group.
  const selectedChord =
    selected.length === 1
      ? chords.get(track.notes[selected[0]].start)
      : undefined;
  const first = selected.length ? track.notes[selected[0]] : null;
  const same = (k: keyof Note) =>
    selected.every((i) => track.notes[i][k] === first?.[k]);
  const group = selected.map((i) => track.notes[i]);
  const setGroup = (fn: NoteEdit, fail: () => void) =>
    run(() => {
      try {
        const next = track.notes.map((n, i) => (sel.has(i) ? fn(n) : n));
        ownNotes.current = next;
        edit({
          ...song,
          tracks: song.tracks.map((t, j) =>
            j === index ? { ...t, notes: next } : t,
          ),
        });
      } catch (err) {
        fail();
        throw err;
      }
    });

  const say = (text: string) => () =>
    run(() => {
      throw Error(text);
    });
  const marquee =
    drag?.mode === "marquee"
      ? {
          left: Math.min(drag.x0, drag.x1),
          top: Math.min(drag.y0, drag.y1),
          width: Math.abs(drag.x1 - drag.x0),
          height: Math.abs(drag.y1 - drag.y0),
        }
      : null;
  const width = end * z;
  const cutoff = track.cutoff ?? 20000;
  const selectedNow =
    drag?.mode === "create" ? new Set([track.notes.length]) : sel;

  return (
    <div className="editor">
      <div className="editor-bar">
        <h2>{track.name}</h2>
        <label className="inline">
          <span>Instrument</span>
          <select
            disabled={busy}
            value={track.instrument}
            aria-label={track.name + " instrument"}
            onChange={(e) =>
              run(() =>
                edit({
                  ...song,
                  tracks: song.tracks.map((t, j) =>
                    j === index
                      ? { ...t, instrument: e.target.value as Instrument }
                      : t,
                  ),
                }),
              )
            }
          >
            {instruments.map((n) => (
              <option key={n}>{n}</option>
            ))}
          </select>
        </label>
        <label className="knob wide">
          <span>Cutoff</span>
          <input
            type="range"
            min="0"
            max="1000"
            disabled={busy}
            aria-label={track.name + " cutoff"}
            value={Math.round((1000 * Math.log(cutoff / 40)) / Math.log(500))}
            onChange={(e) =>
              run(() =>
                edit(
                  {
                    ...song,
                    tracks: song.tracks.map((t, j) =>
                      j === index
                        ? {
                            ...t,
                            cutoff:
                              +e.target.value === 1000
                                ? undefined
                                : Math.min(
                                    20000,
                                    Math.round(
                                      40 * 500 ** (+e.target.value / 1000),
                                    ),
                                  ),
                          }
                        : t,
                    ),
                  },
                  "cutoff" + index,
                ),
              )
            }
          />
          <output>
            {cutoff >= 20000
              ? "Open"
              : cutoff >= 1000
                ? (cutoff / 1000).toFixed(1) + " kHz"
                : cutoff + " Hz"}
          </output>
        </label>
        <span className="spacer" />
        <label className="inline">
          <span>Snap</span>
          <select
            value={snap}
            onChange={(e) => setSnap(Number(e.target.value))}
          >
            {snaps.map(([name, t]) => (
              <option key={name} value={t}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <div className="zoom" role="group" aria-label="Zoom">
          <button
            className="icon sm framed"
            aria-label="Zoom out"
            title="Zoom out"
            onClick={() => zoomTo(z / 1.5)}
          >
            −
          </button>
          <button
            className="sm"
            onClick={fit}
            title="Fit the song to the width"
          >
            Fit
          </button>
          <button
            className="icon sm framed"
            aria-label="Zoom in"
            title="Zoom in"
            onClick={() => zoomTo(z * 1.5)}
          >
            +
          </button>
        </div>
      </div>
      <div className="inspector">
        {first ? (
          <>
            <b>
              {selected.length === 1 ? "1 note" : selected.length + " notes"}
            </b>
            <Field
              label="Pitch"
              value={same("pitch") ? pitchName(first.pitch) : "—"}
              parse={(t) => inRange(parsePitch(t), 0, TOP)}
              invalid={say("Enter a pitch from C-1 to C8, such as C#4 or 61.")}
              disabled={busy}
              width={64}
              apply={(p, fail) => {
                setGroup((n) => ({ ...n, pitch: p }), fail);
              }}
            />
            <Field
              label="Start"
              value={formatPosition(Math.min(...group.map((n) => n.start)))}
              parse={(t) => inRange(parsePosition(t), 0, end - 1)}
              invalid={say(
                "Enter a start as bar.beat.tick inside the song, such as 1.2.12. A beat has 24 ticks.",
              )}
              disabled={busy}
              apply={(t, fail) => {
                const d = t - Math.min(...group.map((n) => n.start));
                setGroup((n) => ({ ...n, start: n.start + d }), fail);
              }}
            />
            <Field
              label="Length"
              value={same("length") ? formatLength(first.length) : "—"}
              parse={(t) => inRange(parseLength(t), 1, end)}
              invalid={say(
                "Enter a length such as 6 ticks for a sixteenth or 24 ticks for one beat.",
              )}
              disabled={busy}
              width={64}
              apply={(l, fail) => setGroup((n) => ({ ...n, length: l }), fail)}
            />
            <Field
              label="Velocity"
              value={same("velocity") ? String(first.velocity) : "—"}
              parse={(t) =>
                inRange(/^\d+$/.test(t.trim()) ? Number(t) : NaN, 1, 127)
              }
              invalid={say("Enter a velocity from 1 to 127.")}
              disabled={busy}
              width={56}
              apply={(v, fail) =>
                setGroup((n) => ({ ...n, velocity: v }), fail)
              }
            />
            <button className="sm" disabled={busy} onClick={() => run(remove)}>
              Delete
            </button>
          </>
        ) : (
          <small>
            Click the grid to add a note, drag to move, drag the right edge to
            resize, double-click to delete. Ctrl-drag selects an area. Alt
            ignores the snap.
          </small>
        )}
        <span className="spacer" />
        <button className="sm" disabled={busy} onClick={() => run(() => add())}>
          Add note
        </button>
        <button
          className="sm"
          disabled={busy || snap === Off || !track.notes.length}
          onClick={() => run(quantize)}
          title={
            selected.length
              ? "Snap the selected notes to the grid"
              : "Snap every note to the grid"
          }
        >
          Quantize
        </button>
      </div>
      <div
        className="roll"
        ref={roll}
        tabIndex={0}
        role="application"
        aria-label={track.name + " piano roll"}
        aria-describedby="roll-help"
        onKeyDown={keys}
        onScroll={(e) => {
          if (velInner.current)
            velInner.current.style.transform = `translateX(${-e.currentTarget.scrollLeft}px)`;
        }}
      >
        <div className="roll-grid" style={{ width: KEYS + width }}>
          <div className="roll-corner" />
          <div className="roll-ruler" style={{ width }}>
            {Array.from({ length: song.bars * 4 }, (_, k) => (
              <button
                key={k}
                tabIndex={-1}
                className={k % 4 ? "" : "bar"}
                style={{ left: k * TICKS * z, width: TICKS * z }}
                title={
                  "Play from " + (Math.floor(k / 4) + 1) + "." + ((k % 4) + 1)
                }
                onClick={() => run(() => play(k / (song.bars * 4)))}
              >
                {k % 4
                  ? TICKS * z >= 28
                    ? Math.floor(k / 4) + 1 + "." + ((k % 4) + 1)
                    : ""
                  : k / 4 + 1}
              </button>
            ))}
          </div>
          <Keys track={track} />
          <div
            className="notes-area"
            ref={area}
            style={{ width, height: (TOP + 1) * ROW }}
            onPointerDown={down}
            onPointerMove={move}
            onPointerUp={up}
            onPointerCancel={() => setDrag(null)}
            onContextMenu={(e) => {
              const hit = (e.target as Element).closest<HTMLElement>(".note");
              e.preventDefault();
              if (!hit || busy) return;
              const i = Number(hit.dataset.i);
              commit(track.notes.filter((_, k) => k !== i));
              setSel(new Set());
            }}
          >
            {zoom && <Grid end={end} zoom={z} snap={snap} />}
            {notes.map((n, i) => {
              const w = n.length * z;
              const style: NoteStyle = {
                left: n.start * z,
                top: (TOP - n.pitch) * ROW + 1,
                width: Math.max(3, w - 1),
                "--v": 0.35 + (0.65 * n.velocity) / 127,
              };
              return (
                <div
                  key={i}
                  data-i={i}
                  className={"note" + (selectedNow.has(i) ? " on" : "")}
                  title={`${pitchName(n.pitch)} · ${formatPosition(n.start)} · ${formatLength(n.length)} · velocity ${n.velocity}`}
                  style={style}
                >
                  {w > 30 && pitchName(n.pitch)}
                </div>
              );
            })}
            {marquee && <div className="marquee" style={marquee} />}
            <div className="playhead" ref={playhead} hidden />
          </div>
        </div>
      </div>
      <div className="velocity">
        <div className="vel-label">
          Velocity
          {selectedChord && selectedChord.length > 1 && (
            <select
              aria-label="Chord note"
              value={selected[0]}
              onChange={(e) => setSel(new Set([Number(e.target.value)]))}
            >
              {selectedChord.map((i) => (
                <option key={i} value={i}>
                  {pitchName(track.notes[i].pitch)} · {i + 1}
                </option>
              ))}
            </select>
          )}
        </div>
        <div className="vel-view" ref={vel}>
          <div
            className="vel-inner"
            ref={velInner}
            style={{ width, height: VEL }}
            onPointerDown={velocityDown}
            onPointerMove={velocityMove}
            onPointerUp={velocityUp}
            onPointerCancel={() => setDrag(null)}
          >
            {notes.map((n, i) => (
              <i
                key={i}
                data-stem={i}
                className={selectedNow.has(i) ? "on" : ""}
                style={{
                  left: stems[i] ?? n.start * z,
                  height: (n.velocity / 127) * (VEL - 6),
                }}
                title={pitchName(n.pitch) + " · velocity " + n.velocity}
              />
            ))}
          </div>
        </div>
      </div>
      <p className="hint" id="roll-help">
        With the grid focused: ↑ ↓ change pitch (Shift for an octave), ← → move
        by the snap value, Shift+← → change length, Ctrl+A selects all, Ctrl+D
        duplicates, Delete removes. Drag in the velocity lane to set note
        strength. Click a piano key to hear it.
      </p>
    </div>
  );
}
