/** Timing grid: 24 ticks per beat, 96 per 4/4 bar. */
export const TICKS = 24;
export const BAR = TICKS * 4;
export const instruments = ["sine", "triangle", "sawtooth", "square"] as const;
export type Instrument = (typeof instruments)[number];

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
  mute?: boolean;
  solo?: boolean;
  notes: Note[];
}

export interface Song {
  name: string;
  bpm: number;
  bars: number;
  tracks: Track[];
}

type LegacySong = Omit<Song, "tracks"> & {
  tracks: (Omit<Track, "notes" | "pan" | "mute" | "solo"> & {
    notes: number[];
  })[];
};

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
    start: { type: "integer", minimum: 0, maximum: 16 * BAR - 1 },
    length: { type: "integer", minimum: 1, maximum: 16 * BAR },
    velocity: { type: "integer", minimum: 1, maximum: 127 },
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
    mute: { type: "boolean" },
    solo: { type: "boolean" },
    notes: { type: "array", minItems: 0, maxItems: 256, items: noteSchema },
  },
} as const satisfies Rule;
export const schema = {
  type: "object",
  required: ["name", "bpm", "bars", "tracks"],
  additionalProperties: false,
  properties: {
    name: { type: "string", maxLength: 80 },
    bpm: { type: "integer", minimum: 40, maximum: 240 },
    bars: { type: "integer", minimum: 1, maximum: 16 },
    tracks: { type: "array", minItems: 1, maxItems: 12, items: trackSchema },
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
  const end = song.bars * BAR;
  for (const t of song.tracks)
    if (t.notes.some((n) => n.start + n.length > end))
      throw Error(t.name + " has a note past the end of the song");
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
  const end = song.bars * BAR;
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

/** Strudel source. server/src/render.rs generates the same text. */
export function score(song: Song) {
  const end = song.bars * BAR;
  const lanes = audible(song)
    .filter((t) => t.notes.length)
    .map(
      (t) =>
        "  stack(" +
        t.notes
          .map(
            (n) =>
              `note(${n.pitch}).velocity(${n.velocity}/127).compress(${n.start}/${end},${n.start + n.length}/${end})`,
          )
          .join(", ") +
        `).s("${t.instrument}").gain(${t.gain})` +
        (t.pan ? `.pan(${Number(((t.pan + 1) / 2).toFixed(12))})` : "") +
        `.slow(${song.bars})` +
        (t.cutoff ? `.lpf(${t.cutoff})` : ""),
    );
  return (
    "setcps(" +
    song.bpm +
    "/240)\n" +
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
export const formatPosition = (t: number) =>
  `${Math.floor(t / BAR) + 1}.${Math.floor((t % BAR) / TICKS) + 1}.${t % TICKS}`;
/** Display durations in ticks. Accept legacy beat.tick input in the inspector. */
export const formatLength = (t: number) => `${t} ticks`;
export function parsePosition(text: string) {
  const p = text.trim().split(".").map(Number);
  if (!/^\d+\.[1-4]\.\d+$/.test(text.trim()) || p[0] < 1 || p[2] >= TICKS)
    return NaN;
  if (p.length !== 3 || p.some((x) => !Number.isInteger(x))) return NaN;
  return (p[0] - 1) * BAR + (p[1] - 1) * TICKS + p[2];
}
export function parseLength(text: string) {
  const ticks = /^(\d+)\s*ticks?$/i.exec(text.trim());
  if (ticks) return Number(ticks[1]);
  if (!/^\d+(\.\d+)?$/.test(text.trim())) return NaN;
  const p = text.trim().split(".").map(Number);
  if (p.length > 2 || p.some((x) => !Number.isInteger(x) || x < 0)) return NaN;
  return p[0] * TICKS + (p[1] ?? 0);
}
