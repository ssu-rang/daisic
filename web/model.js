/** Timing grid: 24 ticks per beat, 96 per 4/4 bar. */
export const TICKS = 24;
export const BAR = TICKS * 4;
export const instruments = ["sine", "triangle", "sawtooth", "square"];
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
};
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
};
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
};
function check(value, rule) {
  const fail = () => {
    throw Error("Project contains an invalid " + rule.type);
  };
  if (rule.type === "object") {
    if (
      !value ||
      typeof value !== "object" ||
      Array.isArray(value) ||
      Object.keys(value).some((k) => !Object.hasOwn(rule.properties, k))
    )
      fail();
    if (rule.required.some((k) => !Object.hasOwn(value, k))) fail();
    for (const k of Object.keys(value)) check(value[k], rule.properties[k]);
  } else if (rule.type === "array") {
    if (
      !Array.isArray(value) ||
      value.length < rule.minItems ||
      value.length > rule.maxItems
    )
      fail();
    value.forEach((v) => check(v, rule.items));
  } else if (rule.type === "string") {
    if (
      typeof value !== "string" ||
      !value.trim() ||
      value.length > rule.maxLength ||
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
export function validate(song) {
  check(song, schema);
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
};
export function migrate(song) {
  check(song, legacy);
  const end = song.bars * BAR;
  return validate({
    ...song,
    tracks: song.tracks.map((t) => {
      const at = (j) => Math.round((j * end) / t.notes.length);
      return {
        ...t,
        notes: t.notes.flatMap((pitch, j) =>
          pitch < 0 || at(j + 1) <= at(j)
            ? []
            : [
                {
                  pitch,
                  start: at(j),
                  length: at(j + 1) - at(j),
                  velocity: 127,
                },
              ],
        ),
      };
    }),
  });
}

const steps = (pitches, every, velocity = 100) =>
  pitches.flatMap((pitch, j) =>
    pitch < 0 ? [] : [{ pitch, start: j * every, length: every, velocity }],
  );
export function starter() {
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
export function audible(song) {
  const solo = song.tracks.some((t) => t.solo);
  return song.tracks.filter((t) => !t.mute && (!solo || t.solo));
}

/** Strudel source. server/src/render.rs generates the same text. */
export function score(song) {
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
        (t.pan ? `.pan(${(t.pan + 1) / 2})` : "") +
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
export const pitchName = (n) => names[n % 12] + (Math.floor(n / 12) - 1);
export function parsePitch(text) {
  const s = text.trim().replace("#", "♯");
  if (/^\d+$/.test(s)) return Number(s);
  const m = /^([A-Ga-g]♯?)(-?\d)$/.exec(s);
  if (!m) return NaN;
  const i = names.indexOf(m[1][0].toUpperCase() + m[1].slice(1));
  return i < 0 ? NaN : (Number(m[2]) + 1) * 12 + i;
}
/** Bar.beat.tick, one-based bar and beat, as DAWs show positions. */
export const formatPosition = (t) =>
  `${Math.floor(t / BAR) + 1}.${Math.floor((t % BAR) / TICKS) + 1}.${t % TICKS}`;
/** Lengths as beats.ticks. */
export const formatLength = (t) => `${Math.floor(t / TICKS)}.${t % TICKS}`;
export function parsePosition(text) {
  const p = text.trim().split(".").map(Number);
  if (p.length !== 3 || p.some((x) => !Number.isInteger(x))) return NaN;
  return (p[0] - 1) * BAR + (p[1] - 1) * TICKS + p[2];
}
export function parseLength(text) {
  const p = text.trim().split(".").map(Number);
  if (p.length > 2 || p.some((x) => !Number.isInteger(x) || x < 0)) return NaN;
  return p[0] * TICKS + (p[1] ?? 0);
}
