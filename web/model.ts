import type { InstrumentName } from "./instruments.ts";
import { drumSound, info, instrumentNames } from "./instruments.ts";
import { parseKey, parseProgression } from "./notation.ts";

/** Timing grid: 24 ticks per quarter note, 96 per 4/4 bar. */
export const TICKS = 24;
export const BAR = TICKS * 4;
export const MAX_BAR_TICKS = 192;
export const MAX_BARS = 128;
export const MAX_TRACKS = 16;
export const MAX_NOTES = 4096;
export const MAX_AUTOMATION_POINTS = 256;
export const instruments = instrumentNames;
export type Instrument = InstrumentName;

export const commonMeters = [
  "4/4",
  "3/4",
  "2/4",
  "6/8",
  "12/8",
  "5/4",
  "7/8",
  "9/8",
  "6/4",
  "7/4",
  "5/8",
  "2/2",
] as const;

export interface Meter {
  /** Beats per bar (numerator, 1..=16). */
  num: number;
  /** Beat note value (denominator: 2, 4, 8 or 16). */
  den: 2 | 4 | 8 | 16;
  /** Ticks per written beat (96 / den). */
  beatTicks: number;
  /** Ticks per bar (num * beatTicks). */
  barTicks: number;
  /** Normalized label, e.g. "4/4", "3/4", "6/8". */
  label: string;
}

const DEFAULT_METER: Meter = {
  num: 4,
  den: 4,
  beatTicks: TICKS,
  barTicks: BAR,
  label: "4/4",
};

/** Parses a time signature such as "4/4", "3/4", "6/8", "5/4" or "7/8". */
export function parseMeter(text: string): Meter | null {
  const m = /^\s*(\d{1,2})\s*\/\s*(\d{1,2})\s*$/.exec(text);
  if (!m) return null;
  const num = Number(m[1]);
  const den = Number(m[2]);
  if (
    !Number.isInteger(num) ||
    num < 1 ||
    num > 16 ||
    (den !== 2 && den !== 4 && den !== 8 && den !== 16)
  )
    return null;
  const beatTicks = BAR / den;
  const barTicks = num * beatTicks;
  if (barTicks > MAX_BAR_TICKS) return null;
  return { num, den, beatTicks, barTicks, label: `${num}/${den}` };
}

/** Resolved time signature of a song, defaulting to 4/4 when omitted. */
export function meterOf(song?: Pick<Song, "meter"> | null): Meter {
  return (song?.meter && parseMeter(song.meter)) || DEFAULT_METER;
}

/** Length of one bar in seconds at the song's BPM (quarter notes per minute). */
export function barDuration(song: Pick<Song, "bpm" | "meter">): number {
  return (meterOf(song).barTicks * 2.5) / song.bpm;
}

/** Total song duration in seconds. */
export function songDuration(
  song: Pick<Song, "bpm" | "bars" | "meter">,
): number {
  return song.bars * barDuration(song);
}

/** What a track does in the arrangement; guides analysis and the agent. */
export const roles = [
  "melody",
  "counter",
  "chords",
  "pad",
  "arp",
  "bass",
  "drums",
  "percussion",
  "fx",
] as const;
export type Role = (typeof roles)[number];

export const automationTargets = [
  "gain",
  "cutoff",
  "pan",
  "reverb",
  "delay",
] as const;
export type AutomationTarget = (typeof automationTargets)[number];

export const automationCurves = ["linear", "exponential", "step"] as const;
export type AutomationCurve = (typeof automationCurves)[number];

export interface AutomationPoint {
  /** Position in ticks, 0..=song.bars * barTicks. */
  tick: number;
  /** Parameter value in its native range. */
  value: number;
  /** Interpolation mode from this point to the next; defaults to "linear". */
  curve?: AutomationCurve;
}

export interface AutomationLane {
  target: AutomationTarget;
  points: AutomationPoint[];
}

export interface TrackEq {
  /** Low shelf at 120 Hz, -18 to 18 dB. */
  low?: number;
  /** Mid peaking at 1000 Hz (Q=1), -18 to 18 dB. */
  mid?: number;
  /** High shelf at 6000 Hz, -18 to 18 dB. */
  high?: number;
  /** High-pass low cut frequency, 20 to 1000 Hz. */
  lowCut?: number;
}

export interface TrackCompressor {
  /** Threshold in dBFS, -60 to 0. */
  threshold: number;
  /** Ratio, 1 to 20. */
  ratio: number;
  /** Attack time in seconds, 0.001 to 0.2 (default 0.01). */
  attack?: number;
  /** Release time in seconds, 0.02 to 1.0 (default 0.15). */
  release?: number;
  /** Knee in dB, 0 to 40 (default 6). */
  knee?: number;
  /** Makeup gain in dB, -12 to 24 (default 0). */
  makeup?: number;
}

export interface Note {
  pitch: number;
  start: number;
  length: number;
  velocity: number;
}

export interface Track {
  name: string;
  instrument: Instrument;
  gain: number;
  pan?: number;
  cutoff?: number;
  /** Send levels to the shared reverb and tempo-synced delay, 0 to 1. */
  reverb?: number;
  delay?: number;
  /** Per-track 3-band EQ and optional high-pass low cut. */
  eq?: TrackEq;
  /** Per-track dynamics compressor. */
  compressor?: TrackCompressor;
  /** Per-track parameter automation curves over the timeline. */
  automation?: AutomationLane[];
  role?: Role;
  mute?: boolean;
  solo?: boolean;
  notes: Note[];
}

/** A named span of bars with an optional chord progression and target energy. */
export interface Section {
  name: string;
  /** Zero-based first bar. */
  start: number;
  bars: number;
  chords?: string;
  energy?: number;
}

export interface Song {
  name: string;
  bpm: number;
  bars: number;
  /** Time signature such as "4/4", "3/4", "6/8", "5/4" or "7/8". Defaults to "4/4". */
  meter?: string;
  /** For example "F# minor" or "D dorian". */
  key?: string;
  sections?: Section[];
  tracks: Track[];
}

type LegacySong = Omit<Song, "tracks"> & {
  tracks: (Omit<
    Track,
    | "notes"
    | "pan"
    | "mute"
    | "solo"
    | "reverb"
    | "delay"
    | "eq"
    | "compressor"
    | "automation"
    | "role"
  > & {
    notes: number[];
  })[];
};

export function automationBounds(target: AutomationTarget): [number, number] {
  switch (target) {
    case "cutoff":
      return [40, 20000];
    case "pan":
      return [-1, 1];
    case "gain":
    case "reverb":
    case "delay":
      return [0, 1];
  }
}

/** Evaluates an automation lane at a (possibly fractional) tick position. */
export function sampleAutomation(lane: AutomationLane, tick: number): number {
  const pts = lane.points;
  if (!pts.length) return 0;
  if (tick <= pts[0].tick) return pts[0].value;
  const last = pts[pts.length - 1];
  if (tick >= last.tick) return last.value;
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i],
      b = pts[i + 1];
    if (tick <= b.tick) {
      if (a.curve === "step" || b.tick === a.tick) return a.value;
      const u = (tick - a.tick) / (b.tick - a.tick);
      if (a.curve === "exponential" && a.value > 0 && b.value > 0)
        return a.value * (b.value / a.value) ** u;
      return a.value + (b.value - a.value) * u;
    }
  }
  return last.value;
}

type Rule =
  | {
      type: "object";
      properties: Record<string, Rule>;
      required: readonly string[];
      additionalProperties: false;
    }
  | { type: "array"; items: Rule; minItems: number; maxItems: number }
  | { type: "string"; maxLength?: number; enum?: readonly string[] }
  | { type: "boolean" }
  | { type: "integer" | "number"; minimum: number; maximum: number };
export const noteSchema = {
  type: "object",
  required: ["pitch", "start", "length", "velocity"],
  additionalProperties: false,
  properties: {
    pitch: { type: "integer", minimum: 0, maximum: 108 },
    start: { type: "integer", minimum: 0, maximum: MAX_BARS * MAX_BAR_TICKS - 1 },
    length: { type: "integer", minimum: 1, maximum: MAX_BARS * MAX_BAR_TICKS },
    velocity: { type: "integer", minimum: 1, maximum: 127 },
  },
} as const satisfies Rule;
export const eqSchema = {
  type: "object",
  required: [],
  additionalProperties: false,
  properties: {
    low: { type: "number", minimum: -18, maximum: 18 },
    mid: { type: "number", minimum: -18, maximum: 18 },
    high: { type: "number", minimum: -18, maximum: 18 },
    lowCut: { type: "integer", minimum: 20, maximum: 1000 },
  },
} as const satisfies Rule;
export const compressorSchema = {
  type: "object",
  required: ["threshold", "ratio"],
  additionalProperties: false,
  properties: {
    threshold: { type: "number", minimum: -60, maximum: 0 },
    ratio: { type: "number", minimum: 1, maximum: 20 },
    attack: { type: "number", minimum: 0.001, maximum: 0.2 },
    release: { type: "number", minimum: 0.02, maximum: 1 },
    knee: { type: "number", minimum: 0, maximum: 40 },
    makeup: { type: "number", minimum: -12, maximum: 24 },
  },
} as const satisfies Rule;
export const automationPointSchema = {
  type: "object",
  required: ["tick", "value"],
  additionalProperties: false,
  properties: {
    tick: { type: "integer", minimum: 0, maximum: MAX_BARS * MAX_BAR_TICKS },
    value: { type: "number", minimum: -1, maximum: 20000 },
    curve: { type: "string", enum: automationCurves },
  },
} as const satisfies Rule;
export const automationLaneSchema = {
  type: "object",
  required: ["target", "points"],
  additionalProperties: false,
  properties: {
    target: { type: "string", enum: automationTargets },
    points: {
      type: "array",
      minItems: 1,
      maxItems: MAX_AUTOMATION_POINTS,
      items: automationPointSchema,
    },
  },
} as const satisfies Rule;
export const trackSchema = {
  type: "object",
  required: ["name", "instrument", "gain", "notes"],
  additionalProperties: false,
  properties: {
    name: { type: "string", maxLength: 48 },
    instrument: { type: "string", enum: instruments },
    gain: { type: "number", minimum: 0, maximum: 1 },
    pan: { type: "number", minimum: -1, maximum: 1 },
    cutoff: { type: "integer", minimum: 40, maximum: 20000 },
    reverb: { type: "number", minimum: 0, maximum: 1 },
    delay: { type: "number", minimum: 0, maximum: 1 },
    eq: eqSchema,
    compressor: compressorSchema,
    automation: {
      type: "array",
      minItems: 0,
      maxItems: automationTargets.length,
      items: automationLaneSchema,
    },
    role: { type: "string", enum: roles },
    mute: { type: "boolean" },
    solo: { type: "boolean" },
    notes: {
      type: "array",
      minItems: 0,
      maxItems: MAX_NOTES,
      items: noteSchema,
    },
  },
} as const satisfies Rule;
export const sectionSchema = {
  type: "object",
  required: ["name", "start", "bars"],
  additionalProperties: false,
  properties: {
    name: { type: "string", maxLength: 32 },
    start: { type: "integer", minimum: 0, maximum: MAX_BARS - 1 },
    bars: { type: "integer", minimum: 1, maximum: MAX_BARS },
    chords: { type: "string", maxLength: 600 },
    energy: { type: "number", minimum: 0, maximum: 1 },
  },
} as const satisfies Rule;
export const schema = {
  type: "object",
  required: ["name", "bpm", "bars", "tracks"],
  additionalProperties: false,
  properties: {
    name: { type: "string", maxLength: 80 },
    bpm: { type: "integer", minimum: 40, maximum: 240 },
    bars: { type: "integer", minimum: 1, maximum: MAX_BARS },
    meter: { type: "string", maxLength: 8 },
    key: { type: "string", maxLength: 24 },
    sections: {
      type: "array",
      minItems: 1,
      maxItems: 32,
      items: sectionSchema,
    },
    tracks: {
      type: "array",
      minItems: 1,
      maxItems: MAX_TRACKS,
      items: trackSchema,
    },
  },
} as const satisfies Rule;
function check(value: unknown, rule: Rule, path = "song"): void {
  const fail = (): never => {
    const expected =
      rule.type === "array"
        ? `${rule.minItems}–${rule.maxItems} items`
        : rule.type === "string"
          ? (rule.enum?.join(", ") ??
            `1–${rule.maxLength} characters including non-whitespace`)
          : rule.type === "number" || rule.type === "integer"
            ? `${rule.type} from ${rule.minimum} to ${rule.maximum}`
            : rule.type;
    throw Error(`${path} requires ${expected}.`);
  };
  if (rule.type === "object") {
    if (
      !value ||
      typeof value !== "object" ||
      Array.isArray(value) ||
      Object.keys(value).some((k) => !Object.hasOwn(rule.properties, k))
    )
      return fail();
    const fields = value as Record<string, unknown>;
    if (rule.required.some((k) => !Object.hasOwn(fields, k))) fail();
    for (const k of Object.keys(fields))
      if (fields[k] !== undefined)
        check(fields[k], rule.properties[k], path + "." + k);
  } else if (rule.type === "array") {
    if (
      !Array.isArray(value) ||
      value.length < rule.minItems ||
      value.length > rule.maxItems
    )
      return fail();
    value.forEach((v, i) => check(v, rule.items, path + "[" + i + "]"));
  } else if (rule.type === "string") {
    if (
      typeof value !== "string" ||
      !value.trim() ||
      (rule.maxLength !== undefined && value.length > rule.maxLength) ||
      (rule.enum && !rule.enum.includes(value))
    )
      fail();
  } else if (rule.type === "boolean") {
    if (typeof value !== "boolean") fail();
  } else if (
    typeof value !== "number" ||
    !Number.isFinite(value) ||
    value < rule.minimum ||
    value > rule.maximum ||
    (rule.type === "integer" && !Number.isInteger(value))
  )
    fail();
}
export function validate(input: unknown): Song {
  check(input, schema);
  const song = input as Song;
  if (song.meter !== undefined && !parseMeter(song.meter))
    throw Error(
      "song.meter requires a time signature such as 4/4, 3/4, 6/8, 5/4 or 7/8.",
    );
  const meter = meterOf(song);
  const end = song.bars * meter.barTicks;
  for (const t of song.tracks) {
    if (t.notes.some((n) => n.start + n.length > end))
      throw Error(t.name + " has a note past the end of the song");
    if (t.automation) {
      const seen = new Set<AutomationTarget>();
      for (const lane of t.automation) {
        if (seen.has(lane.target))
          throw Error(
            `${t.name} has duplicate automation for ${lane.target}.`,
          );
        seen.add(lane.target);
        const [lo, hi] = automationBounds(lane.target);
        let prevTick = -1;
        for (const p of lane.points) {
          if (p.tick > end)
            throw Error(
              `${t.name} ${lane.target} automation point at tick ${p.tick} is past the end of the song.`,
            );
          if (p.tick < prevTick)
            throw Error(
              `${t.name} ${lane.target} automation points must be ordered by tick.`,
            );
          if (p.value < lo || p.value > hi)
            throw Error(
              `${t.name} ${lane.target} automation value requires number from ${lo} to ${hi}.`,
            );
          prevTick = p.tick;
        }
      }
    }
  }
  if (song.key !== undefined && !parseKey(song.key))
    throw Error("song.key requires a key such as A minor or Eb major.");
  let next = 0;
  for (const s of song.sections ?? []) {
    if (s.start < next || s.start + s.bars > song.bars)
      throw Error(
        "Section " + s.name + " overlaps another section or the song end.",
      );
    next = s.start + s.bars;
    if (s.chords !== undefined)
      try {
        parseProgression(s.chords, 1, 0, meter.barTicks);
      } catch (e) {
        throw Error("Section " + s.name + ": " + (e as Error).message);
      }
  }
  return song;
}

/** Version 1 lanes: equally spaced MIDI pitches, -1 for a rest. */
const legacy = {
  ...schema,
  properties: {
    ...schema.properties,
    tracks: {
      ...schema.properties.tracks,
      items: {
        ...trackSchema,
        properties: {
          name: trackSchema.properties.name,
          instrument: trackSchema.properties.instrument,
          gain: trackSchema.properties.gain,
          cutoff: trackSchema.properties.cutoff,
          notes: {
            type: "array",
            minItems: 1,
            maxItems: 128,
            items: { type: "integer", minimum: -1, maximum: 108 },
          },
        },
      },
    },
  },
} as const satisfies Rule;
export function migrate(input: unknown): Song {
  check(input, legacy);
  const song = input as LegacySong;
  const end = song.bars * meterOf(song).barTicks;
  return validate({
    ...song,
    tracks: song.tracks.map((t) => {
      const at = (j: number) => Math.round((j * end) / t.notes.length);
      return {
        ...t,
        notes: t.notes.flatMap((pitch, j) =>
          pitch < 0
            ? []
            : [
                {
                  pitch,
                  start: Math.min(at(j), end - 1),
                  length: Math.max(1, at(j + 1) - at(j)),
                  velocity: 127,
                },
              ],
        ),
      };
    }),
  });
}

const steps = (pitches: number[], every: number, velocity = 100) =>
  pitches.flatMap((pitch, j) =>
    pitch < 0 ? [] : [{ pitch, start: j * every, length: every, velocity }],
  );
export function starter(): Song {
  return {
    name: "Untitled",
    bpm: 96,
    bars: 2,
    tracks: [
      {
        name: "Lead",
        instrument: "triangle",
        gain: 0.32,
        notes: steps([64, 67, 71, -1, 69, 67, 64, 62], TICKS, 100),
      },
      {
        name: "Bass",
        instrument: "sine",
        gain: 0.45,
        notes: steps([40, -1, 47, 43], TICKS * 2, 110),
      },
    ],
  };
}

/** Tracks that sound: unmuted, and soloed when any track is soloed. */
export function audible(song: Song) {
  const solo = song.tracks.some((t) => t.solo);
  return song.tracks.filter((t) => !t.mute && (!solo || t.solo));
}

const fmt = (v: number, digits = 6) => Number(v.toFixed(digits)).toString();

/** Strudel synthesis chain for every melodic instrument (matched by server/src/render.rs). */
export const strudelVoice: Record<Instrument, string | null> = {
  sine: '.s("sine")',
  triangle: '.s("triangle")',
  sawtooth: '.s("sawtooth")',
  square: '.s("square")',
  piano: '.s("piano").release(0.25)',
  epiano:
    '.s("sine").fm(3).fmh(1).fmdecay(0.5).attack(0.002).decay(2.2).sustain(0.12).release(0.3)',
  organ:
    '.s("sine").fm(1.2).fmh(2).attack(0.006).decay(0.1).sustain(1).release(0.08).vib(6.2).vibmod(0.06)',
  strings:
    '.s("supersaw").attack(0.18).decay(0.4).sustain(0.85).release(0.45).lpf(1400).lpq(0.5).lpenv(2).lpattack(0.15).lpdecay(0.6).vib(5.2).vibmod(0.09)',
  pad: '.s("supersaw").attack(0.7).decay(1.2).sustain(0.8).release(1.2).lpf(700).lpq(0.8).lpenv(2).lpattack(0.6).lpdecay(1.6)',
  brass:
    '.s("supersaw").attack(0.04).decay(0.3).sustain(0.75).release(0.15).lpf(450).lpq(1.2).lpenv(4).lpattack(0.07).lpdecay(0.35).vib(5).vibmod(0.06)',
  lead: '.s("supersaw").attack(0.006).decay(0.25).sustain(0.8).release(0.12).lpf(1800).lpq(2).lpenv(3).lpdecay(0.3).vib(5.6).vibmod(0.14)',
  pluck:
    '.s("supersaw").attack(0.002).decay(0.35).sustain(0).release(0.2).lpf(250).lpq(3).lpenv(6).lpdecay(0.16)',
  bell: '.s("sine").fm(2.5).fmh(2.756).fmdecay(0.6).attack(0.001).decay(1.8).sustain(0).release(0.4)',
  mallet:
    '.s("sine").fm(1.2).fmh(3.99).fmdecay(0.18).attack(0.0015).decay(0.9).sustain(0).release(0.15)',
  guitar:
    '.s("triangle").attack(0.002).decay(1.4).sustain(0).release(0.12).lpf(2800).lpenv(3).lpdecay(0.25)',
  bass: '.s("triangle").attack(0.003).decay(1.2).sustain(0.25).release(0.08).lpf(900).lpenv(2).lpdecay(0.2)',
  "synth-bass":
    '.s("sawtooth").attack(0.003).decay(0.3).sustain(0.7).release(0.08).lpf(160).lpq(5).lpenv(5).lpdecay(0.16)',
  "sub-bass": '.s("sine").attack(0.008).decay(0.4).sustain(0.9).release(0.12)',
  drums: null,
  "drum-machine": null,
};

const drumVoiceTable: Record<string, string> = {
  kick: "bd",
  rim: "rim",
  snare: "sd",
  clap: "cp",
  snare2: "sd",
  "tom-floor": "lt",
  hat: "hh",
  "pedal-hat": "hh",
  "tom-low": "lt",
  "open-hat": "oh",
  "tom-mid": "mt",
  "tom-high": "ht",
  crash: "cr",
  ride: "rd",
  "ride-bell": "rd",
  tambourine: "tb",
  cowbell: "cb",
  shaker: "sh",
  clave: "clave",
};
const tr808Voices = new Set([
  "bd",
  "sd",
  "hh",
  "oh",
  "cp",
  "rim",
  "cr",
  "cb",
  "lt",
  "mt",
  "ht",
  "sh",
]);
export function strudelDrum(pitch: number, machine: boolean) {
  const voice = drumVoiceTable[drumSound(pitch)] ?? "bd";
  return machine && tr808Voices.has(voice)
    ? `s("${voice}").bank("RolandTR808")`
    : `s("${voice}")`;
}

function autoExpr(
  lane: AutomationLane,
  barTicks: number,
  end: number,
  mapValue?: (v: number) => number,
) {
  const encoded = lane.points
    .map((p) => {
      const val = mapValue ? mapValue(p.value) : p.value;
      const mode =
        p.curve === "exponential" ? 1 : p.curve === "step" ? 2 : 0;
      return `[${p.tick},${fmt(val)},${mode}]`;
    })
    .join(",");
  return `auto([${encoded}],${barTicks},${end})`;
}

const AUTO_HELPER =
  "const auto=(p,b,e)=>signal(t=>{const x=Math.max(0,Math.min(e,t*b));if(x<=p[0][0])return p[0][1];for(let i=0;i<p.length-1;i++){const[a,v,m]=p[i],[c,w]=p[i+1];if(x<=c){if(m===2||c===a)return v;const u=(x-a)/(c-a);return m===1&&v>0&&w>0?v*Math.pow(w/v,u):v+(w-v)*u;}}return p[p.length-1][1];});\n";

/** Strudel source. server/src/render.rs generates the same text. */
export function score(song: Song) {
  const meter = meterOf(song);
  const end = song.bars * meter.barTicks;
  const cpsDenom = (meter.barTicks * 5) / 2;
  const delayTime = fmt(Math.min(1.9, (0.75 * 60) / song.bpm), 4);
  const tracks = audible(song).filter((t) => t.notes.length);
  const hasAuto = tracks.some((t) =>
    t.automation?.some((l) => l.points.length > 0),
  );
  const lanes = tracks.map((t) => {
    const drums = !!info(t.instrument).drums;
    const machine = t.instrument === "drum-machine";
    const laneOf = (target: AutomationTarget) =>
      t.automation?.find((l) => l.target === target && l.points.length);
    const notes = t.notes
      .map((n) =>
        drums
          ? `${strudelDrum(n.pitch, machine)}.velocity(${n.velocity}/127).compress(${n.start}/${end},${n.start + n.length}/${end})`
          : `note(${n.pitch}).velocity(${n.velocity}/127).compress(${n.start}/${end},${n.start + n.length}/${end})`,
      )
      .join(", ");
    const voice = drums ? "" : (strudelVoice[t.instrument] ?? '.s("sine")');
    const gainLane = laneOf("gain");
    const panLane = laneOf("pan");
    const cutoffLane = laneOf("cutoff");
    const reverbLane = laneOf("reverb");
    const delayLane = laneOf("delay");
    const preGain = gainLane ? "" : `.gain(${t.gain})`;
    const prePan =
      !panLane && t.pan
        ? `.pan(${Number(((t.pan + 1) / 2).toFixed(12))})`
        : "";
    const postGain = gainLane
      ? `.gain(${autoExpr(gainLane, meter.barTicks, end)})`
      : "";
    const postPan = panLane
      ? `.pan(${autoExpr(panLane, meter.barTicks, end, (v) => (v + 1) / 2)})`
      : "";
    const cutoff = cutoffLane
      ? `.lpf(${autoExpr(cutoffLane, meter.barTicks, end)})`
      : t.cutoff
        ? `.lpf(${t.cutoff})`
        : "";
    const lowCut = t.eq?.lowCut ? `.hpf(${t.eq.lowCut})` : "";
    const reverb = reverbLane
      ? `.room(${autoExpr(reverbLane, meter.barTicks, end)})`
      : t.reverb
        ? `.room(${fmt(t.reverb)})`
        : "";
    const delay = delayLane
      ? `.delay(${autoExpr(delayLane, meter.barTicks, end)}).delaytime(${delayTime}).delayfeedback(0.38)`
      : t.delay
        ? `.delay(${fmt(t.delay)}).delaytime(${delayTime}).delayfeedback(0.38)`
        : "";
    const comp = t.compressor
      ? `.compressor("${fmt(t.compressor.threshold)}:${fmt(t.compressor.ratio)}:${fmt(t.compressor.knee ?? 6)}:${fmt(t.compressor.attack ?? 0.01)}:${fmt(t.compressor.release ?? 0.15)}")` +
        (t.compressor.makeup
          ? `.postgain(${fmt(10 ** (t.compressor.makeup / 20), 4)})`
          : "")
      : "";
    return (
      `  stack(${notes})${voice}${preGain}${prePan}.slow(${song.bars})` +
      `${postGain}${postPan}${cutoff}${lowCut}${reverb}${delay}${comp}`
    );
  });
  return (
    `setcps(${song.bpm}/${cpsDenom})\n` +
    (hasAuto ? AUTO_HELPER : "") +
    (lanes.length ? "stack(\n" + lanes.join(",\n") + "\n)" : "silence")
  );
}

const names = ["C", "C♯", "D", "D♯", "E", "F", "F♯", "G", "G♯", "A", "A♯", "B"];
export const pitchName = (n: number) =>
  names[n % 12] + (Math.floor(n / 12) - 1);
export function parsePitch(text: string) {
  const s = text.trim().replace("#", "♯");
  if (/^\d+$/.test(s)) return Number(s);
  const m = /^([A-Ga-g])([♯b♭]?)(-?\d)$/.exec(s);
  if (!m) return NaN;
  const i = names.indexOf(m[1].toUpperCase());
  return (Number(m[3]) + 1) * 12 + i + (m[2] === "♯" ? 1 : m[2] ? -1 : 0);
}
/** Bar.beat.tick, one-based bar and beat, as DAWs show positions. */
export const formatPosition = (t: number, meter?: string | Meter) => {
  const m = typeof meter === "object" && meter ? meter : meterOf({ meter });
  return `${Math.floor(t / m.barTicks) + 1}.${Math.floor((t % m.barTicks) / m.beatTicks) + 1}.${t % m.beatTicks}`;
};
/** Display durations in ticks. Accept legacy beat.tick input in the inspector. */
export const formatLength = (t: number) => `${t} ticks`;
export function parsePosition(text: string, meter?: string | Meter) {
  const m = typeof meter === "object" && meter ? meter : meterOf({ meter });
  const trimmed = text.trim();
  if (!/^\d+\.\d+\.\d+$/.test(trimmed)) return NaN;
  const p = trimmed.split(".").map(Number);
  if (
    p.length !== 3 ||
    p.some((x) => !Number.isInteger(x)) ||
    p[0] < 1 ||
    p[1] < 1 ||
    p[1] > m.num ||
    p[2] < 0 ||
    p[2] >= m.beatTicks
  )
    return NaN;
  return (p[0] - 1) * m.barTicks + (p[1] - 1) * m.beatTicks + p[2];
}
export function parseLength(text: string) {
  const ticks = /^(\d+)\s*ticks?$/i.exec(text.trim());
  if (ticks) return Number(ticks[1]);
  if (!/^\d+(\.\d+)?$/.test(text.trim())) return NaN;
  const p = text.trim().split(".").map(Number);
  if (p.length > 2 || p.some((x) => !Number.isInteger(x) || x < 0)) return NaN;
  return p[0] * TICKS + (p[1] ?? 0);
}
