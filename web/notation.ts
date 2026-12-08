/**
 * Compact musical notation used by the agent tools. Every function here turns
 * musical shorthand (keys, chord symbols, phrases, step patterns) into the
 * ordinary editable notes of the project model, or back again.
 */
import type { Note } from "./model.ts";

// Same grid as model.ts, repeated here so the two modules load in any order.
const TICKS = 24,
  BAR = 96;

const letters: Record<string, number> = {
  C: 0,
  D: 2,
  E: 4,
  F: 5,
  G: 7,
  A: 9,
  B: 11,
};
const sharpNames = [
  "C",
  "C#",
  "D",
  "D#",
  "E",
  "F",
  "F#",
  "G",
  "G#",
  "A",
  "A#",
  "B",
];
const flatNames = [
  "C",
  "Db",
  "D",
  "Eb",
  "E",
  "F",
  "Gb",
  "G",
  "Ab",
  "A",
  "Bb",
  "B",
];

/** Pitch-class of a letter with optional accidentals (C#, Eb, F♯, Bbb). */
function pitchClass(text: string): number | null {
  const m = /^([A-Ga-g])([#♯b♭]*)$/.exec(text);
  if (!m) return null;
  let pc = letters[m[1].toUpperCase()];
  for (const a of m[2]) pc += a === "#" || a === "♯" ? 1 : -1;
  return ((pc % 12) + 12) % 12;
}

/** MIDI number of "C#4", "Eb3", "a2" or a bare number. NaN when unreadable. */
export function noteNumber(text: string): number {
  const s = text.trim();
  if (/^\d{1,3}$/.test(s)) return Number(s);
  const m = /^([A-Ga-g][#♯b♭]?)(-?\d)$/.exec(s);
  if (!m) return NaN;
  const pc = pitchClass(m[1])!;
  const letter = letters[m[1][0].toUpperCase()];
  // Octave belongs to the letter: B#3 is C4, Cb4 is B3.
  return (Number(m[2]) + 1) * 12 + letter + ((pc - letter + 18) % 12) - 6;
}

export const noteName = (pitch: number, flats = false) =>
  (flats ? flatNames : sharpNames)[pitch % 12] + (Math.floor(pitch / 12) - 1);

// ---------------------------------------------------------------- keys

export const modes: Record<string, number[]> = {
  major: [0, 2, 4, 5, 7, 9, 11],
  minor: [0, 2, 3, 5, 7, 8, 10],
  dorian: [0, 2, 3, 5, 7, 9, 10],
  phrygian: [0, 1, 3, 5, 7, 8, 10],
  lydian: [0, 2, 4, 6, 7, 9, 11],
  mixolydian: [0, 2, 4, 5, 7, 9, 10],
  locrian: [0, 1, 3, 5, 6, 8, 10],
  "harmonic minor": [0, 2, 3, 5, 7, 8, 11],
  "melodic minor": [0, 2, 3, 5, 7, 9, 11],
  "major pentatonic": [0, 2, 4, 7, 9],
  "minor pentatonic": [0, 3, 5, 7, 10],
  blues: [0, 3, 5, 6, 7, 10],
};
const modeAliases: Record<string, string> = {
  "": "major",
  maj: "major",
  ionian: "major",
  m: "minor",
  min: "minor",
  aeolian: "minor",
  "natural minor": "minor",
};

export interface Key {
  tonic: number;
  mode: string;
  /** Pitch classes of the scale, tonic first. */
  scale: number[];
  name: string;
  flats: boolean;
}

/** Reads "F# minor", "F#m", "Eb major", "D dorian", "C". */
export function parseKey(text: string): Key | null {
  const m = /^\s*([A-Ga-g][#♯b♭]?)\s*(.*?)\s*$/.exec(text);
  if (!m) return null;
  const tonic = pitchClass(m[1]);
  const raw = m[2].toLowerCase().replace(/\s+/g, " ");
  const mode = modeAliases[raw] ?? raw;
  if (tonic === null || !modes[mode]) return null;
  const tonicName =
    m[1][0].toUpperCase() + m[1].slice(1).replace("♯", "#").replace("♭", "b");
  const flats =
    tonicName.includes("b") ||
    (tonicName === "F" && !mode.includes("minor")) ||
    (["D", "G", "C", "F"].includes(tonicName) &&
      /minor|dorian|phrygian/.test(mode));
  return {
    tonic,
    mode,
    scale: modes[mode].map((i) => (tonic + i) % 12),
    name: tonicName + " " + mode,
    flats,
  };
}

// ---------------------------------------------------------------- chords

const qualities: [string[], number[]][] = [
  [
    ["", "maj", "M", "major"],
    [0, 4, 7],
  ],
  [
    ["m", "min", "-", "minor"],
    [0, 3, 7],
  ],
  [
    ["dim", "°", "o"],
    [0, 3, 6],
  ],
  [
    ["aug", "+"],
    [0, 4, 8],
  ],
  [["sus2"], [0, 2, 7]],
  [
    ["sus4", "sus"],
    [0, 5, 7],
  ],
  [["5"], [0, 7]],
  [["6"], [0, 4, 7, 9]],
  [
    ["m6", "min6", "-6"],
    [0, 3, 7, 9],
  ],
  [
    ["7", "dom7"],
    [0, 4, 7, 10],
  ],
  [
    ["maj7", "M7", "Δ", "Δ7", "ma7"],
    [0, 4, 7, 11],
  ],
  [
    ["m7", "min7", "-7"],
    [0, 3, 7, 10],
  ],
  [
    ["mM7", "m(maj7)", "mmaj7", "minmaj7"],
    [0, 3, 7, 11],
  ],
  [
    ["m7b5", "ø", "ø7", "-7b5"],
    [0, 3, 6, 10],
  ],
  [
    ["dim7", "°7", "o7"],
    [0, 3, 6, 9],
  ],
  [
    ["7sus4", "7sus"],
    [0, 5, 7, 10],
  ],
  [["7sus2"], [0, 2, 7, 10]],
  [
    ["aug7", "7#5", "+7", "7+5"],
    [0, 4, 8, 10],
  ],
  [
    ["add9", "add2"],
    [0, 4, 7, 14],
  ],
  [
    ["madd9", "m(add9)", "madd2"],
    [0, 3, 7, 14],
  ],
  [["9"], [0, 4, 7, 10, 14]],
  [
    ["maj9", "M9", "Δ9"],
    [0, 4, 7, 11, 14],
  ],
  [
    ["m9", "min9", "-9"],
    [0, 3, 7, 10, 14],
  ],
  [
    ["6/9", "69", "6add9"],
    [0, 4, 7, 9, 14],
  ],
  [
    ["m6/9", "m69"],
    [0, 3, 7, 9, 14],
  ],
  [["11"], [0, 7, 10, 14, 17]],
  [
    ["m11", "min11", "-11"],
    [0, 3, 7, 10, 14, 17],
  ],
  [
    ["maj7#11", "M7#11", "Δ#11"],
    [0, 4, 7, 11, 18],
  ],
  [["13"], [0, 4, 7, 10, 14, 21]],
  [
    ["m13", "min13"],
    [0, 3, 7, 10, 14, 21],
  ],
  [
    ["maj13", "M13"],
    [0, 4, 7, 11, 14, 21],
  ],
  [["7b9"], [0, 4, 7, 10, 13]],
  [["7#9"], [0, 4, 7, 10, 15]],
  [["7#11"], [0, 4, 7, 10, 18]],
  [["7b13"], [0, 4, 7, 10, 20]],
  [
    ["9sus4", "9sus"],
    [0, 5, 7, 10, 14],
  ],
  [["7b5"], [0, 4, 6, 10]],
  [["m7#5"], [0, 3, 8, 10]],
  [
    ["add11", "add4"],
    [0, 4, 7, 17],
  ],
  [
    ["madd11", "madd4"],
    [0, 3, 7, 17],
  ],
  [
    ["maj9#11", "M9#11"],
    [0, 4, 7, 11, 14, 18],
  ],
  [["7alt"], [0, 4, 10, 13, 15, 20]],
];
const qualityTable = new Map<string, number[]>();
for (const [names, tones] of qualities)
  for (const n of names) qualityTable.set(n, tones);

export interface Chord {
  symbol: string;
  root: number;
  /** Pitch-class of the written bass note (slash chords), or the root. */
  bass: number;
  /** Intervals above the root, ascending, may exceed 12 for extensions. */
  tones: number[];
}

/** Reads "Am7", "F#m7b5", "Bbmaj9", "G/B", "Csus4", "E7#9". */
export function parseChord(text: string): Chord | null {
  const m = /^([A-G][#♯b♭]?)([^/]*)(?:\/([A-G][#♯b♭]?))?$/.exec(text.trim());
  if (!m) return null;
  const root = pitchClass(m[1]);
  const tones = qualityTable.get(m[2]) ?? qualityTable.get(m[2].toLowerCase());
  if (root === null || !tones) return null;
  const bass = m[3] ? pitchClass(m[3]) : root;
  if (bass === null) return null;
  return { symbol: text.trim(), root, bass, tones };
}

export interface ChordSpan {
  start: number;
  end: number;
  chord: Chord | null;
}

/**
 * Reads a progression: bars separated by "|", chords in a bar share it equally.
 * "." repeats the previous chord for one more slot; "x" or "N.C." is no chord.
 * The progression repeats until it fills the given number of bars.
 */
export function parseProgression(
  text: string,
  bars: number,
  offset = 0,
  barTicks = BAR,
): ChordSpan[] {
  const cells = text
    .split("|")
    .map((c) => c.trim())
    .filter((c, i, all) => c || (i > 0 && i < all.length - 1));
  if (!cells.length) throw Error("Empty chord progression.");
  const pattern: ChordSpan[] = [];
  cells.forEach((cell, bar) => {
    const slots = cell.split(/\s+/).filter(Boolean);
    if (!slots.length)
      throw Error("Empty bar in progression " + JSON.stringify(text) + ".");
    const each = barTicks / slots.length;
    slots.forEach((slot, i) => {
      const start = Math.round(bar * barTicks + i * each),
        end = Math.round(bar * barTicks + (i + 1) * each);
      if (slot === "." || slot === "%") {
        if (!pattern.length)
          throw Error('A progression cannot begin with ".".');
        pattern.at(-1)!.end = end;
        return;
      }
      const none = /^(x|n\.?c\.?|-)$/i.test(slot);
      const chord = none ? null : parseChord(slot);
      if (!none && !chord)
        throw Error("Unknown chord symbol " + JSON.stringify(slot) + ".");
      pattern.push({ start, end, chord });
    });
  });
  const length = cells.length * barTicks,
    total = bars * barTicks,
    spans: ChordSpan[] = [];
  for (let base = 0; base < total; base += length)
    for (const p of pattern) {
      if (base + p.start >= total) break;
      spans.push({
        start: offset + base + p.start,
        end: offset + Math.min(total, base + p.end),
        chord: p.chord,
      });
    }
  return spans;
}

/** Chord tones as pitch classes, optionally limited to the most important ones. */
export function chordClasses(chord: Chord) {
  return [...new Set(chord.tones.map((t) => (chord.root + t) % 12))];
}

/** Transposes chord symbols inside a progression string. */
export function transposeProgression(
  text: string,
  semitones: number,
  flats = false,
) {
  return text.replace(/([A-G][#♯b♭]?)/g, (name) => {
    const pc = pitchClass(name);
    if (pc === null) return name;
    return (flats ? flatNames : sharpNames)[
      (((pc + semitones) % 12) + 12) % 12
    ];
  });
}

// ---------------------------------------------------------------- voicing

export type Voicing = "close" | "open" | "spread" | "shell";

/** Voices a chord near a centre pitch, moving as little as possible from the previous voicing. */
export function voiceChord(
  chord: Chord,
  center: number,
  type: Voicing = "close",
  previous: number[] | null = null,
): number[] {
  let tones = chord.tones.map((t) => t % 12);
  tones = [...new Set(tones)];
  // Five or more tones crowd a close voicing: drop the fifth, then the root.
  if (type !== "spread") {
    if (tones.length > 4 && tones.includes(7))
      tones = tones.filter((t) => t !== 7);
    if (tones.length > 4 && type !== "shell")
      tones = tones.filter((t) => t !== 0);
  }
  if (type === "shell") {
    const third =
      tones.find((t) => t === 3 || t === 4) ??
      tones.find((t) => t === 2 || t === 5);
    const seventh = tones.find((t) => t === 10 || t === 11 || t === 9);
    tones = [
      0,
      ...(third !== undefined ? [third] : []),
      ...(seventh !== undefined ? [seventh] : [7]),
    ];
  }
  const upper = type === "spread" ? tones.filter((t) => t !== 0) : tones;
  const pcs = upper.map((t) => (chord.root + t) % 12);
  let best: number[] = [],
    bestCost = Infinity;
  for (let bottom = center - 9; bottom <= center + 3; bottom++) {
    if (!pcs.includes(((bottom % 12) + 12) % 12)) continue;
    // Stack the remaining pitch classes upward from this bottom note.
    const voiced = [bottom];
    for (const pc of pcs) {
      if (pc === ((bottom % 12) + 12) % 12) continue;
      let p = bottom + 1;
      while (((p % 12) + 12) % 12 !== pc) p++;
      voiced.push(p);
    }
    voiced.sort((a, b) => a - b);
    let notes = voiced;
    if (type === "open" && notes.length >= 4) {
      const second = notes[notes.length - 2];
      notes = [second - 12, ...notes.filter((p) => p !== second)].sort(
        (a, b) => a - b,
      );
    }
    const mean = notes.reduce((a, b) => a + b, 0) / notes.length;
    let cost = Math.abs(mean - center) * 0.6;
    // Semitone clusters sound harsh, and close intervals turn muddy low down.
    for (let i = 1; i < notes.length; i++) {
      const gap = notes[i] - notes[i - 1];
      if (gap === 1) cost += 20;
      if (notes[i - 1] < 52 && gap < 4) cost += 4;
    }
    if (previous?.length) {
      const prev = [...previous].sort((a, b) => a - b);
      const top = previous.length === notes.length;
      cost += top
        ? notes.reduce((s, p, i) => s + Math.abs(p - prev[i]), 0)
        : Math.abs(mean - prev.reduce((a, b) => a + b, 0) / prev.length) *
          notes.length;
      // Keep the top voice smooth: it is what listeners follow.
      cost += Math.abs(notes.at(-1)! - prev.at(-1)!) * 0.5;
    }
    if (cost < bestCost) {
      bestCost = cost;
      best = notes;
    }
  }
  if (type === "spread") {
    let bass = center - 12 - 7;
    while (((bass % 12) + 12) % 12 !== chord.bass) bass++;
    best = [bass, ...best.filter((p) => p > bass + 6)];
  } else if (chord.bass !== chord.root) {
    // Slash chord: put the written bass under the voicing.
    let bass = best[0] - 1;
    while (((bass % 12) + 12) % 12 !== chord.bass) bass--;
    best = [bass, ...best];
  }
  return best.filter((p) => p >= 0 && p <= 108);
}

// ---------------------------------------------------------------- durations

const durations: Record<string, number> = {
  w: BAR,
  h: TICKS * 2,
  q: TICKS,
  e: TICKS / 2,
  s: TICKS / 4,
  t: TICKS / 8,
};

/** "q", "e.", "e3", "h~e", "18" (ticks) → ticks. */
export function parseDuration(text: string): number {
  let total = 0;
  for (const part of text.split("~")) {
    if (/^\d+$/.test(part)) {
      total += Number(part);
      continue;
    }
    const m = /^([whqest])(\.{0,2})(3?)$/.exec(part);
    if (!m) return NaN;
    let d = durations[m[1]];
    if (m[2] === ".") d *= 1.5;
    if (m[2] === "..") d *= 1.75;
    if (m[3]) d = (d * 2) / 3;
    if (!Number.isInteger(d)) return NaN;
    total += d;
  }
  return total > 0 ? total : NaN;
}

const named = Object.entries(durations)
  .flatMap(
    ([k, v]) =>
      [
        [k, v],
        [k + ".", v * 1.5],
        [k + "3", (v * 2) / 3],
      ] as [string, number][],
  )
  .filter(([, v]) => Number.isInteger(v))
  .sort((a, b) => b[1] - a[1]);
/** Ticks → shortest notation, falling back to ticks. */
export function formatDuration(ticks: number): string {
  const exact = named.find(([, v]) => v === ticks);
  if (exact) return exact[0];
  for (const [a, va] of named)
    for (const [b, vb] of named)
      if (va + vb === ticks && va >= vb) return a + "~" + b;
  return String(ticks);
}

// ---------------------------------------------------------------- phrases

export interface Parsed {
  notes: Note[];
  /** Total length of the phrase in ticks, including trailing rests. */
  length: number;
  warnings: string[];
}

/**
 * Reads a phrase: whitespace separated tokens NOTE[:DURATION][MARKS].
 * NOTE is a name (C#4), a MIDI number, a chord [C4,E4,G4] or r for rest.
 * DURATION is w h q e s t with . (dotted) or 3 (triplet), ~ ties, or a tick count;
 * it carries over to later tokens. Marks: ! accent, ? ghost, ' staccato, @90 velocity.
 * "|" checks that a bar line falls there.
 */
export function parsePhrase(
  text: string,
  velocity = 90,
  barTicks = BAR,
  beatTicks = TICKS,
): Parsed {
  const notes: Note[] = [],
    warnings: string[] = [];
  let at = 0,
    duration = beatTicks;
  for (const token of text.split(/\s+/).filter(Boolean)) {
    if (token === "|") {
      if (at % barTicks)
        warnings.push(`bar line at tick ${at} is not on a bar boundary`);
      continue;
    }
    const m =
      /^(\[[^\]]+\]|[A-Ga-g][#♯b♭]?-?\d|r|R|\d{1,3})(?::([0-9whqest.~3]+))?((?:[!?']|@\d{1,3})*)$/.exec(
        token,
      );
    if (!m)
      throw Error(
        `Unreadable note token ${JSON.stringify(token)}. Use forms like C#4:e, [C4,E4,G4]:h or r:q.`,
      );
    if (m[2]) {
      const d = parseDuration(m[2]);
      if (Number.isNaN(d))
        throw Error(`Unknown duration in ${JSON.stringify(token)}.`);
      duration = d;
    }
    if (m[1] !== "r" && m[1] !== "R") {
      const names = m[1].startsWith("[")
        ? m[1]
            .slice(1, -1)
            .split(/[,\s]+/)
            .filter(Boolean)
        : [m[1]];
      // Notes lean on the beat unless an exact velocity is written.
      let v = velocity + metricAccent(at, barTicks, beatTicks),
        length = duration;
      for (const mark of m[3].match(/[!?']|@\d+/g) ?? []) {
        if (mark === "!") v += 22;
        else if (mark === "?") v -= 32;
        else if (mark === "'") length = Math.max(1, Math.round(duration / 2));
        else v = Number(mark.slice(1));
      }
      for (const name of names) {
        const pitch = noteNumber(name);
        if (!(pitch >= 0 && pitch <= 108))
          throw Error(`Pitch ${JSON.stringify(name)} is outside C-1 to C8.`);
        notes.push({ pitch, start: at, length, velocity: clampVelocity(v) });
      }
    }
    at += duration;
  }
  return { notes, length: at, warnings };
}

export const clampVelocity = (v: number) =>
  Math.max(1, Math.min(127, Math.round(v)));

/**
 * Writes notes as phrase text, one line per voice, with bar lines.
 * Notes are relative to `from`; `to` closes the last rest.
 */
export function formatPhrase(
  notes: Note[],
  from: number,
  to: number,
  flats = false,
  barTicks = BAR,
  beatTicks = TICKS,
): string[] {
  const sorted = [...notes].sort(
    (a, b) => a.start - b.start || a.pitch - b.pitch,
  );
  // Group identical onsets and lengths into chords, then split into monophonic voices.
  const events: {
    start: number;
    length: number;
    pitches: number[];
    velocity: number;
  }[] = [];
  for (const n of sorted) {
    const same = events.find(
      (e) => e.start === n.start && e.length === n.length,
    );
    if (same) same.pitches.push(n.pitch);
    else
      events.push({
        start: n.start,
        length: n.length,
        pitches: [n.pitch],
        velocity: n.velocity,
      });
  }
  const voices: (typeof events)[] = [];
  for (const e of events) {
    const voice = voices.find(
      (v) => v.at(-1)!.start + v.at(-1)!.length <= e.start,
    );
    if (voice) voice.push(e);
    else voices.push([e]);
  }
  // Velocities are written only where they differ from the usual beat accent.
  const velocities = sorted
    .map((n) => n.velocity - metricAccent(n.start, barTicks, beatTicks))
    .sort((a, b) => a - b);
  const typical = velocities[Math.floor(velocities.length / 2)] ?? 90;
  return voices.map((voice) => {
    const out: string[] = [];
    let at = from,
      last = "";
    // Rests split at bar lines so each bar reads on its own.
    const rest = (start: number, length: number) => {
      let pos = start;
      while (pos < start + length) {
        if (pos > from && pos % barTicks === 0) out.push("|");
        const chunk = Math.min(
          start + length - pos,
          barTicks - (pos % barTicks),
        );
        const d = formatDuration(chunk);
        out.push("r" + (d === last ? "" : ":" + d));
        last = d;
        pos += chunk;
      }
      return pos;
    };
    for (const e of voice) {
      if (e.start > at) at = rest(at, e.start - at);
      const body =
        e.pitches.length > 1
          ? "[" +
            e.pitches
              .sort((a, b) => a - b)
              .map((p) => noteName(p, flats))
              .join(",") +
            "]"
          : noteName(e.pitches[0], flats);
      const suffix =
        Math.abs(
          e.velocity - typical - metricAccent(e.start, barTicks, beatTicks),
        ) > 5
          ? "@" + e.velocity
          : "";
      // Notes over a bar line keep one token so the phrase stays re-readable.
      const d = formatDuration(e.length);
      if (at > from && at % barTicks === 0) out.push("|");
      out.push(body + (d === last ? "" : ":" + d) + suffix);
      last = d;
      at = e.start + e.length;
    }
    if (to > at) rest(at, to - at);
    return out.join(" ");
  });
}

// ---------------------------------------------------------------- step patterns

/** Removes separators from a step string. */
export const steps = (pattern: string) => pattern.replace(/[\s|]/g, "");

export const grids: Record<string, number> = {
  "4": TICKS,
  "8": TICKS / 2,
  "12": TICKS / 3,
  "16": TICKS / 4,
  "24": TICKS / 6,
  "32": TICKS / 8,
};

/** Metric accent added to sequenced hits so patterns lean on the beat. */
export function metricAccent(tick: number, barTicks = BAR, beatTicks = TICKS) {
  const pos = tick % barTicks;
  if (pos === 0) return 8;
  // Compound meters (6/8, 9/8, 12/8): dotted-quarter pulses every 36 ticks.
  const compound = beatTicks === 12 && barTicks % 36 === 0 && barTicks >= 72;
  if (compound) {
    if (pos % 36 === 0) return 5;
    if (pos % 12 === 0) return 1;
    return -5;
  }
  const halfBar = barTicks % 2 === 0 ? barTicks / 2 : 0;
  if (halfBar >= beatTicks * 2 && pos === halfBar) return 5;
  if (pos % beatTicks === 0) return 3;
  if (beatTicks >= 2 && pos % (beatTicks / 2) === 0) return 0;
  return -6;
}

/** Deterministic pseudo-random numbers so humanized results are repeatable. */
export function seeded(seed: string | number) {
  let h = 2166136261;
  for (const c of String(seed)) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return () => {
    h += 0x6d2b79f5;
    let t = h;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
