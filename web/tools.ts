/**
 * Agent tools. Each tool takes the working song and JSON arguments from the
 * model and returns a new validated song plus a short text result for the
 * model. Musical shorthand is compiled here into ordinary editable notes.
 */
import type {
  AutomationCurve,
  AutomationLane,
  AutomationPoint,
  AutomationTarget,
  Note,
  Role,
  Section,
  Song,
  Track,
  TrackCompressor,
  TrackEq,
} from "./model.ts";
import {
  MAX_AUTOMATION_POINTS,
  MAX_BARS,
  MAX_NOTES,
  MAX_TRACKS,
  automationBounds,
  automationCurves,
  automationTargets,
  commonMeters,
  instruments,
  meterOf,
  parseMeter,
  roles,
  validate,
} from "./model.ts";
import type { Chord, ChordSpan, Voicing } from "./notation.ts";
import {
  clampVelocity,
  formatPhrase,
  grids,
  metricAccent,
  noteName,
  parseChord,
  parseDuration,
  parseKey,
  parsePhrase,
  parseProgression,
  seeded,
  steps,
  transposeProgression,
  voiceChord,
} from "./notation.ts";
import { drumMap, info } from "./instruments.ts";
import type { Doc } from "./knowledge.ts";
import { consult } from "./knowledge.ts";
import { analyze, formatReport } from "./analysis.ts";

export interface ToolContext {
  knowledge: Doc[];
  /** Song before the agent started, for "what changed" comparisons. */
  original: Song;
}

export interface ToolResult {
  song: Song;
  text: string;
  error?: boolean;
  finish?: { summary: string; renderWav: boolean };
}

class ToolError extends Error {}
const fail = (message: string): never => {
  throw new ToolError(message);
};

// ------------------------------------------------------------------ schemas

const range = {
  sections: {
    type: "array",
    items: { type: "string" },
    description: "Section names to target. Omit (with bars) for every section.",
  },
  bars: {
    type: "string",
    description:
      'Bar range instead of sections, 1-based inclusive, e.g. "5-12" or "9".',
  },
};
const roleProp = { type: "string", enum: roles };
const instrumentProp = { type: "string", enum: instruments };

export const toolSpecs = [
  {
    name: "set_form",
    description:
      "Set song name, tempo, meter, key and the section form. Sections are laid out in order from bar 1. A section named like an existing one (or with from) keeps that section's notes, so this also reorders, repeats, lengthens (content loops) or removes sections. Chords: bars separated by |, chords inside a bar split it evenly, . extends the previous chord, x is no chord; the progression loops to fill the section.",
    parameters: {
      type: "object",
      properties: {
        name: { type: "string" },
        bpm: { type: "integer", minimum: 40, maximum: 240 },
        meter: {
          type: "string",
          description: `Time signature such as ${commonMeters.slice(0, 7).join(", ")}. Defaults to "4/4".`,
        },
        key: {
          type: "string",
          description: 'e.g. "F# minor", "Eb major", "D dorian"',
        },
        bars: {
          type: "integer",
          minimum: 1,
          maximum: MAX_BARS,
          description: "Only for songs without sections.",
        },
        sections: {
          type: "array",
          items: {
            type: "object",
            properties: {
              name: { type: "string" },
              bars: { type: "integer", minimum: 1, maximum: MAX_BARS },
              chords: {
                type: "string",
                description: 'e.g. "Am7 | Fmaj7 | C G/B | E7sus4 E7"',
              },
              energy: {
                type: "number",
                minimum: 0,
                maximum: 1,
                description: "Planned intensity 0-1.",
              },
              from: {
                type: "string",
                description: "Existing section whose notes to copy here.",
              },
            },
            required: ["name", "bars"],
          },
        },
      },
    },
  },
  {
    name: "write_parts",
    description:
      "Write musical material into tracks (creating tracks as needed). Each part targets sections or bars and gives exactly one material: notes (phrase text), chords (voiced from the section progression), line (bass/riff from chord degrees), arp, drums (step grids) or copy. Patterns restart at each targeted section and loop to fill it. Replaces the targeted span unless mode is layer.",
    parameters: {
      type: "object",
      properties: {
        parts: {
          type: "array",
          items: {
            type: "object",
            properties: {
              track: { type: "string" },
              instrument: {
                ...instrumentProp,
                description: "Required when the track is new.",
              },
              role: roleProp,
              ...range,
              mode: { type: "string", enum: ["replace", "layer"] },
              notes: {
                type: "string",
                description:
                  'Phrase text, e.g. "E5:q G5:e A5 | B5:h. r:q". Loops unless loop is false.',
              },
              loop: { type: "boolean" },
              chords: {
                type: "object",
                properties: {
                  rhythm: {
                    type: "string",
                    description:
                      "sustain, half, quarter, eighth, offbeat, charleston, syncopated, stabs, or a step pattern: x hit, X accent, o soft, - hold, . rest",
                  },
                  voicing: {
                    type: "string",
                    enum: ["close", "open", "spread", "shell"],
                  },
                  octave: {
                    type: "integer",
                    minimum: 2,
                    maximum: 6,
                    description: "Register centre, default 4.",
                  },
                  progression: {
                    type: "string",
                    description: "Overrides the section chords for this part.",
                  },
                  grid: { type: "string", enum: ["8", "12", "16", "24", "32"] },
                  strum: {
                    type: "integer",
                    minimum: 0,
                    maximum: 6,
                    description: "Ticks between chord notes (guitar strum).",
                  },
                },
              },
              line: {
                type: "object",
                properties: {
                  style: {
                    type: "string",
                    enum: [
                      "root",
                      "pulse",
                      "root-fifth",
                      "octave",
                      "syncopated",
                      "walking",
                      "offbeat",
                      "gallop",
                    ],
                  },
                  pattern: {
                    type: "string",
                    description:
                      "Chord-degree steps: 1 root, 3 third, 5 fifth, 7 seventh, 8 octave, 2 4 6 9 scale tones, - hold, . rest. e.g. 1..1..5.8..1-.5.",
                  },
                  octave: {
                    type: "integer",
                    minimum: 0,
                    maximum: 6,
                    description: "Octave of the root, bass usually 1 or 2.",
                  },
                  grid: { type: "string", enum: ["8", "12", "16", "24", "32"] },
                  gate: { type: "number", minimum: 0.1, maximum: 1 },
                },
              },
              arp: {
                type: "object",
                properties: {
                  style: {
                    type: "string",
                    enum: ["up", "down", "updown", "random", "converge"],
                  },
                  rate: {
                    type: "string",
                    description: "Step length: s, e, e3, s3, q",
                  },
                  octaves: { type: "integer", minimum: 1, maximum: 3 },
                  octave: { type: "integer", minimum: 2, maximum: 6 },
                  gate: { type: "number", minimum: 0.1, maximum: 1 },
                },
              },
              drums: {
                type: "object",
                description:
                  "Step grids per voice, 16th-note steps by default (16 per 4/4 bar, 12 per 3/4 or 6/8 bar): x hit, X accent, o ghost, . rest. Voices: " +
                  Object.keys(drumMap).join(", ") +
                  ". Optional fill (same shape, replaces the last bar of every fillEvery bars or of the section).",
                properties: {
                  pattern: {
                    type: "object",
                    additionalProperties: { type: "string" },
                  },
                  fill: {
                    type: "object",
                    additionalProperties: { type: "string" },
                  },
                  fillEvery: { type: "integer", minimum: 1, maximum: 32 },
                  grid: { type: "string", enum: ["8", "12", "16", "24", "32"] },
                },
              },
              copy: {
                type: "object",
                properties: {
                  section: { type: "string" },
                  bars: { type: "string" },
                  track: {
                    type: "string",
                    description: "Source track, default the same track.",
                  },
                  transpose: { type: "integer", minimum: -24, maximum: 24 },
                },
              },
              transpose: { type: "integer", minimum: -24, maximum: 24 },
              velocity: {
                type: "integer",
                minimum: 1,
                maximum: 127,
                description: "Base velocity.",
              },
              swing: {
                type: "number",
                minimum: 0,
                maximum: 1,
                description: "0 straight, 1 full triplet swing.",
              },
              swingUnit: { type: "string", enum: ["s", "e"] },
              humanize: { type: "number", minimum: 0, maximum: 1 },
            },
            required: ["track"],
          },
        },
      },
      required: ["parts"],
    },
  },
  {
    name: "edit_notes",
    description:
      'Transform existing notes in a track ("*" = every pitched track; with transpose over the whole song it also moves the key and chords). Use for small revisions instead of rewriting.',
    parameters: {
      type: "object",
      properties: {
        track: { type: "string" },
        ...range,
        transpose: { type: "integer", minimum: -24, maximum: 24 },
        velocity: {
          type: "object",
          properties: {
            scale: { type: "number", minimum: 0.1, maximum: 2 },
            add: { type: "integer", minimum: -100, maximum: 100 },
            set: { type: "integer", minimum: 1, maximum: 127 },
          },
        },
        humanize: { type: "number", minimum: 0, maximum: 1 },
        swing: { type: "number", minimum: 0, maximum: 1 },
        swingUnit: { type: "string", enum: ["s", "e"] },
        quantize: { type: "string", description: "Grid: q, e, s, e3, s3" },
        length: {
          type: "number",
          minimum: 0.1,
          maximum: 4,
          description: "Scale note lengths.",
        },
        thin: {
          type: "string",
          enum: ["offbeats", "weak", "half"],
          description: "Remove notes to reduce density.",
        },
        clear: { type: "boolean", description: "Delete the notes in range." },
      },
      required: ["track"],
    },
  },
  {
    name: "mix",
    description:
      "Set instrument and mixer settings, per-track EQ, compressor, automation curves, rename, mute, solo or remove tracks. gain 0-1 (fader), pan -1..1, reverb and delay are send levels 0-1, cutoff is a lowpass in Hz (null removes it). eq sets low (120Hz), mid (1kHz), high (6kHz) in dB (-18..18) and lowCut HPF (20..1000 Hz, null removes). compressor sets threshold (-60..0 dB), ratio (1..20), attack, release, knee, makeup (-12..24 dB) (null removes). automation sets timeline curves for gain, cutoff, pan, reverb or delay (points take tick OR 1-based bar + optional beat; empty points clears a target, null clears all).",
    parameters: {
      type: "object",
      properties: {
        tracks: {
          type: "array",
          items: {
            type: "object",
            properties: {
              track: { type: "string" },
              instrument: instrumentProp,
              role: roleProp,
              gain: { type: "number", minimum: 0, maximum: 1 },
              pan: { type: "number", minimum: -1, maximum: 1 },
              reverb: { type: "number", minimum: 0, maximum: 1 },
              delay: { type: "number", minimum: 0, maximum: 1 },
              cutoff: {
                type: ["integer", "null"],
                minimum: 40,
                maximum: 20000,
              },
              eq: {
                type: ["object", "null"],
                properties: {
                  low: { type: "number", minimum: -18, maximum: 18 },
                  mid: { type: "number", minimum: -18, maximum: 18 },
                  high: { type: "number", minimum: -18, maximum: 18 },
                  lowCut: {
                    type: ["integer", "null"],
                    minimum: 20,
                    maximum: 1000,
                  },
                },
              },
              compressor: {
                type: ["object", "null"],
                properties: {
                  threshold: { type: "number", minimum: -60, maximum: 0 },
                  ratio: { type: "number", minimum: 1, maximum: 20 },
                  attack: { type: "number", minimum: 0.001, maximum: 0.2 },
                  release: { type: "number", minimum: 0.02, maximum: 1 },
                  knee: { type: "number", minimum: 0, maximum: 40 },
                  makeup: { type: "number", minimum: -12, maximum: 24 },
                },
                required: ["threshold", "ratio"],
              },
              automation: {
                type: ["array", "null"],
                items: {
                  type: "object",
                  properties: {
                    target: { type: "string", enum: automationTargets },
                    points: {
                      type: "array",
                      items: {
                        type: "object",
                        properties: {
                          tick: { type: "integer", minimum: 0 },
                          bar: {
                            type: "integer",
                            minimum: 1,
                            description: "1-based bar (alternative to tick).",
                          },
                          beat: {
                            type: "number",
                            minimum: 1,
                            description: "1-based beat within bar (default 1).",
                          },
                          value: { type: "number" },
                          curve: { type: "string", enum: automationCurves },
                        },
                        required: ["value"],
                      },
                    },
                  },
                  required: ["target", "points"],
                },
              },
              rename: { type: "string" },
              mute: { type: "boolean" },
              solo: { type: "boolean" },
              remove: { type: "boolean" },
            },
            required: ["track"],
          },
        },
      },
      required: ["tracks"],
    },
  },
  {
    name: "read",
    description:
      "Read existing notes as phrase text for chosen tracks and sections or bars.",
    parameters: {
      type: "object",
      properties: {
        tracks: { type: "array", items: { type: "string" } },
        ...range,
      },
    },
  },
  {
    name: "analyze",
    description:
      "Deterministic musical analysis: key fit, chord clashes, ranges, overlaps, density and energy per section, repetition, velocity, masking and level estimates. Findings are advice; intentional choices may stay.",
    parameters: { type: "object", properties: {} },
  },
  {
    name: "consult",
    description: "Load knowledge guides by id from the catalog.",
    parameters: {
      type: "object",
      properties: { ids: { type: "array", items: { type: "string" } } },
      required: ["ids"],
    },
  },
  {
    name: "finish",
    description:
      "Finish the task. summary: one or two sentences for the user in their language describing what you made or changed. renderWav only when the user asked for an audio file.",
    parameters: {
      type: "object",
      properties: {
        summary: { type: "string" },
        renderWav: { type: "boolean" },
      },
      required: ["summary"],
    },
  },
] as const;

export type ToolName = (typeof toolSpecs)[number]["name"];

// ------------------------------------------------------------------ helpers

const obj = (v: unknown, what: string): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : fail(what + " must be an object.");
const str = (v: unknown, what: string, max = 200): string =>
  typeof v === "string" && v.trim() && v.length <= max
    ? v.trim()
    : fail(what + " must be a non-empty string.");
const num = (
  v: unknown,
  what: string,
  lo: number,
  hi: number,
  integer = false,
): number =>
  typeof v === "number" &&
  Number.isFinite(v) &&
  v >= lo &&
  v <= hi &&
  (!integer || Number.isInteger(v))
    ? v
    : fail(
        `${what} must be ${integer ? "an integer" : "a number"} from ${lo} to ${hi}.`,
      );
const opt = <T>(v: unknown, read: (v: unknown) => T): T | undefined =>
  v === undefined || v === null ? undefined : read(v);

export function sectionsOf(song: Song): Section[] {
  return song.sections?.length
    ? song.sections
    : [{ name: "Song", start: 0, bars: song.bars }];
}

function findSection(song: Song, name: string) {
  const s = sectionsOf(song).find(
    (s) => s.name.toLowerCase() === name.trim().toLowerCase(),
  );
  return (
    s ??
    fail(
      `No section named ${JSON.stringify(name)}. Sections: ${sectionsOf(song)
        .map((s) => s.name)
        .join(", ")}.`,
    )
  );
}

function findTrack(song: Song, name: string) {
  return song.tracks.findIndex(
    (t) => t.name.toLowerCase() === name.trim().toLowerCase(),
  );
}

interface Span {
  start: number;
  end: number;
  label: string;
}

function parseBars(text: unknown, song: Song): Span {
  const barTicks = meterOf(song).barTicks;
  const m = /^\s*(\d+)\s*(?:-\s*(\d+))?\s*$/.exec(String(text));
  if (!m) fail('bars must look like "5-12" or "9".');
  const a = Number(m![1]),
    b = Number(m![2] ?? m![1]);
  if (a < 1 || b < a || b > song.bars)
    fail(`bars must lie within 1-${song.bars}.`);
  return {
    start: (a - 1) * barTicks,
    end: b * barTicks,
    label: a === b ? `bar ${a}` : `bars ${a}-${b}`,
  };
}

/** Target spans: named sections, a bar range, or every section. */
function spans(song: Song, args: Record<string, unknown>): Span[] {
  if (args.bars !== undefined) return [parseBars(args.bars, song)];
  const barTicks = meterOf(song).barTicks;
  const names =
    Array.isArray(args.sections) && args.sections.length ? args.sections : null;
  const chosen = names
    ? names.map((n) => findSection(song, str(n, "section")))
    : sectionsOf(song);
  return chosen.map((s) => ({
    start: s.start * barTicks,
    end: (s.start + s.bars) * barTicks,
    label: `${s.name} (${s.bars === 1 ? "bar " + (s.start + 1) : `bars ${s.start + 1}-${s.start + s.bars}`})`,
  }));
}

/** Chords sounding in a span, from the sections' progressions. */
export function chordSpans(
  song: Song,
  start: number,
  end: number,
): ChordSpan[] {
  const barTicks = meterOf(song).barTicks;
  const out: ChordSpan[] = [];
  for (const s of sectionsOf(song)) {
    const a = s.start * barTicks,
      b = (s.start + s.bars) * barTicks;
    if (b <= start || a >= end) continue;
    if (!s.chords) {
      out.push({
        start: Math.max(a, start),
        end: Math.min(b, end),
        chord: null,
      });
      continue;
    }
    for (const c of parseProgression(s.chords, s.bars, a, barTicks))
      if (c.end > start && c.start < end)
        out.push({
          ...c,
          start: Math.max(c.start, start),
          end: Math.min(c.end, end),
        });
  }
  return out;
}

const chordAt = (chords: ChordSpan[], tick: number) =>
  chords.find((c) => c.start <= tick && tick < c.end)?.chord ?? null;

/** Lowest pitch of a pitch class in the bass window of an octave: E to D#, so octave 1 spans E1–D#2. */
const rootIn = (octave: number, pc: number) => {
  const low = (octave + 1) * 12 + 4;
  return low + ((((pc - low) % 12) + 12) % 12);
};

/** Key of the song, or a neutral major scale on C. */
const keyOf = (song: Song) =>
  (song.key && parseKey(song.key)) || parseKey("C major")!;

// ------------------------------------------------------------------ material

const chordRhythms: Record<string, string> = {
  half: "x-------x-------",
  quarter: "x---x---x---x---",
  eighth: "x-x-x-x-x-x-x-x-",
  offbeat: "..x-..x-..x-..x-",
  charleston: "x-----x-........",
  syncopated: "x--x--x-x--x--x-",
  stabs: "x.....x...x.....",
};
const lineStyles: Record<string, string> = {
  pulse: "1-1-1-1-1-1-1-1-",
  "root-fifth": "1-------5-------",
  octave: "1-8-1-8-1-8-1-8-",
  syncopated: "1-.1-.1-..1-.5-.",
  offbeat: "..1-..1-..1-..1-",
  gallop: "1-11-11-1-11-11-",
};

function fitPattern(base: string, count: number) {
  let out = "";
  while (out.length < count) out += base;
  return out.slice(0, count);
}

function chordPatternFor(
  rhythm: string,
  barTicks: number,
  beatTicks: number,
  stepTicks: number,
): string | undefined {
  const base = chordRhythms[rhythm];
  if (!base) return undefined;
  if (barTicks === 96 && stepTicks === 6) return base;
  const count = Math.max(1, Math.round(barTicks / stepTicks));
  const beatSteps = Math.max(1, Math.round(beatTicks / stepTicks));
  if (rhythm === "quarter")
    return fitPattern("x" + "-".repeat(beatSteps - 1), count);
  if (rhythm === "half") {
    const first = Math.max(1, Math.ceil(count / 2));
    const rest = count - first;
    return (
      "x" +
      "-".repeat(first - 1) +
      (rest > 0 ? "x" + "-".repeat(rest - 1) : "")
    );
  }
  return fitPattern(base, count);
}

function linePatternFor(
  style: string,
  barTicks: number,
  stepTicks: number,
): string | undefined {
  const base = lineStyles[style];
  if (!base) return undefined;
  if (barTicks === 96 && stepTicks === 6) return base;
  const count = Math.max(1, Math.round(barTicks / stepTicks));
  if (style === "root-fifth") {
    const first = Math.max(1, Math.ceil(count / 2));
    const rest = count - first;
    return (
      "1" +
      "-".repeat(first - 1) +
      (rest > 0 ? "5" + "-".repeat(rest - 1) : "")
    );
  }
  return fitPattern(base, count);
}

function gridTicks(v: unknown) {
  if (v === undefined) return grids["16"];
  const g = grids[String(v)];
  return g ?? fail("grid must be one of 8, 12, 16, 24, 32.");
}

/** Interval above the chord root for a degree character, chord-aware. */
function degree(ch: string, chord: Chord, song: Song): number {
  const has = (...xs: number[]) =>
    xs.find((x) => chord.tones.some((t) => t % 12 === x));
  const key = keyOf(song);
  // Diatonic step above the chord root, from the key when the root is in it.
  const scaleStep = (steps: number, fallback: number) => {
    const i = key.scale.indexOf(chord.root);
    if (i < 0) return fallback;
    const target = key.scale[(i + steps) % key.scale.length];
    return (target - chord.root + 12) % 12;
  };
  switch (ch) {
    case "1":
    case "x":
      // Slash chords put their written bass note on the root step.
      return (chord.bass - chord.root + 12) % 12;
    case "3":
      return has(4, 3) ?? has(2, 5) ?? scaleStep(2, 4);
    case "5":
      return has(7, 6, 8) ?? 7;
    case "7":
      return has(10, 11, 9) ?? scaleStep(6, 10);
    case "8":
      return 12;
    case "2":
    case "9":
      return (has(2, 1, 3) ?? scaleStep(1, 2)) + (ch === "9" ? 12 : 0);
    case "4":
      return has(5, 6) ?? scaleStep(3, 5);
    case "6":
      return has(9, 8) ?? scaleStep(5, 9);
    default:
      return fail(`Unknown pattern character ${JSON.stringify(ch)}.`);
  }
}

interface Hit {
  at: number;
  length: number;
  char: string;
}
/** Reads a step pattern into hits; "-" extends the previous hit. */
function hits(
  pattern: string,
  step: number,
  start: number,
  end: number,
  allowed: RegExp,
): Hit[] {
  const cells = steps(pattern);
  if (!cells.length) fail("Empty step pattern.");
  for (const c of cells)
    if (!allowed.test(c) && c !== "-" && c !== ".")
      fail(`Unknown step ${JSON.stringify(c)} in ${JSON.stringify(pattern)}.`);
  const out: Hit[] = [];
  for (let i = 0, at = start; at < end; i++, at += step) {
    const c = cells[i % cells.length];
    if (c === "-") {
      if (out.length && out.at(-1)!.at + out.at(-1)!.length === at)
        out.at(-1)!.length += step;
    } else if (c !== ".") out.push({ at, length: step, char: c });
  }
  return out;
}

function needChords(chords: ChordSpan[], what: string) {
  if (!chords.some((c) => c.chord))
    fail(
      `${what} needs chords: set them on the sections with set_form, or pass progression.`,
    );
}

function chordMaterial(
  song: Song,
  span: Span,
  m: Record<string, unknown>,
  velocity: number,
  previous: number[] | null,
) {
  const { barTicks, beatTicks } = meterOf(song);
  const voicing = (opt(m.voicing, (v) => str(v, "voicing")) ??
    "close") as Voicing;
  if (!["close", "open", "spread", "shell"].includes(voicing))
    fail("voicing must be close, open, spread or shell.");
  const center =
    (opt(m.octave, (v) => num(v, "octave", 2, 6, true)) ?? 4) * 12 + 16;
  const strum = opt(m.strum, (v) => num(v, "strum", 0, 6, true)) ?? 0;
  const chords =
    m.progression !== undefined
      ? parseProgression(
          str(m.progression, "progression", 600),
          Math.ceil((span.end - span.start) / barTicks),
          span.start,
          barTicks,
        )
      : chordSpans(song, span.start, span.end);
  needChords(chords, "chords");
  const rhythm = opt(m.rhythm, (v) => str(v, "rhythm")) ?? "sustain";
  const notes: Note[] = [];
  let last = previous;
  const strike = (at: number, length: number, chord: Chord, v: number) => {
    const pitches = voiceChord(chord, center, voicing, last);
    last = pitches;
    // The top voice carries the line; inner voices sit slightly under it.
    pitches.forEach((pitch, i) =>
      notes.push({
        pitch,
        start: at + i * strum,
        length: Math.max(1, length - i * strum),
        velocity: clampVelocity(
          v + (i === pitches.length - 1 ? 6 : i === 0 ? 0 : -5),
        ),
      }),
    );
  };
  if (rhythm === "sustain") {
    for (const c of chords) {
      if (!c.chord) continue;
      // Long chords re-strike every two bars so decaying instruments keep sounding.
      for (let at = c.start; at < c.end; at += barTicks * 2)
        strike(at, Math.min(barTicks * 2, c.end - at), c.chord, velocity);
    }
    return { notes, last };
  }
  const step = gridTicks(m.grid);
  const pattern = chordPatternFor(rhythm, barTicks, beatTicks, step) ?? rhythm;
  for (const h of hits(pattern, step, span.start, span.end, /[xXo]/)) {
    // Split held chords where the harmony changes.
    let at = h.at;
    const end = Math.min(h.at + h.length, span.end);
    while (at < end) {
      const c = chords.find((c) => c.start <= at && at < c.end);
      const until = Math.min(end, c?.end ?? end);
      if (c?.chord) {
        const v =
          velocity +
          (h.char === "X" ? 18 : h.char === "o" ? -25 : 0) +
          (at === h.at ? metricAccent(at, barTicks, beatTicks) : -8);
        strike(at, Math.max(1, Math.round((until - at) * 0.94)), c.chord, v);
      }
      at = until;
    }
  }
  return { notes, last };
}

function walking(
  song: Song,
  span: Span,
  chords: ChordSpan[],
  octave: number,
  velocity: number,
  seed: string,
): Note[] {
  const { barTicks, beatTicks } = meterOf(song);
  const rnd = seeded(seed),
    notes: Note[] = [],
    lo = (octave + 1) * 12 + 4,
    hi = lo + 19;
  const place = (pc: number, near: number) => {
    let best = -1;
    for (let p = lo; p <= hi; p++)
      if (
        p % 12 === pc &&
        (best < 0 || Math.abs(p - near) < Math.abs(best - near))
      )
        best = p;
    return best < 0 ? lo + ((((pc - lo) % 12) + 12) % 12) : best;
  };
  const key = keyOf(song);
  let current = lo + 7;
  for (let at = span.start; at < span.end; at += beatTicks) {
    const chord = chordAt(chords, at);
    if (!chord) continue;
    const next = chordAt(chords, at + beatTicks);
    const beatInChord = chords.find((c) => c.start <= at && at < c.end)!;
    const isFirst = at === beatInChord.start;
    const isLast = at + beatTicks >= beatInChord.end;
    let pitch: number;
    if (isFirst) pitch = place(chord.bass, current);
    else if (isLast && next && at + beatTicks < span.end) {
      // Approach the next root by a half step or a scale step.
      const target = place(chordAt(chords, at + beatTicks)!.bass, current);
      const options = [
        target - 1,
        target + 1,
        ...key.scale
          .map((pc) => place(pc, target))
          .filter((p) => Math.abs(p - target) <= 2 && p !== target),
      ];
      pitch = options[Math.floor(rnd() * options.length)];
    } else {
      const tones = [
        chord.tones.find((t) => t === 3 || t === 4) ?? 4,
        7,
        chord.tones.find((t) => t >= 9 && t <= 11) ?? 12,
      ];
      pitch = place(
        (chord.root + tones[Math.floor(rnd() * tones.length)]) % 12,
        current,
      );
    }
    pitch = Math.max(lo, Math.min(hi, pitch));
    notes.push({
      pitch,
      start: at,
      length: Math.round(beatTicks * 0.92),
      velocity: clampVelocity(
        velocity +
          metricAccent(at, barTicks, beatTicks) +
          Math.round((rnd() - 0.5) * 8),
      ),
    });
    current = pitch;
  }
  return notes;
}

function lineMaterial(
  song: Song,
  span: Span,
  m: Record<string, unknown>,
  velocity: number,
  seed: string,
): Note[] {
  const { barTicks, beatTicks } = meterOf(song);
  const octave = opt(m.octave, (v) => num(v, "octave", 0, 6, true)) ?? 2;
  const chords = chordSpans(song, span.start, span.end);
  needChords(chords, "line");
  const style = opt(m.style, (v) => str(v, "style"));
  if (style === "walking")
    return walking(song, span, chords, octave, velocity, seed);
  const gate = opt(m.gate, (v) => num(v, "gate", 0.1, 1)) ?? 0.9;
  const notes: Note[] = [];
  if (style === "root" && m.pattern === undefined) {
    for (const c of chords)
      if (c.chord)
        for (let at = c.start; at < c.end; at += barTicks)
          notes.push({
            pitch: rootIn(octave, c.chord.bass),
            start: at,
            length: Math.max(
              1,
              Math.round((Math.min(c.end, at + barTicks) - at) * gate),
            ),
            velocity: clampVelocity(
              velocity + metricAccent(at, barTicks, beatTicks),
            ),
          });
    return notes;
  }
  const step = gridTicks(m.grid);
  const pattern =
    m.pattern !== undefined
      ? str(m.pattern, "pattern", 512)
      : (linePatternFor(style ?? "pulse", barTicks, step) ??
        fail(`Unknown line style ${JSON.stringify(style)}.`));
  for (const h of hits(pattern, step, span.start, span.end, /[1-9x]/)) {
    const chord = chordAt(chords, h.at);
    if (!chord) continue;
    notes.push({
      pitch:
        h.char === "1" || h.char === "x"
          ? rootIn(octave, chord.bass)
          : rootIn(octave, chord.root) + degree(h.char, chord, song),
      start: h.at,
      length: Math.max(1, Math.round(h.length * gate)),
      velocity: clampVelocity(
        velocity + metricAccent(h.at, barTicks, beatTicks),
      ),
    });
  }
  return notes;
}

function arpMaterial(
  song: Song,
  span: Span,
  m: Record<string, unknown>,
  velocity: number,
  seed: string,
): Note[] {
  const { barTicks, beatTicks } = meterOf(song);
  const chords = chordSpans(song, span.start, span.end);
  needChords(chords, "arp");
  const rate = parseDuration(opt(m.rate, (v) => str(v, "rate")) ?? "s");
  if (Number.isNaN(rate)) fail("rate must be a duration such as s, e or e3.");
  const octaves = opt(m.octaves, (v) => num(v, "octaves", 1, 3, true)) ?? 2;
  const center =
    (opt(m.octave, (v) => num(v, "octave", 2, 6, true)) ?? 4) * 12 + 14;
  const gate = opt(m.gate, (v) => num(v, "gate", 0.1, 1)) ?? 0.8;
  const style = opt(m.style, (v) => str(v, "style")) ?? "up";
  if (!["up", "down", "updown", "random", "converge"].includes(style))
    fail("arp.style must be up, down, updown, random or converge.");
  const rnd = seeded(seed);
  const notes: Note[] = [];
  let i = 0,
    last: Chord | null = null;
  for (let at = span.start; at < span.end; at += rate) {
    const chord = chordAt(chords, at);
    if (!chord) continue;
    if (chord !== last) last = chord;
    const base = voiceChord(chord, center, "close").filter(
      (p, _, a) => p >= a[0],
    );
    const tones: number[] = [];
    for (let o = 0; o < octaves; o++)
      for (const p of base) tones.push(p + 12 * o);
    let seq = tones;
    if (style === "down") seq = [...tones].reverse();
    else if (style === "updown")
      seq = [...tones, ...tones.slice(1, -1).reverse()];
    else if (style === "converge")
      seq = tones.flatMap((_, k) =>
        k % 2 ? [tones[tones.length - 1 - (k >> 1)]] : [tones[k >> 1]],
      );
    const pitch =
      style === "random"
        ? seq[Math.floor(rnd() * seq.length)]
        : seq[i % seq.length];
    notes.push({
      pitch: Math.min(108, pitch),
      start: at,
      length: Math.max(1, Math.round(rate * gate)),
      velocity: clampVelocity(velocity + metricAccent(at, barTicks, beatTicks)),
    });
    i++;
  }
  return notes;
}

const drumAliases: Record<string, keyof typeof drumMap> = {
  bd: "kick",
  bass: "kick",
  "kick-drum": "kick",
  sd: "snare",
  snare1: "snare",
  rimshot: "rim",
  sidestick: "rim",
  hh: "hat",
  hihat: "hat",
  "hi-hat": "hat",
  closedhat: "hat",
  "closed-hat": "hat",
  ch: "hat",
  oh: "open-hat",
  openhat: "open-hat",
  "open-hihat": "open-hat",
  ph: "pedal-hat",
  cp: "clap",
  handclap: "clap",
  cy: "crash",
  cymbal: "crash",
  tom1: "tom-high",
  tom2: "tom-mid",
  tom3: "tom-low",
  "tom-hi": "tom-high",
  floortom: "tom-floor",
  "floor-tom": "tom-floor",
  tamb: "tambourine",
  maracas: "shaker",
  cb: "cowbell",
};
function drumPitch(name: string) {
  const k = name.trim().toLowerCase();
  if (/^\d+$/.test(k)) return num(Number(k), "drum note", 27, 87, true);
  const resolved =
    (drumMap as Record<string, number>)[k] ?? drumMap[drumAliases[k]];
  return (
    resolved ??
    fail(
      `Unknown drum voice ${JSON.stringify(name)}. Use: ${Object.keys(drumMap).join(", ")}.`,
    )
  );
}

function drumMaterial(
  song: Song,
  span: Span,
  m: Record<string, unknown>,
  velocity: number,
): Note[] {
  const { barTicks, beatTicks } = meterOf(song);
  const pattern = obj(m.pattern, "drums.pattern");
  const step = gridTicks(m.grid);
  const fill = m.fill === undefined ? null : obj(m.fill, "drums.fill");
  const every = opt(m.fillEvery, (v) => num(v, "fillEvery", 1, 32, true));
  const level = (c: string) =>
    c === "X" ? velocity + 22 : c === "o" ? velocity - 42 : velocity;
  const notes: Note[] = [];
  // Fill bars: the last bar of each block of fillEvery bars, or of the span.
  const fillBars = new Set<number>();
  if (fill) {
    const bars = (span.end - span.start) / barTicks;
    if (every)
      for (let b = every - 1; b < bars; b += every)
        fillBars.add(span.start / barTicks + b);
    else fillBars.add(span.end / barTicks - 1);
  }
  const write = (voices: Record<string, unknown>, from: number, to: number) => {
    for (const [voice, text] of Object.entries(voices)) {
      const pitch = drumPitch(voice);
      for (const h of hits(
        str(text, "drum pattern " + voice, 512),
        step,
        from,
        to,
        /[xXo]/,
      ))
        notes.push({
          pitch,
          start: h.at,
          length: Math.min(h.length, step),
          velocity: clampVelocity(
            level(h.char) + metricAccent(h.at, barTicks, beatTicks),
          ),
        });
    }
  };
  // The main groove restarts after each fill so fills never shift the pattern.
  let at = span.start;
  for (const bar of [...fillBars].sort((a, b) => a - b)) {
    write(pattern, at, bar * barTicks);
    write(fill!, bar * barTicks, (bar + 1) * barTicks);
    at = (bar + 1) * barTicks;
  }
  write(pattern, at, span.end);
  return notes;
}

function groove(
  notes: Note[],
  part: Record<string, unknown>,
  seed: string,
  span: Span,
  barTicks: number,
) {
  const swing = opt(part.swing, (v) => num(v, "swing", 0, 1)) ?? 0;
  const rawUnit = opt(part.swingUnit, (v) => str(v, "swingUnit")) ?? "s";
  if (rawUnit !== "s" && rawUnit !== "e") fail("swingUnit must be s or e.");
  const unit = rawUnit;
  const humanize = opt(part.humanize, (v) => num(v, "humanize", 0, 1)) ?? 0;
  const rnd = seeded(seed);
  return notes.map((n) => {
    let start = n.start,
      length = n.length,
      velocity = n.velocity;
    if (swing) {
      const offbeat = unit === "s" ? start % 12 === 6 : start % 24 === 12;
      if (offbeat) {
        const shift = Math.round(swing * (unit === "s" ? 2 : 4));
        start += shift;
        length = Math.max(1, length - shift);
      }
    }
    if (humanize) {
      velocity = clampVelocity(velocity + (rnd() - 0.5) * 20 * humanize);
      if (start % barTicks && rnd() < humanize * 0.5)
        start += rnd() < 0.5 ? -1 : 1;
    }
    start = Math.max(span.start, Math.min(span.end - 1, start));
    return {
      ...n,
      start,
      velocity,
      length: Math.max(1, Math.min(length, span.end - start)),
    };
  });
}

/** Sorts notes and shortens any note that runs into the next note of the same pitch. */
export function untangle(notes: Note[]) {
  const byPitch = [...notes].sort(
    (a, b) => a.pitch - b.pitch || a.start - b.start || b.length - a.length,
  );
  const out: Note[] = [];
  for (const n of byPitch) {
    const prev = out.at(-1);
    if (prev && prev.pitch === n.pitch && prev.start === n.start) continue; // duplicate onset
    if (prev && prev.pitch === n.pitch && prev.start + prev.length > n.start)
      out[out.length - 1] = { ...prev, length: n.start - prev.start };
    out.push(n);
  }
  return out.sort((a, b) => a.start - b.start || a.pitch - b.pitch);
}

/** Replaces (or layers onto) a span of a track's notes. */
function place(track: Track, span: Span, notes: Note[], layer: boolean): Track {
  const kept = layer
    ? track.notes
    : track.notes
        .filter((n) => n.start < span.start || n.start >= span.end)
        .map((n) =>
          n.start < span.start && n.start + n.length > span.start
            ? { ...n, length: span.start - n.start }
            : n,
        );
  const clipped = notes
    .filter(
      (n) =>
        n.start >= span.start &&
        n.start < span.end &&
        n.pitch >= 0 &&
        n.pitch <= 108,
    )
    .map((n) => ({
      ...n,
      length: Math.max(1, Math.min(n.length, span.end - n.start)),
    }));
  const all = untangle([...kept, ...clipped]);
  if (all.length > MAX_NOTES)
    fail(`${track.name} would exceed ${MAX_NOTES} notes; simplify the part.`);
  return { ...track, notes: all };
}

function describe(notes: Note[], drums: boolean) {
  if (!notes.length) return "no notes";
  const ps = notes.map((n) => n.pitch);
  return drums
    ? `${notes.length} hits`
    : `${notes.length} notes, ${noteName(Math.min(...ps))}–${noteName(Math.max(...ps))}`;
}

function trimAutomation(
  automation: AutomationLane[] | undefined,
  end: number,
): AutomationLane[] | undefined {
  if (!automation?.length) return undefined;
  const kept = automation
    .map((lane) => ({
      ...lane,
      points: lane.points.filter((p) => p.tick <= end),
    }))
    .filter((lane) => lane.points.length > 0);
  return kept.length ? kept : undefined;
}

// ------------------------------------------------------------------ tools

function setForm(song: Song, a: Record<string, unknown>): [Song, string] {
  let next: Song = { ...song };
  const said: string[] = [];
  const oldBarTicks = meterOf(song).barTicks;
  if (a.name !== undefined) next.name = str(a.name, "name", 80);
  if (a.bpm !== undefined) {
    next.bpm = num(a.bpm, "bpm", 40, 240, true);
    said.push(next.bpm + " BPM");
  }
  if (a.meter !== undefined) {
    const parsed = parseMeter(str(a.meter, "meter", 12));
    if (!parsed)
      fail(
        `meter must look like "4/4", "3/4", "6/8", "5/4" or "7/8" (1–16 beats over 2, 4, 8 or 16, max 192 ticks/bar).`,
      );
    next.meter = parsed!.label;
    said.push(parsed!.label);
  }
  const barTicks = meterOf(next).barTicks;
  if (a.key !== undefined) {
    const key =
      parseKey(str(a.key, "key", 24)) ??
      fail('key must look like "A minor", "F# dorian" or "Eb major".');
    next.key = key.name;
    said.push(key.name);
  }
  if (a.sections !== undefined) {
    if (
      !Array.isArray(a.sections) ||
      !a.sections.length ||
      a.sections.length > 32
    )
      fail("sections must list 1-32 sections.");
    const old = song.sections?.length ? song.sections : null;
    const hadNotes = song.tracks.some((t) => t.notes.length);
    const sections: Section[] = [];
    const sources: (Section | null)[] = [];
    let at = 0;
    const names = new Set<string>();
    for (const raw of a.sections as unknown[]) {
      const s = obj(raw, "section");
      const name = str(s.name, "section name", 32);
      if (names.has(name.toLowerCase()))
        fail(
          `Section names must be unique; ${name} repeats. Use e.g. "Chorus 2" with from.`,
        );
      names.add(name.toLowerCase());
      const bars = num(s.bars, "section bars", 1, MAX_BARS, true);
      const fromName = opt(s.from, (v) => str(v, "from", 32));
      const source = old
        ? (old.find(
            (o) => o.name.toLowerCase() === (fromName ?? name).toLowerCase(),
          ) ??
          (fromName
            ? fail(`No existing section ${fromName} to copy from.`)
            : null))
        : null;
      const section: Section = { name, start: at, bars };
      const chords =
        opt(s.chords, (v) => str(v, "chords", 600)) ?? source?.chords;
      if (chords) {
        try {
          parseProgression(chords, 1, 0, barTicks);
        } catch (e) {
          fail(`Section ${name}: ${(e as Error).message}`);
        }
        section.chords = chords;
      }
      const energy =
        opt(s.energy, (v) => num(v, "energy", 0, 1)) ?? source?.energy;
      if (energy !== undefined) section.energy = energy;
      sections.push(section);
      sources.push(source);
      at += bars;
    }
    if (at > MAX_BARS)
      fail(`The form is ${at} bars; the limit is ${MAX_BARS}.`);
    next.sections = sections;
    next.bars = at;
    // When no new section maps onto an old one, the form is being relabelled:
    // notes keep their bar positions. Otherwise sections carry their content.
    const relabel = !sources.some(Boolean);
    if (old && hadNotes && !relabel) {
      // Rebuild every track from the source sections, looping content that grew.
      next.tracks = song.tracks.map((t) => {
        const notes: Note[] = [];
        sections.forEach((s, i) => {
          const src = sources[i];
          if (!src) return;
          const from = src.start * oldBarTicks,
            length = src.bars * oldBarTicks,
            to = s.start * barTicks,
            size = s.bars * barTicks;
          const inside = t.notes.filter(
            (n) => n.start >= from && n.start < from + length,
          );
          for (let offset = 0; offset < size; offset += length)
            for (const n of inside) {
              const start = to + offset + n.start - from;
              if (start >= to + size) continue;
              notes.push({
                ...n,
                start,
                length: Math.min(n.length, to + size - start),
              });
            }
        });
        let automation: AutomationLane[] | undefined;
        if (t.automation?.length) {
          const rebuilt: AutomationLane[] = [];
          for (const lane of t.automation) {
            const pts: AutomationPoint[] = [];
            sections.forEach((s, i) => {
              const src = sources[i];
              if (!src) return;
              const from = src.start * oldBarTicks,
                length = src.bars * oldBarTicks,
                to = s.start * barTicks,
                size = s.bars * barTicks;
              const inside = lane.points.filter(
                (p) => p.tick >= from && p.tick <= from + length,
              );
              for (let offset = 0; offset < size; offset += length)
                for (const p of inside) {
                  const tick = to + offset + (p.tick - from);
                  if (tick > to + size) continue;
                  pts.push({ ...p, tick });
                }
            });
            const dedup = new Map<number, AutomationPoint>();
            for (const p of pts) dedup.set(p.tick, p);
            const sorted = [...dedup.values()]
              .sort((a, b) => a.tick - b.tick)
              .slice(0, MAX_AUTOMATION_POINTS);
            if (sorted.length) rebuilt.push({ target: lane.target, points: sorted });
          }
          if (rebuilt.length) automation = rebuilt;
        }
        const out: Track = {
          ...t,
          notes: notes.sort((x, y) => x.start - y.start),
        };
        if (automation) out.automation = automation;
        else delete out.automation;
        return out;
      });
    }
    said.push(
      sections.map((s) => `${s.name} ${s.bars}`).join(" / ") + ` = ${at} bars`,
    );
    if (old && hadNotes && !relabel) {
      const empty = sections.filter((_, i) => !sources[i]).map((s) => s.name);
      const dropped = old
        .filter((o) => !sources.includes(o))
        .map((o) => o.name);
      if (empty.length) said.push(`new and empty: ${empty.join(", ")}`);
      if (dropped.length)
        said.push(`removed with their notes: ${dropped.join(", ")}`);
    } else if (old && hadNotes) said.push("notes kept at their bar positions");
  } else if (a.bars !== undefined) {
    if (song.sections?.length)
      fail("This song has sections; change bars through sections.");
    next.bars = num(a.bars, "bars", 1, MAX_BARS, true);
    said.push(next.bars + " bars");
  }
  const end = next.bars * barTicks;
  if (next.bars !== song.bars || barTicks !== oldBarTicks) {
    next.tracks = next.tracks.map((t) => {
      const automation = trimAutomation(t.automation, end);
      const out: Track = {
        ...t,
        notes: t.notes
          .filter((n) => n.start < end)
          .map((n) => ({ ...n, length: Math.min(n.length, end - n.start) })),
      };
      if (automation) out.automation = automation;
      else delete out.automation;
      return out;
    });
  }
  next = validate(next);
  return [next, "Form set: " + (said.join(", ") || "no change") + "."];
}

function writeParts(song: Song, a: Record<string, unknown>): [Song, string] {
  if (!Array.isArray(a.parts) || !a.parts.length)
    fail("parts must be a non-empty array.");
  const { barTicks } = meterOf(song);
  let next: Song = { ...song, tracks: [...song.tracks] };
  const lines: string[] = [];
  for (const raw of a.parts as unknown[]) {
    const part = obj(raw, "part");
    const name = str(part.track, "track", 48);
    let index = findTrack(next, name);
    const instrument = opt(part.instrument, (v) => str(v, "instrument"));
    if (instrument && !(instruments as readonly string[]).includes(instrument))
      fail(
        `Unknown instrument ${instrument}. Available: ${instruments.join(", ")}.`,
      );
    const role = opt(part.role, (v) => str(v, "role")) as Role | undefined;
    if (role && !roles.includes(role))
      fail(`role must be one of ${roles.join(", ")}.`);
    if (index < 0) {
      if (!instrument) fail(`Track ${name} is new: give its instrument.`);
      if (next.tracks.length >= MAX_TRACKS)
        fail(`A song holds at most ${MAX_TRACKS} tracks.`);
      const meta = info(instrument!);
      next.tracks.push({
        name,
        instrument: instrument as Track["instrument"],
        gain: meta.gain,
        ...(role ? { role } : {}),
        notes: [],
      });
      index = next.tracks.length - 1;
    } else if (instrument || role) {
      next.tracks[index] = {
        ...next.tracks[index],
        ...(instrument
          ? { instrument: instrument as Track["instrument"] }
          : {}),
        ...(role ? { role } : {}),
      };
    }
    let track = next.tracks[index];
    const materials = [
      "notes",
      "chords",
      "line",
      "arp",
      "drums",
      "copy",
    ].filter((k) => part[k] !== undefined);
    if (materials.length > 1)
      fail(
        `Part for ${name} gives ${materials.join(" and ")}; give one material per part.`,
      );
    const mode = opt(part.mode, (v) => str(v, "mode")) ?? "replace";
    if (mode !== "replace" && mode !== "layer")
      fail("mode must be replace or layer.");
    const layer = mode === "layer";
    if (part.loop !== undefined && typeof part.loop !== "boolean")
      fail("loop must be true or false.");
    const transpose =
      opt(part.transpose, (v) => num(v, "transpose", -24, 24, true)) ?? 0;
    const material = materials[0];
    const isDrums = !!info(track.instrument).drums;
    if (material === "drums" && !isDrums)
      fail(
        `${name} plays ${track.instrument}; drums need instrument drums or drum-machine.`,
      );
    if (
      material &&
      material !== "drums" &&
      material !== "copy" &&
      material !== "notes" &&
      isDrums
    )
      fail(`${name} is a drum kit; use drums material.`);
    const written: Note[] = [];
    const warnings: string[] = [];
    let voicing: number[] | null = null;
    const where = spans(next, part);
    for (const span of where) {
      const seed = name + ":" + span.start;
      let notes: Note[] = [];
      const velocity = opt(part.velocity, (v) =>
        num(v, "velocity", 1, 127, true),
      );
      if (material === "notes") {
        const phrase = parsePhrase(
          str(part.notes, "notes", 20000),
          velocity ?? 90,
          barTicks,
        );
        warnings.push(...phrase.warnings);
        const loop = part.loop !== false;
        for (
          let offset = 0;
          offset < span.end - span.start;
          offset += phrase.length || Infinity
        ) {
          for (const n of phrase.notes)
            notes.push({ ...n, start: n.start + span.start + offset });
          if (!loop) break;
        }
        if (!loop && phrase.length > span.end - span.start)
          warnings.push(
            `phrase is ${phrase.length / barTicks} bars but ${span.label} is ${(span.end - span.start) / barTicks}; the end was cut`,
          );
      } else if (material === "chords") {
        const r = chordMaterial(
          next,
          span,
          obj(part.chords, "chords"),
          velocity ?? 78,
          voicing,
        );
        notes = r.notes;
        voicing = r.last;
      } else if (material === "line")
        notes = lineMaterial(
          next,
          span,
          obj(part.line, "line"),
          velocity ?? 96,
          seed,
        );
      else if (material === "arp")
        notes = arpMaterial(
          next,
          span,
          obj(part.arp, "arp"),
          velocity ?? 76,
          seed,
        );
      else if (material === "drums")
        notes = drumMaterial(
          next,
          span,
          obj(part.drums, "drums"),
          velocity ?? 96,
        );
      else if (material === "copy") {
        const c = obj(part.copy, "copy");
        const sourceIndex =
          c.track === undefined
            ? index
            : findTrack(next, str(c.track, "copy.track"));
        if (sourceIndex < 0)
          fail(`No track named ${String(c.track)} to copy from.`);
        const from =
          c.bars !== undefined
            ? parseBars(c.bars, next)
            : spans(next, { sections: [str(c.section, "copy.section")] })[0];
        const shift =
          opt(c.transpose, (v) => num(v, "copy.transpose", -24, 24, true)) ?? 0;
        const src = next.tracks[sourceIndex].notes.filter(
          (n) => n.start >= from.start && n.start < from.end,
        );
        const length = from.end - from.start;
        for (let offset = 0; offset < span.end - span.start; offset += length)
          for (const n of src)
            notes.push({
              ...n,
              pitch: n.pitch + (isDrums ? 0 : shift),
              start: span.start + offset + n.start - from.start,
            });
      } else if (!layer) {
        notes = []; // no material: clears the span
      }
      if (transpose && !isDrums)
        notes = notes.map((n) => ({ ...n, pitch: n.pitch + transpose }));
      notes = groove(notes, part, seed, span, barTicks);
      track = place(track, span, notes, layer);
      written.push(...notes.filter((n) => n.start < span.end));
    }
    next.tracks[index] = track;
    const out = written.filter((n) => n.pitch < 0 || n.pitch > 108).length;
    if (out)
      warnings.push(
        `${out} notes fell outside the MIDI range and were dropped`,
      );
    lines.push(
      `${track.name} (${track.instrument}): ${material ? "wrote" : "cleared"} ${where.map((s) => s.label).join(", ")}: ${describe(written, isDrums)}` +
        (warnings.length
          ? ". Note: " + [...new Set(warnings)].slice(0, 3).join("; ")
          : ""),
    );
  }
  next = validate(next);
  return [next, lines.join("\n")];
}

function editNotes(song: Song, a: Record<string, unknown>): [Song, string] {
  const { barTicks, beatTicks } = meterOf(song);
  const name = str(a.track, "track", 48);
  const targets =
    name === "*"
      ? song.tracks
          .map((t, i) => (info(t.instrument).drums ? -1 : i))
          .filter((i) => i >= 0)
      : [findTrack(song, name)];
  if (targets.some((i) => i < 0))
    fail(
      `No track named ${name}. Tracks: ${song.tracks.map((t) => t.name).join(", ")}.`,
    );
  const where = spans(
    song,
    a.bars === undefined && a.sections === undefined
      ? { bars: `1-${song.bars}` }
      : a,
  );
  const inside = (n: Note) =>
    where.some((s) => n.start >= s.start && n.start < s.end);
  const transpose =
    opt(a.transpose, (v) => num(v, "transpose", -24, 24, true)) ?? 0;
  const vel = a.velocity === undefined ? null : obj(a.velocity, "velocity");
  const quantize = opt(a.quantize, (v) => parseDuration(str(v, "quantize")));
  if (quantize !== undefined && Number.isNaN(quantize))
    fail("quantize must be a duration such as s or e.");
  const scale = opt(a.length, (v) => num(v, "length", 0.1, 4));
  if (a.clear !== undefined && typeof a.clear !== "boolean")
    fail("clear must be true or false.");
  const thin = opt(a.thin, (v) => str(v, "thin"));
  if (thin && !["offbeats", "weak", "half"].includes(thin))
    fail("thin must be offbeats, weak or half.");
  const end = song.bars * barTicks;
  let next: Song = { ...song, tracks: [...song.tracks] };
  const changed: string[] = [];
  for (const i of targets) {
    const t = next.tracks[i];
    const drums = !!info(t.instrument).drums;
    let notes = t.notes;
    if (a.clear) notes = notes.filter((n) => !inside(n));
    if (a.thin) {
      notes = notes.filter((n) => {
        if (!inside(n)) return true;
        const pos = n.start % barTicks;
        if (a.thin === "offbeats") return pos % 12 === 0;
        if (a.thin === "weak") return pos % beatTicks === 0;
        return pos % (beatTicks * 2) === 0;
      });
    }
    notes = notes.map((n) => {
      if (!inside(n)) return n;
      let { pitch, start, length, velocity } = n;
      if (transpose && !drums) pitch += transpose;
      if (vel) {
        if (vel.scale !== undefined)
          velocity *= num(vel.scale, "velocity.scale", 0.1, 2);
        if (vel.add !== undefined)
          velocity += num(vel.add, "velocity.add", -100, 100, true);
        if (vel.set !== undefined)
          velocity = num(vel.set, "velocity.set", 1, 127, true);
      }
      if (quantize) start = Math.round(start / quantize) * quantize;
      if (scale) length = Math.round(length * scale);
      start = Math.min(end - 1, start);
      return {
        pitch,
        start,
        length: Math.max(1, Math.min(length, end - start)),
        velocity: clampVelocity(velocity),
      };
    });
    if (notes.some((n) => n.pitch < 0 || n.pitch > 108))
      fail(`Transposing ${t.name} by ${transpose} leaves the MIDI range.`);
    if (a.humanize !== undefined || a.swing !== undefined)
      for (const s of where) {
        const part = notes.filter((n) => n.start >= s.start && n.start < s.end);
        const moved = groove(
          part,
          a,
          t.name + ":" + s.start + ":edit",
          s,
          barTicks,
        );
        notes = [
          ...notes.filter((n) => !(n.start >= s.start && n.start < s.end)),
          ...moved,
        ];
      }
    next.tracks[i] = { ...t, notes: untangle(notes) };
    changed.push(t.name);
  }
  // Moving every pitched track across the whole song moves the key and chords too.
  const whole =
    where.length &&
    where[0].start === 0 &&
    where.at(-1)!.end === end &&
    where.length === 1;
  if (
    transpose &&
    name === "*" &&
    (whole || (a.bars === undefined && a.sections === undefined))
  ) {
    const key = song.key ? parseKey(song.key) : null;
    if (key) {
      const names = [
        "C",
        "C#",
        "D",
        "Eb",
        "E",
        "F",
        "F#",
        "G",
        "Ab",
        "A",
        "Bb",
        "B",
      ];
      next.key = parseKey(
        names[(((key.tonic + transpose) % 12) + 12) % 12] + " " + key.mode,
      )!.name;
    }
    const flats = next.key ? parseKey(next.key)!.flats : false;
    if (next.sections)
      next.sections = next.sections.map((s) =>
        s.chords
          ? { ...s, chords: transposeProgression(s.chords, transpose, flats) }
          : s,
      );
  }
  next = validate(next);
  return [
    next,
    `Edited ${changed.join(", ")} in ${where.map((s) => s.label).join(", ")}${next.key !== song.key ? `; key is now ${next.key}` : ""}.`,
  ];
}

function parseEqArg(raw: unknown, current?: TrackEq): TrackEq | undefined {
  if (raw === null) return undefined;
  const e = obj(raw, "eq");
  const next: TrackEq = { ...(current ?? {}) };
  for (const band of ["low", "mid", "high"] as const) {
    if (e[band] !== undefined) {
      const v = Math.round(num(e[band], `eq.${band}`, -18, 18) * 10) / 10;
      if (v === 0) delete next[band];
      else next[band] = v;
    }
  }
  if (e.lowCut === null) {
    delete next.lowCut;
  } else if (e.lowCut !== undefined) {
    next.lowCut = num(e.lowCut, "eq.lowCut", 20, 1000, true);
  }
  return Object.keys(next).length ? next : undefined;
}

function parseCompressorArg(raw: unknown): TrackCompressor | undefined {
  if (raw === null) return undefined;
  const c = obj(raw, "compressor");
  const out: TrackCompressor = {
    threshold: Math.round(num(c.threshold, "compressor.threshold", -60, 0) * 10) / 10,
    ratio: Math.round(num(c.ratio, "compressor.ratio", 1, 20) * 10) / 10,
  };
  if (c.attack !== undefined)
    out.attack =
      Math.round(num(c.attack, "compressor.attack", 0.001, 0.2) * 1000) / 1000;
  if (c.release !== undefined)
    out.release =
      Math.round(num(c.release, "compressor.release", 0.02, 1) * 1000) / 1000;
  if (c.knee !== undefined)
    out.knee = Math.round(num(c.knee, "compressor.knee", 0, 40) * 10) / 10;
  if (c.makeup !== undefined)
    out.makeup =
      Math.round(num(c.makeup, "compressor.makeup", -12, 24) * 10) / 10;
  return out;
}

function parseAutomationArg(
  raw: unknown,
  current: AutomationLane[] | undefined,
  song: Song,
): { lanes?: AutomationLane[]; summary: string } {
  if (raw === null) return { lanes: undefined, summary: "cleared automation" };
  if (!Array.isArray(raw)) fail("automation must be an array or null.");
  const { barTicks, beatTicks } = meterOf(song);
  const end = song.bars * barTicks;
  const map = new Map<AutomationTarget, AutomationLane>(
    (current ?? []).map((l) => [l.target, l]),
  );
  const touched: string[] = [];
  for (const item of raw as unknown[]) {
    const lane = obj(item, "automation lane");
    const target = str(lane.target, "automation.target") as AutomationTarget;
    if (!(automationTargets as readonly string[]).includes(target))
      fail(
        `automation.target must be one of ${automationTargets.join(", ")}.`,
      );
    if (!Array.isArray(lane.points))
      return fail(`automation.${target}.points must be an array.`);
    const rawPts = lane.points as unknown[];
    if (!rawPts.length) {
      map.delete(target);
      touched.push(`cleared ${target}`);
      continue;
    }
    if (rawPts.length > MAX_AUTOMATION_POINTS)
      fail(
        `automation.${target} has more than ${MAX_AUTOMATION_POINTS} points.`,
      );
    const [lo, hi] = automationBounds(target);
    const dedup = new Map<number, AutomationPoint>();
    for (const rawPt of rawPts) {
      const p = obj(rawPt, `automation.${target} point`);
      let tick = 0;
      if (p.tick !== undefined) {
        tick = num(p.tick, "point.tick", 0, end, true);
      } else if (p.bar !== undefined) {
        const bar = num(p.bar, "point.bar", 1, song.bars + 1, true);
        const beat =
          p.beat !== undefined
            ? num(p.beat, "point.beat", 1, meterOf(song).num + 1)
            : 1;
        tick = Math.round((bar - 1) * barTicks + (beat - 1) * beatTicks);
        if (tick < 0 || tick > end)
          fail(`point bar ${bar} beat ${beat} lies outside the song (0..${end} ticks).`);
      } else {
        fail("Each automation point requires tick or bar.");
      }
      const value =
        target === "cutoff"
          ? Math.round(num(p.value, "point.value", lo, hi))
          : Math.round(num(p.value, "point.value", lo, hi) * 1000) / 1000;
      const curve = opt(p.curve, (v) => str(v, "point.curve")) as
        | AutomationCurve
        | undefined;
      if (curve && !(automationCurves as readonly string[]).includes(curve))
        fail(`point.curve must be one of ${automationCurves.join(", ")}.`);
      dedup.set(tick, { tick, value, ...(curve ? { curve } : {}) });
    }
    const points = [...dedup.values()].sort((a, b) => a.tick - b.tick);
    map.set(target, { target, points });
    touched.push(`${target} (${points.length} pts)`);
  }
  const lanes = [...map.values()];
  return {
    lanes: lanes.length ? lanes : undefined,
    summary: `automation ${touched.join(", ")}`,
  };
}

function mixTool(song: Song, a: Record<string, unknown>): [Song, string] {
  if (!Array.isArray(a.tracks) || !a.tracks.length)
    fail("tracks must be a non-empty array.");
  let tracks = [...song.tracks];
  const lines: string[] = [];
  for (const raw of a.tracks as unknown[]) {
    const m = obj(raw, "track settings");
    const name = str(m.track, "track", 48);
    const i = tracks.findIndex(
      (t) => t.name.toLowerCase() === name.toLowerCase(),
    );
    if (i < 0)
      fail(
        `No track named ${name}. Tracks: ${tracks.map((t) => t.name).join(", ")}.`,
      );
    if (m.remove === true) {
      if (tracks.length < 2) fail("A song keeps at least one track.");
      tracks = tracks.filter((_, j) => j !== i);
      lines.push(`removed ${name}`);
      continue;
    }
    const t: Track = { ...tracks[i] };
    const said: string[] = [];
    if (m.instrument !== undefined) {
      const instrument = str(m.instrument, "instrument");
      if (!(instruments as readonly string[]).includes(instrument))
        fail(
          `Unknown instrument ${instrument}. Available: ${instruments.join(", ")}.`,
        );
      if (
        !!info(instrument).drums !== !!info(t.instrument).drums &&
        t.notes.length
      )
        fail(
          `${t.name} holds ${info(t.instrument).drums ? "drum hits" : "pitched notes"}; rewrite it before switching to ${instrument}.`,
        );
      t.instrument = instrument as Track["instrument"];
      said.push(instrument);
    }
    if (m.role !== undefined) {
      const role = str(m.role, "role") as Role;
      if (!roles.includes(role))
        fail(`role must be one of ${roles.join(", ")}.`);
      t.role = role;
    }
    for (const [k, lo, hi] of [
      ["gain", 0, 1],
      ["pan", -1, 1],
      ["reverb", 0, 1],
      ["delay", 0, 1],
    ] as const)
      if (m[k] !== undefined) {
        t[k] = Math.round(num(m[k], k, lo, hi) * 1000) / 1000;
        said.push(`${k} ${t[k]}`);
      }
    if (m.cutoff === null) {
      delete t.cutoff;
      said.push("no cutoff");
    } else if (m.cutoff !== undefined) {
      t.cutoff = num(m.cutoff, "cutoff", 40, 20000, true);
      said.push(`cutoff ${t.cutoff} Hz`);
    }
    if (m.eq !== undefined) {
      const eq = parseEqArg(m.eq, t.eq);
      if (eq) {
        t.eq = eq;
        const parts = [
          eq.lowCut ? `HPF ${eq.lowCut}Hz` : "",
          eq.low ? `L ${eq.low > 0 ? "+" : ""}${eq.low}dB` : "",
          eq.mid ? `M ${eq.mid > 0 ? "+" : ""}${eq.mid}dB` : "",
          eq.high ? `H ${eq.high > 0 ? "+" : ""}${eq.high}dB` : "",
        ].filter(Boolean);
        said.push(`eq ${parts.join(" ")}`);
      } else {
        delete t.eq;
        said.push("no eq");
      }
    }
    if (m.compressor !== undefined) {
      const comp = parseCompressorArg(m.compressor);
      if (comp) {
        t.compressor = comp;
        said.push(
          `comp ${comp.threshold}dB ${comp.ratio}:1${comp.makeup ? ` +${comp.makeup}dB` : ""}`,
        );
      } else {
        delete t.compressor;
        said.push("no compressor");
      }
    }
    if (m.automation !== undefined) {
      const res = parseAutomationArg(m.automation, t.automation, song);
      if (res.lanes) t.automation = res.lanes;
      else delete t.automation;
      said.push(res.summary);
    }
    for (const k of ["mute", "solo"] as const)
      if (m[k] !== undefined) {
        if (typeof m[k] !== "boolean") fail(`${k} must be true or false.`);
        t[k] = m[k] as boolean;
        said.push(`${k} ${t[k]}`);
      }
    if (m.rename !== undefined) {
      const to = str(m.rename, "rename", 48);
      if (
        tracks.some(
          (o, j) => j !== i && o.name.toLowerCase() === to.toLowerCase(),
        )
      )
        fail(`A track named ${to} already exists.`);
      t.name = to;
      said.push(`renamed to ${to}`);
    }
    tracks[i] = t;
    lines.push(`${name}: ${said.join(", ") || "unchanged"}`);
  }
  return [validate({ ...song, tracks }), lines.join("; ") + "."];
}

function readTool(song: Song, a: Record<string, unknown>): string {
  const { barTicks } = meterOf(song);
  const stepsPerBar = Math.max(1, Math.round(barTicks / 6));
  const names =
    Array.isArray(a.tracks) && a.tracks.length
      ? (a.tracks as unknown[]).map((n) => str(n, "track"))
      : song.tracks.map((t) => t.name);
  const where = spans(song, a);
  const flats = song.key ? !!parseKey(song.key)?.flats : false;
  const out: string[] = [];
  for (const name of names) {
    const i = findTrack(song, name);
    if (i < 0) fail(`No track named ${name}.`);
    const t = song.tracks[i];
    const drums = !!info(t.instrument).drums;
    for (const s of where) {
      const notes = t.notes.filter(
        (n) => n.start >= s.start && n.start < s.end,
      );
      if (!notes.length) {
        out.push(`${t.name} ${s.label}: (empty)`);
        continue;
      }
      if (drums) {
        // Drums read best as 16th-note step grids per voice and bar.
        const voices = new Map<number, string[]>();
        for (let bar = s.start; bar < s.end; bar += barTicks)
          for (const n of notes.filter(
            (n) => n.start >= bar && n.start < bar + barTicks,
          )) {
            const row = voices.get(n.pitch) ?? [];
            const barIdx = Math.floor((bar - s.start) / barTicks);
            const cells = row[barIdx] ?? ".".repeat(stepsPerBar);
            const step = Math.min(
              stepsPerBar - 1,
              Math.round((n.start - bar) / 6),
            );
            row[barIdx] =
              cells.slice(0, step) +
              (n.velocity >= 110 ? "X" : n.velocity < 70 ? "o" : "x") +
              cells.slice(step + 1);
            voices.set(n.pitch, row);
          }
        const label = (p: number) =>
          Object.entries(drumMap).find(([, v]) => v === p)?.[0] ?? String(p);
        out.push(
          `${t.name} ${s.label} (${stepsPerBar} steps per bar):\n` +
            [...voices]
              .map(
                ([p, row]) =>
                  `  ${label(p)}: ` +
                  Array.from(
                    { length: Math.round((s.end - s.start) / barTicks) },
                    (_, b) => row[b] ?? ".".repeat(stepsPerBar),
                  ).join("|"),
              )
              .join("\n"),
        );
      } else
        out.push(
          `${t.name} ${s.label}:\n` +
            formatPhrase(notes, s.start, s.end, flats, barTicks)
              .map((l) => "  " + l)
              .join("\n"),
        );
    }
    const fx: string[] = [];
    if (t.eq) {
      const e = [
        t.eq.lowCut ? `HPF ${t.eq.lowCut}Hz` : "",
        t.eq.low ? `L ${t.eq.low}dB` : "",
        t.eq.mid ? `M ${t.eq.mid}dB` : "",
        t.eq.high ? `H ${t.eq.high}dB` : "",
      ].filter(Boolean);
      if (e.length) fx.push(`EQ(${e.join(" ")})`);
    }
    if (t.compressor)
      fx.push(
        `Comp(${t.compressor.threshold}dB ${t.compressor.ratio}:1${t.compressor.makeup ? ` +${t.compressor.makeup}dB` : ""})`,
      );
    if (t.automation?.length)
      fx.push(
        `Auto(${t.automation.map((l) => `${l.target}:${l.points.length}pts`).join(", ")})`,
      );
    if (fx.length) out.push(`  ${t.name} fx: ${fx.join("; ")}`);
  }
  let text = out.join("\n");
  if (text.length > 9000)
    text =
      text.slice(0, 9000) + "\n… truncated; read fewer tracks or sections.";
  return text;
}

/** Runs one tool call against the working song. Errors become results the model can fix. */
export function execute(
  song: Song,
  name: string,
  args: unknown,
  context: ToolContext,
): ToolResult {
  try {
    const a = args === undefined || args === null ? {} : obj(args, "arguments");
    switch (name) {
      case "set_form": {
        const [next, text] = setForm(song, a);
        return { song: next, text };
      }
      case "write_parts": {
        const [next, text] = writeParts(song, a);
        return { song: next, text };
      }
      case "edit_notes": {
        const [next, text] = editNotes(song, a);
        return { song: next, text };
      }
      case "mix": {
        const [next, text] = mixTool(song, a);
        return { song: next, text };
      }
      case "read":
        return { song, text: readTool(song, a) };
      case "analyze":
        return { song, text: formatReport(analyze(song)) };
      case "consult": {
        const ids = Array.isArray(a.ids)
          ? (a.ids as unknown[]).map((v) => str(v, "id", 80))
          : fail("ids must be an array.");
        return { song, text: consult(context.knowledge, ids) };
      }
      case "finish":
        return {
          song,
          text: "Finished.",
          finish: {
            summary: str(a.summary, "summary", 1200),
            renderWav: a.renderWav === true,
          },
        };
      default:
        return { song, text: `Unknown tool ${name}.`, error: true };
    }
  } catch (e) {
    if (e instanceof ToolError || e instanceof Error)
      return {
        song,
        text: "Error: " + e.message + " Nothing was changed by this call.",
        error: true,
      };
    throw e;
  }
}

export { chordAt, keyOf, parseChord };
