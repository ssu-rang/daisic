import React, {
  memo,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  TICKS,
  instruments,
  pitchName,
  parsePitch,
  formatPosition,
  parsePosition,
  formatLength,
  parseLength,
  MAX_NOTES,
  MAX_AUTOMATION_POINTS,
  meterOf,
  automationBounds,
  automationCurves,
  automationTargets,
  sampleAutomation,
} from "./model.ts";
import type {
  AutomationCurve,
  AutomationLane,
  AutomationPoint,
  AutomationTarget,
  Instrument,
  Note,
  Track,
  TrackCompressor,
  TrackEq,
} from "./model.ts";
import type { EditorProps } from "./arrangement.tsx";
import { audition } from "./audio.ts";
import { drumNames, info } from "./instruments.ts";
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

const targetLabels: Record<AutomationTarget, string> = {
  gain: "Volume",
  cutoff: "Cutoff",
  pan: "Pan",
  reverb: "Reverb",
  delay: "Delay",
};

function autoValueToY(target: AutomationTarget, value: number) {
  const [lo, hi] = automationBounds(target);
  const norm =
    target === "cutoff"
      ? Math.log(clamp(value, 40, 20000) / 40) / Math.log(500)
      : (clamp(value, lo, hi) - lo) / (hi - lo);
  return 6 + (1 - norm) * (VEL - 12);
}

function autoYToValue(target: AutomationTarget, y: number) {
  const norm = clamp(1 - (y - 6) / (VEL - 12), 0, 1);
  if (target === "cutoff")
    return Math.min(20000, Math.round(40 * 500 ** norm));
  const [lo, hi] = automationBounds(target);
  const raw = lo + norm * (hi - lo);
  return Math.round(raw * 100) / 100;
}

function formatAutoValue(target: AutomationTarget, value: number) {
  if (target === "cutoff")
    return value >= 1000
      ? (value / 1000).toFixed(1) + " kHz"
      : Math.round(value) + " Hz";
  if (target === "pan")
    return Math.abs(value) < 0.02
      ? "C"
      : (value < 0 ? "L" : "R") + Math.round(Math.abs(value) * 100);
  return Math.round(value * 100) + "%";
}

function staticTargetValue(track: Track, target: AutomationTarget) {
  switch (target) {
    case "gain":
      return track.gain;
    case "cutoff":
      return track.cutoff ?? 20000;
    case "pan":
      return track.pan ?? 0;
    case "reverb":
      return track.reverb ?? 0;
    case "delay":
      return track.delay ?? 0;
  }
}

// Static background: pitch rows, beat and snap lines. Memoized so drags stay cheap.
const Grid = memo(function Grid({
  end,
  zoom,
  snap,
  barTicks,
  beatTicks,
}: {
  end: number;
  zoom: number;
  snap: number;
  barTicks: number;
  beatTicks: number;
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
    [snap === Off ? 3 : snap, 6, 8, 12, beatTicks, TICKS].find(
      (step) => step >= snap && step * zoom >= 6,
    ) ?? beatTicks;
  for (let t = every; t < end; t += every)
    cols.push(
      <b
        key={t}
        className={t % barTicks ? (t % beatTicks ? "sub" : "beat") : "bar"}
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
  // Drum kits label the General MIDI notes they play.
  const drums = !!info(track.instrument).drums;
  for (let p = TOP; p >= 0; p--)
    keys.push(
      <div
        key={p}
        className={"key" + (black.has(p % 12) ? " black" : "")}
        title={drums && drumNames[p] ? drumNames[p] : pitchName(p)}
        onPointerDown={(e) => {
          e.preventDefault();
          audition(track, p);
        }}
      >
        {drums
          ? drumNames[p] && <span>{drumNames[p]}</span>
          : p % 12 === 0 && <span>{pitchName(p)}</span>}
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

type AutoDrag = {
  target: AutomationTarget;
  points: AutomationPoint[];
  index: number;
  moved: boolean;
};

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
 * resize and delete, per-track EQ/compressor drawers, velocity & automation
 * lane and an inspector for exact values.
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
    meter = meterOf(song),
    barTicks = meter.barTicks,
    beatTicks = meter.beatTicks,
    end = song.bars * barTicks;
  const [sel, setSel] = useState(() => new Set<number>());
  const [drag, setDrag] = useState<Drag | null>(null);
  const [autoDrag, setAutoDrag] = useState<AutoDrag | null>(null);
  const [snap, setSnap] = useState(6);
  const [zoom, setZoom] = useState<number | null>(null); // px per tick, null until fitted
  const [lastLength, setLastLength] = useState(TICKS);
  const [fxOpen, setFxOpen] = useState<"" | "eq" | "comp">("");
  const [lane, setLane] = useState<"velocity" | AutomationTarget>("velocity");
  const [curveMode, setCurveMode] = useState<AutomationCurve>("linear");
  const lastPress = useRef<{ i: number; at: number } | null>(null);
  const lastAutoPress = useRef<{ i: number; at: number } | null>(null);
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

  const patchTrack = (fn: (t: Track) => Track, merge?: string) =>
    run(() =>
      edit(
        {
          ...song,
          tracks: song.tracks.map((t, j) => (j === index ? fn(t) : t)),
        },
        merge,
      ),
    );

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
    if (track.notes.length >= MAX_NOTES)
      throw Error(`Each track supports up to ${MAX_NOTES} notes.`);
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
    if (track.notes.length + group.length > MAX_NOTES)
      throw Error(`Each track supports up to ${MAX_NOTES} notes.`);
    const copies = group.map((n) => ({ ...n, start: n.start + to - from }));
    commit([...track.notes, ...copies]);
    setSel(new Set(copies.map((_, k) => track.notes.length + k)));
  }

  function commitAuto(
    target: AutomationTarget,
    points: AutomationPoint[],
    merge?: string,
  ) {
    const dedup = new Map<number, AutomationPoint>();
    for (const p of points) dedup.set(p.tick, p);
    const sorted = [...dedup.values()]
      .sort((a, b) => a.tick - b.tick)
      .slice(0, MAX_AUTOMATION_POINTS);
    patchTrack((t) => {
      const others = (t.automation ?? []).filter((l) => l.target !== target);
      const next = sorted.length
        ? [...others, { target, points: sorted }]
        : others;
      const copy: Track = { ...t };
      if (next.length) copy.automation = next;
      else delete copy.automation;
      return copy;
    }, merge);
  }

  function updateEq(patch: Partial<TrackEq>, merge?: string) {
    patchTrack((t) => {
      const next: TrackEq = { ...(t.eq ?? {}), ...patch };
      for (const band of ["low", "mid", "high"] as const) {
        if (!next[band]) delete next[band];
      }
      if (!next.lowCut) delete next.lowCut;
      const copy: Track = { ...t };
      if (Object.keys(next).length) copy.eq = next;
      else delete copy.eq;
      return copy;
    }, merge);
  }

  function updateComp(patch: Partial<TrackCompressor> | null, merge?: string) {
    patchTrack((t) => {
      const copy: Track = { ...t };
      if (patch === null) {
        delete copy.compressor;
      } else {
        copy.compressor = {
          threshold: -18,
          ratio: 3,
          attack: 0.01,
          release: 0.15,
          knee: 6,
          makeup: 0,
          ...(t.compressor ?? {}),
          ...patch,
        };
      }
      return copy;
    }, merge);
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
      if (track.notes.length >= MAX_NOTES) {
        run(() => {
          throw Error(`Each track supports up to ${MAX_NOTES} notes.`);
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
    if (lane !== "velocity") {
      const target = lane;
      const existing =
        track.automation?.find((l) => l.target === target)?.points ?? [];
      const hitIdx = existing.findIndex(
        (p) =>
          Math.hypot(p.tick * z - x, autoValueToY(target, p.value) - y) <= 9,
      );
      const now = performance.now();
      const last = lastAutoPress.current;
      lastAutoPress.current = null;
      if (hitIdx >= 0) {
        if (last?.i === hitIdx && now - last.at < 400) {
          commitAuto(
            target,
            existing.filter((_, k) => k !== hitIdx),
          );
          return;
        }
        e.currentTarget.setPointerCapture(e.pointerId);
        setAutoDrag({
          target,
          points: existing.map((p) => ({ ...p })),
          index: hitIdx,
          moved: false,
        });
        lastAutoPress.current = { i: hitIdx, at: now };
        return;
      }
      if (existing.length >= MAX_AUTOMATION_POINTS) {
        run(() => {
          throw Error(
            `Each automation lane supports up to ${MAX_AUTOMATION_POINTS} points.`,
          );
        });
        return;
      }
      const tick = clamp(quant(x / z, e), 0, end);
      const value = autoYToValue(target, y);
      const nextPts = [
        ...existing.filter((p) => p.tick !== tick),
        {
          tick,
          value,
          ...(curveMode !== "linear" ? { curve: curveMode } : {}),
        },
      ].sort((a, b) => a.tick - b.tick);
      const inserted = nextPts.findIndex((p) => p.tick === tick);
      e.currentTarget.setPointerCapture(e.pointerId);
      setAutoDrag({
        target,
        points: nextPts,
        index: inserted,
        moved: true,
      });
      return;
    }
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
    if (autoDrag) {
      const { x, y } = point(e, velInner.current!);
      const tick = clamp(quant(x / z, e), 0, end);
      const value = autoYToValue(autoDrag.target, y);
      const pts = autoDrag.points.map((p, k) =>
        k === autoDrag.index ? { ...p, tick, value } : p,
      );
      setAutoDrag({ ...autoDrag, points: pts, moved: true });
      return;
    }
    if (drag?.mode !== "velocity") return;
    const { y } = point(e, velInner.current!);
    setDrag({ ...drag, v: clamp(Math.round(127 * (1 - y / VEL)), 1, 127) });
  }
  function velocityUp() {
    if (autoDrag) {
      const d = autoDrag;
      setAutoDrag(null);
      if (d.moved) commitAuto(d.target, d.points);
      return;
    }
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
  const eqActive = Boolean(
    track.eq &&
      (track.eq.low || track.eq.mid || track.eq.high || track.eq.lowCut),
  );
  const compActive = Boolean(track.compressor);

  const activeAutoPoints: AutomationPoint[] =
    lane === "velocity"
      ? []
      : autoDrag && autoDrag.target === lane
        ? [...autoDrag.points].sort((a, b) => a.tick - b.tick)
        : (track.automation?.find((l) => l.target === lane)?.points ?? []);

  const autoPathD =
    lane !== "velocity" && activeAutoPoints.length > 0
      ? (() => {
          const laneObj: AutomationLane = {
            target: lane,
            points: activeAutoPoints,
          };
          const samples = Math.min(256, Math.max(48, Math.ceil(width / 6)));
          const segs: string[] = [];
          for (let i = 0; i <= samples; i++) {
            const t = (end * i) / samples;
            const x = t * z;
            const y = autoValueToY(lane, sampleAutomation(laneObj, t));
            segs.push(`${i === 0 ? "M" : "L"}${x.toFixed(1)} ${y.toFixed(1)}`);
          }
          return segs.join(" ");
        })()
      : "";

  const lowCut = track.eq?.lowCut ?? 0;
  const comp = track.compressor;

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
              patchTrack((t) => ({
                ...t,
                instrument: e.target.value as Instrument,
              }))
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
              patchTrack(
                (t) => ({
                  ...t,
                  cutoff:
                    +e.target.value === 1000
                      ? undefined
                      : Math.min(
                          20000,
                          Math.round(40 * 500 ** (+e.target.value / 1000)),
                        ),
                }),
                "cutoff" + index,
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
        {(["reverb", "delay"] as const).map((send) => (
          <label className="knob" key={send}>
            <span>{send === "reverb" ? "Reverb" : "Delay"}</span>
            <input
              type="range"
              min="0"
              max="1"
              step=".01"
              disabled={busy}
              aria-label={track.name + " " + send}
              value={track[send] ?? 0}
              onChange={(e) =>
                patchTrack(
                  (t) => ({ ...t, [send]: +e.target.value }),
                  send + index,
                )
              }
            />
            <output>{Math.round((track[send] ?? 0) * 100)}%</output>
          </label>
        ))}
        <button
          className={"sm toggle-fx" + (eqActive ? " active" : "")}
          aria-pressed={fxOpen === "eq"}
          disabled={busy}
          onClick={() => setFxOpen((cur) => (cur === "eq" ? "" : "eq"))}
          title="3-band track EQ and low-cut filter"
        >
          EQ{eqActive ? " •" : ""}
        </button>
        <button
          className={"sm toggle-fx" + (compActive ? " active" : "")}
          aria-pressed={fxOpen === "comp"}
          disabled={busy}
          onClick={() => setFxOpen((cur) => (cur === "comp" ? "" : "comp"))}
          title="Per-track dynamics compressor"
        >
          Comp{compActive ? " •" : ""}
        </button>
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
      {fxOpen === "eq" && (
        <div className="track-fx" role="region" aria-label="Track EQ">
          <label className="knob">
            <span>Low Cut</span>
            <input
              type="range"
              min="0"
              max="1000"
              disabled={busy}
              aria-label={track.name + " low cut"}
              value={
                lowCut
                  ? Math.round((1000 * Math.log(lowCut / 20)) / Math.log(50))
                  : 0
              }
              onChange={(e) => {
                const v = +e.target.value;
                updateEq(
                  {
                    lowCut:
                      v <= 0
                        ? undefined
                        : Math.min(1000, Math.round(20 * 50 ** (v / 1000))),
                  },
                  "eq-hpf" + index,
                );
              }}
            />
            <output>{lowCut ? lowCut + " Hz" : "Off"}</output>
          </label>
          {(
            [
              ["low", "Low 120Hz"],
              ["mid", "Mid 1kHz"],
              ["high", "High 6kHz"],
            ] as const
          ).map(([band, label]) => {
            const val = track.eq?.[band] ?? 0;
            return (
              <label className="knob" key={band}>
                <span>{label}</span>
                <input
                  type="range"
                  min="-18"
                  max="18"
                  step="0.5"
                  disabled={busy}
                  aria-label={track.name + " EQ " + band}
                  value={val}
                  onDoubleClick={() => updateEq({ [band]: 0 })}
                  onChange={(e) =>
                    updateEq({ [band]: +e.target.value }, "eq-" + band + index)
                  }
                />
                <output>
                  {val > 0 ? "+" : ""}
                  {val.toFixed(1)} dB
                </output>
              </label>
            );
          })}
          <button
            className="sm"
            disabled={busy || !eqActive}
            onClick={() =>
              patchTrack((t) => {
                const copy = { ...t };
                delete copy.eq;
                return copy;
              })
            }
          >
            Reset EQ
          </button>
        </div>
      )}
      {fxOpen === "comp" && (
        <div className="track-fx" role="region" aria-label="Track Compressor">
          <button
            className="sm toggle-fx"
            aria-pressed={compActive}
            disabled={busy}
            onClick={() => updateComp(compActive ? null : {})}
          >
            {compActive ? "On" : "Off"}
          </button>
          <label className="knob">
            <span>Thresh</span>
            <input
              type="range"
              min="-60"
              max="0"
              step="1"
              disabled={busy}
              aria-label={track.name + " compressor threshold"}
              value={comp?.threshold ?? -18}
              onChange={(e) =>
                updateComp({ threshold: +e.target.value }, "comp-th" + index)
              }
            />
            <output>{(comp?.threshold ?? -18).toFixed(0)} dB</output>
          </label>
          <label className="knob">
            <span>Ratio</span>
            <input
              type="range"
              min="1"
              max="20"
              step="0.5"
              disabled={busy}
              aria-label={track.name + " compressor ratio"}
              value={comp?.ratio ?? 3}
              onChange={(e) =>
                updateComp({ ratio: +e.target.value }, "comp-ra" + index)
              }
            />
            <output>{(comp?.ratio ?? 3).toFixed(1)}:1</output>
          </label>
          <label className="knob">
            <span>Attack</span>
            <input
              type="range"
              min="1"
              max="200"
              step="1"
              disabled={busy}
              aria-label={track.name + " compressor attack"}
              value={Math.round((comp?.attack ?? 0.01) * 1000)}
              onChange={(e) =>
                updateComp(
                  { attack: +e.target.value / 1000 },
                  "comp-at" + index,
                )
              }
            />
            <output>{Math.round((comp?.attack ?? 0.01) * 1000)} ms</output>
          </label>
          <label className="knob">
            <span>Release</span>
            <input
              type="range"
              min="20"
              max="1000"
              step="10"
              disabled={busy}
              aria-label={track.name + " compressor release"}
              value={Math.round((comp?.release ?? 0.15) * 1000)}
              onChange={(e) =>
                updateComp(
                  { release: +e.target.value / 1000 },
                  "comp-re" + index,
                )
              }
            />
            <output>{Math.round((comp?.release ?? 0.15) * 1000)} ms</output>
          </label>
          <label className="knob">
            <span>Makeup</span>
            <input
              type="range"
              min="-12"
              max="24"
              step="0.5"
              disabled={busy}
              aria-label={track.name + " compressor makeup"}
              value={comp?.makeup ?? 0}
              onDoubleClick={() => updateComp({ makeup: 0 })}
              onChange={(e) =>
                updateComp({ makeup: +e.target.value }, "comp-mk" + index)
              }
            />
            <output>
              {(comp?.makeup ?? 0) > 0 ? "+" : ""}
              {(comp?.makeup ?? 0).toFixed(1)} dB
            </output>
          </label>
        </div>
      )}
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
              value={formatPosition(
                Math.min(...group.map((n) => n.start)),
                meter,
              )}
              parse={(t) => inRange(parsePosition(t, meter), 0, end - 1)}
              invalid={say(
                `Enter a start as bar.beat.tick inside the song, such as 1.2.0. Each beat has ${beatTicks} ticks in ${meter.label}.`,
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
            {Array.from({ length: song.bars * meter.num }, (_, k) => (
              <button
                key={k}
                tabIndex={-1}
                className={k % meter.num ? "" : "bar"}
                style={{ left: k * beatTicks * z, width: beatTicks * z }}
                title={
                  "Play from " +
                  (Math.floor(k / meter.num) + 1) +
                  "." +
                  ((k % meter.num) + 1)
                }
                onClick={() => run(() => play(k / (song.bars * meter.num)))}
              >
                {k % meter.num
                  ? beatTicks * z >= 28
                    ? Math.floor(k / meter.num) + 1 + "." + ((k % meter.num) + 1)
                    : ""
                  : k / meter.num + 1}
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
            {zoom && (
              <Grid
                end={end}
                zoom={z}
                snap={snap}
                barTicks={barTicks}
                beatTicks={beatTicks}
              />
            )}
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
                  title={`${pitchName(n.pitch)} · ${formatPosition(n.start, meter)} · ${formatLength(n.length)} · velocity ${n.velocity}`}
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
          <select
            aria-label="Lane"
            value={lane}
            onChange={(e) =>
              setLane(e.target.value as "velocity" | AutomationTarget)
            }
          >
            <option value="velocity">Vel</option>
            {automationTargets.map((t) => {
              const has = track.automation?.some(
                (l) => l.target === t && l.points.length > 0,
              );
              return (
                <option key={t} value={t}>
                  {targetLabels[t]}
                  {has ? " •" : ""}
                </option>
              );
            })}
          </select>
          {lane === "velocity" && selectedChord && selectedChord.length > 1 && (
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
          {lane !== "velocity" && (
            <div className="vel-controls">
              <button
                className="mini"
                disabled={busy}
                title={`Curve mode: ${curveMode} (click to cycle)`}
                onClick={() =>
                  setCurveMode(
                    automationCurves[
                      (automationCurves.indexOf(curveMode) + 1) %
                        automationCurves.length
                    ],
                  )
                }
              >
                {curveMode === "linear"
                  ? "Lin"
                  : curveMode === "exponential"
                    ? "Exp"
                    : "Stp"}
              </button>
              <button
                className="mini"
                disabled={busy || !activeAutoPoints.length}
                title={`Clear ${targetLabels[lane]} automation`}
                aria-label={`Clear ${targetLabels[lane]} automation`}
                onClick={() => commitAuto(lane, [])}
              >
                ×
              </button>
            </div>
          )}
        </div>
        <div className="vel-view" ref={vel}>
          <div
            className={
              "vel-inner" + (lane !== "velocity" ? " auto-lane" : "")
            }
            ref={velInner}
            style={{ width, height: VEL }}
            onPointerDown={velocityDown}
            onPointerMove={velocityMove}
            onPointerUp={velocityUp}
            onPointerCancel={() => {
              setDrag(null);
              setAutoDrag(null);
            }}
            onContextMenu={(e) => {
              if (lane === "velocity" || busy) return;
              e.preventDefault();
              const { x, y } = point(
                e as unknown as PointerEvent,
                velInner.current!,
              );
              const existing =
                track.automation?.find((l) => l.target === lane)?.points ?? [];
              const hitIdx = existing.findIndex(
                (p) =>
                  Math.hypot(p.tick * z - x, autoValueToY(lane, p.value) - y) <=
                  9,
              );
              if (hitIdx >= 0)
                commitAuto(
                  lane,
                  existing.filter((_, k) => k !== hitIdx),
                );
            }}
          >
            {lane === "velocity" ? (
              notes.map((n, i) => (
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
              ))
            ) : (
              <svg
                className="auto-svg"
                width={width}
                height={VEL}
                viewBox={`0 0 ${width} ${VEL}`}
              >
                <line
                  className="auto-ref"
                  x1={0}
                  x2={width}
                  y1={autoValueToY(lane, staticTargetValue(track, lane))}
                  y2={autoValueToY(lane, staticTargetValue(track, lane))}
                />
                {autoPathD && <path className="auto-line" d={autoPathD} />}
                {activeAutoPoints.map((p, k) => (
                  <circle
                    key={k}
                    className="auto-point"
                    cx={p.tick * z}
                    cy={autoValueToY(lane, p.value)}
                    r={4}
                  >
                    <title>
                      {formatPosition(p.tick, meter)} ·{" "}
                      {formatAutoValue(lane, p.value)} ({p.curve ?? "linear"})
                    </title>
                  </circle>
                ))}
              </svg>
            )}
          </div>
        </div>
      </div>
      <p className="hint" id="roll-help">
        With the grid focused: ↑ ↓ change pitch (Shift for an octave), ← → move
        by the snap value, Shift+← → change length, Ctrl+A selects all, Ctrl+D
        duplicates, Delete removes. Switch the bottom lane between velocity and
        automation curves (click to add points, drag to move, double-click or
        right-click to delete). Click a piano key to hear it.
      </p>
    </div>
  );
}
