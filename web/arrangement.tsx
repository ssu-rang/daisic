import React, { useEffect, useRef } from "react";
import type { Song, Track } from "./model.ts";
import { BAR } from "./model.ts";

export interface PlaybackClock {
  ctx: AudioContext;
  t0: number;
  length: number;
}

export type Run = (action: () => void | Promise<void>) => Promise<void>;

export interface PlaybackProps {
  clock: React.RefObject<PlaybackClock | null>;
  playing: boolean;
}

export interface EditorProps extends PlaybackProps {
  song: Song;
  busy: boolean;
  edit: (song: Song, merge?: string) => void;
  run: Run;
  play: (at?: number) => Promise<void>;
}

interface ArrangementProps extends EditorProps {
  selected: number;
  select: (index: number) => void;
}

interface ToggleProps {
  label: string;
  title: string;
  on: boolean;
  disabled: boolean;
  onChange: (on: boolean) => void;
}

/** Calls draw with the loop fraction (0..1) every frame while playing, null when stopped. */
export function useClock(
  clock: PlaybackProps["clock"],
  playing: boolean,
  draw: (fraction: number | null) => void,
) {
  const fn = useRef(draw);
  fn.current = draw;
  useEffect(() => {
    if (!playing) {
      fn.current(null);
      return;
    }
    let frame: number;
    const tick = () => {
      const c = clock.current;
      if (c)
        fn.current(((((c.ctx.currentTime - c.t0) / c.length) % 1) + 1) % 1);
      frame = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(frame);
  }, [playing, clock]);
}

export function Position({ clock, playing }: PlaybackProps) {
  const el = useRef<HTMLSpanElement>(null);
  useClock(clock, playing, (fraction) => {
    if (!el.current) return;
    const tenths = Math.floor(
      (fraction ?? 0) * (clock.current?.length ?? 0) * 10,
    );
    const minutes = Math.floor(tenths / 600);
    const seconds = String(Math.floor(tenths / 10) % 60).padStart(2, "0");
    el.current.textContent = `${minutes}:${seconds}.${tenths % 10}`;
  });
  return (
    <span className="readout" ref={el} title="Elapsed time">
      0:00.0
    </span>
  );
}

export const decibels = (g: number) =>
  g <= 0 ? "−∞ dB" : (20 * Math.log10(g)).toFixed(1) + " dB";
export const panLabel = (p = 0) =>
  Math.abs(p) < 0.005
    ? "C"
    : (p < 0 ? "L" : "R") + Math.round(Math.abs(p) * 100);

function Toggle({ label, title, on, disabled, onChange }: ToggleProps) {
  return (
    <button
      className="toggle"
      aria-pressed={on}
      aria-label={title}
      title={title}
      disabled={disabled}
      onClick={() => onChange(!on)}
    >
      {label}
    </button>
  );
}

/** Arrangement view: track headers with mixer controls beside clip overviews. */
export function Arrangement({
  song,
  busy,
  playing,
  clock,
  edit,
  run,
  play,
  selected,
  select,
}: ArrangementProps) {
  const playhead = useRef<HTMLDivElement>(null);
  useClock(clock, playing, (f) => {
    const el = playhead.current;
    if (!el) return;
    el.hidden = f === null;
    if (f !== null) el.style.left = f * 100 + "%";
  });
  const end = song.bars * BAR,
    solo = song.tracks.some((t) => t.solo);
  const setTrack = (i: number, patch: Partial<Track>, merge?: string) =>
    run(() =>
      edit(
        {
          ...song,
          tracks: song.tracks.map((t, j) => (j === i ? { ...t, ...patch } : t)),
        },
        merge,
      ),
    );
  return (
    <div className="daw">
      <div className="heads">
        <div className="corner">Tracks</div>
        {song.tracks.map((t, i) => (
          <div
            className={"head" + (i === selected ? " selected" : "")}
            key={i}
            onPointerDown={() => select(i)}
          >
            <div className="row">
              <input
                key={t.name}
                className="name"
                aria-label="Track name"
                maxLength={48}
                disabled={busy}
                defaultValue={t.name}
                onFocus={() => select(i)}
                onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
                onBlur={(e) => {
                  const v = e.target.value.trim();
                  if (v && v !== t.name) setTrack(i, { name: v });
                  else e.target.value = t.name;
                }}
              />
              <Toggle
                label="M"
                title={"Mute " + t.name}
                on={!!t.mute}
                disabled={busy}
                onChange={(v) => setTrack(i, { mute: v }, "mute")}
              />
              <Toggle
                label="S"
                title={"Solo " + t.name}
                on={!!t.solo}
                disabled={busy}
                onChange={(v) => setTrack(i, { solo: v }, "solo")}
              />
              <button
                className="icon sm"
                aria-label={"Remove " + t.name}
                title="Remove track"
                onPointerDown={(e) => e.stopPropagation()}
                disabled={busy || song.tracks.length < 2}
                onClick={(e) => {
                  e.stopPropagation();
                  run(() => {
                    edit({
                      ...song,
                      tracks: song.tracks.filter((_, j) => j !== i),
                    });
                    select(
                      Math.max(0, selected >= i ? selected - 1 : selected),
                    );
                  });
                }}
              >
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M6 6l12 12M18 6L6 18" />
                </svg>
              </button>
            </div>
            <label className="knob">
              <span>Volume</span>
              <input
                type="range"
                min="0"
                max="1"
                step=".01"
                disabled={busy}
                value={t.gain}
                aria-label={t.name + " volume"}
                onChange={(e) =>
                  setTrack(i, { gain: +e.target.value }, "gain" + i)
                }
              />
              <output>{decibels(t.gain)}</output>
            </label>
            <label className="knob">
              <span>Pan</span>
              <input
                type="range"
                min="-1"
                max="1"
                step=".01"
                disabled={busy}
                value={t.pan ?? 0}
                aria-label={t.name + " pan"}
                title="Double-click to center"
                onChange={(e) => {
                  const v = +e.target.value;
                  setTrack(i, { pan: Math.abs(v) < 0.03 ? 0 : v }, "pan" + i);
                }}
                onDoubleClick={() => setTrack(i, { pan: 0 })}
              />
              <output>{panLabel(t.pan)}</output>
            </label>
          </div>
        ))}
      </div>
      <div className="timeline" style={{ minWidth: song.bars * 4 * 28 }}>
        <div className="ruler">
          {Array.from({ length: song.bars }, (_, b) => (
            <button
              key={b}
              title={"Play from bar " + (b + 1)}
              aria-label={"Play from bar " + (b + 1)}
              onClick={() => run(() => play(b / song.bars))}
            >
              {b + 1}
            </button>
          ))}
        </div>
        <div className="lanes">
          {song.tracks.map((t, i) => {
            const ps = t.notes.map((n) => n.pitch),
              high = Math.max(...ps, 0) + 1,
              span = Math.max(12, high - Math.min(...ps, 127) + 2);
            const quiet = t.mute || (solo && !t.solo);
            return (
              <div
                className={"lane" + (i === selected ? " selected" : "")}
                key={i}
              >
                <button
                  className={"clip" + (quiet ? " quiet" : "")}
                  aria-label={"Edit " + t.name + " notes"}
                  aria-pressed={i === selected}
                  onClick={() => select(i)}
                >
                  <span className="clip-name">{t.name}</span>
                  {t.notes.map((n, k) => (
                    <i
                      key={k}
                      style={{
                        left: (n.start / end) * 100 + "%",
                        width: (n.length / end) * 100 + "%",
                        top: 26 + ((high - n.pitch) / span) * 64 + "%",
                      }}
                    />
                  ))}
                </button>
              </div>
            );
          })}
        </div>
        <div className="grid" aria-hidden="true">
          {Array.from({ length: song.bars * 4 }, (_, k) => (
            <i key={k} className={k % 4 ? "" : "bar"} />
          ))}
        </div>
        <div className="playhead" ref={playhead} hidden />
      </div>
    </div>
  );
}
