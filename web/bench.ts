/**
 * Music generation benchmark.
 *
 *   node web/bench.ts            Fixture mode: scripted tool calls (written by
 *                                hand, standing in for a capable model) run
 *                                through the real agent loop, tools, analysis
 *                                and knowledge selection. No network, no LLM.
 *   node web/bench.ts --live     Live mode: sends the same requests to a real
 *                                provider (DAISIC_BENCH_PROVIDER, _KEY, _MODEL,
 *                                optional _ENDPOINT and _LIMIT). Add --legacy to
 *                                also run the previous single-call replace_song
 *                                approach for an A/B comparison.
 *
 * Fixture numbers measure the harness (structure, validity, intent checks,
 * token footprint), not a model's musical talent. Only live runs say anything
 * about a model, and only listening says whether it sounds good.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import type { Song } from "./model.ts";
import { BAR, TICKS, starter, validate } from "./model.ts";
import type { ProviderConfig, Composition } from "./agent.ts";
import { compose, providers } from "./agent.ts";
import { analyze, formatReport } from "./analysis.ts";
import { loadKnowledge } from "./knowledge-files.ts";
import { drumMap, info } from "./instruments.ts";
import { tokens } from "./knowledge.ts";

const knowledge = loadKnowledge();
type Call = [string, unknown];
interface Case {
  id: string;
  kind: string;
  prompt: string;
  /** Starting project: starter, or the result of another case. */
  from?: string;
  script: Call[][];
  check: (song: Song, before: Song) => [string, boolean][];
}

const drumsOf = (s: Song) => s.tracks.find((t) => info(t.instrument).drums);
const track = (s: Song, name: string) =>
  s.tracks.find((t) => t.name.toLowerCase() === name.toLowerCase());
const section = (s: Song, name: string) =>
  s.sections?.find((x) => x.name === name);
const inSection = (
  s: Song,
  name: string,
  notes = s.tracks.flatMap((t) => t.notes),
) => {
  const sec = section(s, name)!;
  return notes.filter(
    (n) => n.start >= sec.start * BAR && n.start < (sec.start + sec.bars) * BAR,
  );
};
const energy = (s: Song, name: string) =>
  analyze(s).sections.find((x) => x.name === name)?.energy ?? 0;
const seconds = (s: Song) => (s.bars * 240) / s.bpm;

const popForm = {
  name: "Window Seat",
  bpm: 112,
  key: "C major",
  sections: [
    { name: "Intro", bars: 4, chords: "C | G | Am | F", energy: 0.3 },
    { name: "Verse", bars: 8, chords: "C | G | Am | F", energy: 0.45 },
    { name: "Pre", bars: 4, chords: "Dm7 | Em7 | F | G", energy: 0.65 },
    {
      name: "Chorus",
      bars: 8,
      chords: "F | G | Em7 | Am | F | G | C | C",
      energy: 0.9,
    },
    { name: "Bridge", bars: 8, chords: "Am | F | C | G", energy: 0.4 },
    {
      name: "Chorus 2",
      bars: 8,
      chords: "F | G | Em7 | Am | F | G | C | C",
      energy: 1,
    },
  ],
};
const popParts = [
  {
    track: "Drums",
    instrument: "drum-machine",
    sections: ["Verse", "Pre", "Chorus", "Chorus 2"],
    drums: {
      pattern: {
        kick: "x.......x.x.....",
        snare: "....x.......x...",
        hat: "x.x.x.x.x.x.x.x.",
      },
      fill: { snare: "........x.x.xxXX", kick: "x..............." },
      fillEvery: 4,
    },
    humanize: 0.1,
  },
  {
    track: "Drums",
    sections: ["Chorus", "Chorus 2"],
    mode: "layer",
    drums: {
      pattern: { "open-hat": "..x...x...x...x.", clap: "....x.......x..." },
    },
  },
  {
    track: "Drums",
    sections: ["Bridge"],
    drums: { pattern: { kick: "x.........x.....", rim: "....x.......x..." } },
  },
  {
    track: "Bass",
    instrument: "bass",
    role: "bass",
    sections: ["Verse", "Pre", "Bridge"],
    line: { pattern: "1-----1-5-----8-", octave: 1 },
  },
  {
    track: "Bass",
    sections: ["Chorus", "Chorus 2"],
    line: { style: "pulse", octave: 1 },
  },
  {
    track: "Keys",
    instrument: "piano",
    role: "chords",
    chords: { rhythm: "sustain", octave: 4 },
  },
  {
    track: "Keys",
    sections: ["Chorus", "Chorus 2"],
    chords: { rhythm: "syncopated", octave: 4 },
  },
  {
    track: "Pad",
    instrument: "pad",
    role: "pad",
    sections: ["Pre", "Chorus", "Bridge", "Chorus 2"],
    chords: { rhythm: "sustain", voicing: "open", octave: 4 },
  },
  {
    track: "Lead",
    instrument: "lead",
    role: "melody",
    sections: ["Verse"],
    notes:
      "r:e E4 G4 A4 G4:q E4:e D4 | C4:h r:h | r:e E4 G4 A4 C5:q B4:e A4 | G4:h. r:q",
  },
  {
    track: "Lead",
    sections: ["Pre"],
    notes: "F4:q A4 C5 A4 | G4:q B4 D5 B4 | A4:q C5 F5:e E5 D5 C5 | D5:h G4:h",
  },
  {
    track: "Lead",
    sections: ["Chorus", "Chorus 2"],
    notes:
      "r:e C5 D5 E5:q. D5:e C5:q | D5:e E5 D5 B4:h r:e | r:e C5 D5 E5:q. G5:e E5:q | A4:h. r:q | r:e A4 C5 D5:q C5:e A4 G4:q | G4:e B4 D5 G5:h r:e | E5:q. D5:e C5:q D5 | C5:h. r:q",
  },
  {
    track: "Arp",
    instrument: "pluck",
    role: "arp",
    sections: ["Chorus 2"],
    arp: { style: "updown", rate: "s", octaves: 2, octave: 5 },
  },
];
const popMix = {
  tracks: [
    { track: "Drums", gain: 0.7 },
    { track: "Bass", gain: 0.55 },
    { track: "Keys", gain: 0.4, pan: -0.2, reverb: 0.2 },
    { track: "Pad", gain: 0.25, pan: 0.2, cutoff: 2500, reverb: 0.5 },
    { track: "Lead", gain: 0.35, reverb: 0.25, delay: 0.15 },
    { track: "Arp", gain: 0.22, pan: 0.4, delay: 0.2 },
  ],
};

const cases: Case[] = [
  {
    id: "melody",
    kind: "simple melody",
    prompt: "Write a gentle 8-bar piano melody in D major.",
    script: [
      [
        [
          "set_form",
          {
            name: "Gentle",
            bpm: 76,
            key: "D major",
            sections: [
              {
                name: "Theme",
                bars: 8,
                chords: "D | Bm | G | A | D | Bm | Em7 A7 | D",
                energy: 0.3,
              },
            ],
          },
        ],
        [
          "write_parts",
          {
            parts: [
              {
                track: "Melody",
                instrument: "piano",
                role: "melody",
                notes:
                  "F#4:q A4 B4:e A4 F#4:q | D4:h. r:q | G4:q B4 D5:e C#5 B4:q | A4:h. r:q | F#4:q A4 B4:e A4 F#4:q | D5:h B4:q r | G4:e F#4 E4:q A4:e G4 E4:q | D4:w",
                humanize: 0.2,
              },
              {
                track: "Left hand",
                instrument: "piano",
                role: "chords",
                chords: { rhythm: "half", voicing: "spread", octave: 3 },
                velocity: 62,
                humanize: 0.2,
              },
            ],
          },
        ],
        [
          "mix",
          {
            tracks: [
              { track: "Lead", remove: true },
              { track: "Melody", gain: 0.5, reverb: 0.3 },
              { track: "Left hand", gain: 0.4, reverb: 0.3 },
            ],
          },
        ],
      ],
      [
        [
          "finish",
          { summary: "An 8-bar D major piano theme with a spread left hand." },
        ],
      ],
    ],
    check: (s) => [
      ["key D major", s.key === "D major"],
      ["8 bars", s.bars === 8],
      [
        "melody in key ≥ 90%",
        (analyze(s).tracks.find((t) => t.name === "Melody")?.inKey ?? 0) >= 0.9,
      ],
      ["piano only", s.tracks.every((t) => t.instrument === "piano")],
    ],
  },
  {
    id: "chords",
    kind: "chord progression",
    prompt: "Give me a neo-soul chord progression on electric piano, 8 bars.",
    script: [
      [
        [
          "set_form",
          {
            name: "Neo",
            bpm: 78,
            key: "Eb major",
            sections: [
              {
                name: "Loop",
                bars: 8,
                chords:
                  "Abmaj9 | Gm7 | Fm9 | Bb13 | Abmaj9 | Gm7 C7b9 | Fm9 | Bb7sus4 Bb7",
                energy: 0.4,
              },
            ],
          },
        ],
        [
          "write_parts",
          {
            parts: [
              {
                track: "Keys",
                instrument: "epiano",
                role: "chords",
                chords: {
                  rhythm: "x-----x---x-----",
                  voicing: "close",
                  octave: 4,
                },
                swing: 0.35,
                humanize: 0.3,
              },
              {
                track: "Bass",
                instrument: "bass",
                role: "bass",
                line: { pattern: "1-------1-.5-.8-", octave: 1 },
                swing: 0.35,
              },
            ],
          },
        ],
        [
          "mix",
          {
            tracks: [
              { track: "Lead", remove: true },
              { track: "Keys", gain: 0.45, reverb: 0.3 },
            ],
          },
        ],
      ],
      [
        [
          "finish",
          {
            summary:
              "Eight bars of Eb neo-soul changes on electric piano with a bass.",
          },
        ],
      ],
    ],
    check: (s) => {
      const keys = track(s, "Keys")!;
      const chords = new Map<number, number>();
      for (const n of keys.notes)
        chords.set(n.start, (chords.get(n.start) ?? 0) + 1);
      return [
        ["epiano chords", keys.instrument === "epiano"],
        ["≥4-note voicings", Math.max(...chords.values()) >= 4],
        ["extended chords", /9|13/.test(s.sections![0].chords!)],
      ];
    },
  },
  {
    id: "garage",
    kind: "genre, specific request",
    prompt:
      "132 BPM, F# minor, UK Garage 스타일로 싱코페이션이 강한 베이스와 드럼을 만들어줘.",
    script: [
      [
        [
          "set_form",
          {
            name: "Two Step",
            bpm: 132,
            key: "F# minor",
            sections: [
              {
                name: "Intro",
                bars: 4,
                chords: "F#m9 | Bm7 | Dmaj7 | C#7",
                energy: 0.4,
              },
              {
                name: "Groove",
                bars: 16,
                chords: "F#m9 | Bm7 | Dmaj7 | C#7",
                energy: 0.8,
              },
            ],
          },
        ],
        [
          "write_parts",
          {
            parts: [
              {
                track: "Drums",
                instrument: "drum-machine",
                role: "drums",
                sections: ["Groove"],
                drums: {
                  pattern: {
                    kick: "x.........x.....|x.......x.x.....",
                    snare: "....x.......x...",
                    hat: "..x...x.x.x...x.",
                    shaker: "xoxoxoxoxoxoxoxo",
                    rim: ".......o......o.",
                  },
                  fill: { snare: "....x...x.x.x.XX" },
                  fillEvery: 8,
                },
                swing: 0.55,
              },
              {
                track: "Drums",
                sections: ["Intro"],
                drums: {
                  pattern: {
                    hat: "..x...x.x.x...x.",
                    shaker: "xoxoxoxoxoxoxoxo",
                  },
                },
                swing: 0.55,
              },
              {
                track: "Bass",
                instrument: "sub-bass",
                role: "bass",
                sections: ["Groove"],
                line: {
                  pattern: "1..1..1...1.5.8.|1-.1..1.-.8.1.5.",
                  octave: 1,
                  gate: 0.8,
                },
                swing: 0.55,
              },
              {
                track: "Stabs",
                instrument: "organ",
                role: "chords",
                chords: {
                  rhythm: "...x..x.....x...",
                  voicing: "close",
                  octave: 4,
                },
                swing: 0.55,
              },
            ],
          },
        ],
        [
          "mix",
          {
            tracks: [
              { track: "Lead", remove: true },
              { track: "Drums", gain: 0.72 },
              { track: "Bass", gain: 0.6 },
              { track: "Stabs", gain: 0.3, pan: 0.2, reverb: 0.2 },
            ],
          },
        ],
      ],
      [
        [
          "finish",
          {
            summary:
              "132 BPM F# minor 2-step: skippy swung drums, syncopated sub bass, organ stabs.",
          },
        ],
      ],
    ],
    check: (s) => {
      const bass = track(s, "Bass")!;
      const offbeat =
        bass.notes.filter((n) => n.start % TICKS !== 0).length /
        bass.notes.length;
      const sixteenths = drumsOf(s)!.notes.filter(
        (n) => n.pitch === drumMap.shaker,
      );
      return [
        ["132 BPM", s.bpm === 132],
        ["F# minor", s.key === "F# minor"],
        ["bass and drums", !!bass && !!drumsOf(s)],
        ["bass syncopation ≥ 40% off the beat", offbeat >= 0.4],
        ["swung 16ths", sixteenths.some((n) => n.start % 6 !== 0)],
      ];
    },
  },
  {
    id: "rain",
    kind: "abstract mood",
    prompt: "비 오는 새벽에 듣기 좋은 음악을 만들어줘.",
    script: [
      [
        [
          "set_form",
          {
            name: "Rain at Dawn",
            bpm: 74,
            key: "D dorian",
            sections: [
              {
                name: "Emerge",
                bars: 8,
                chords: "Dm9 | Em7 | Fmaj7 | Em7",
                energy: 0.2,
              },
              {
                name: "Drift",
                bars: 16,
                chords: "Dm9 | Em7 | Fmaj7 | Cmaj7",
                energy: 0.45,
              },
              {
                name: "Glow",
                bars: 8,
                chords: "Bbmaj7 | Fmaj7 | Gm9 | A7sus4 A7",
                energy: 0.55,
              },
              {
                name: "Fade",
                bars: 8,
                chords: "Dm9 | Em7 | Fmaj7 | Dm9",
                energy: 0.15,
              },
            ],
          },
        ],
        [
          "write_parts",
          {
            parts: [
              {
                track: "Pad",
                instrument: "pad",
                role: "pad",
                chords: { rhythm: "sustain", voicing: "open", octave: 4 },
                velocity: 60,
              },
              {
                track: "Keys",
                instrument: "epiano",
                role: "chords",
                sections: ["Drift", "Glow"],
                chords: {
                  rhythm: "x-------..x-----",
                  voicing: "close",
                  octave: 4,
                },
                velocity: 66,
                humanize: 0.4,
              },
              {
                track: "Drops",
                instrument: "bell",
                role: "fx",
                sections: ["Emerge", "Drift", "Fade"],
                notes:
                  "r:q A5:s r:e. r:h | r:e. E6:s r:q r:h | r:h. D6:s r:e. | r:q. F5:s r:s r:h",
                velocity: 52,
              },
              {
                track: "Drums",
                instrument: "drums",
                role: "drums",
                sections: ["Drift", "Glow"],
                drums: {
                  pattern: {
                    kick: "x.......x.x.....",
                    rim: "....x.......x...",
                    hat: "x.xox.xox.xox.xo",
                  },
                },
                velocity: 72,
                swing: 0.45,
                humanize: 0.35,
              },
              {
                track: "Bass",
                instrument: "bass",
                role: "bass",
                sections: ["Drift", "Glow"],
                line: { style: "root", octave: 1 },
                velocity: 80,
              },
              {
                track: "Melody",
                instrument: "mallet",
                role: "melody",
                sections: ["Glow"],
                notes:
                  "r:e F5 E5 D5 C5:q A4 | r:h r:e A4 C5 D5 | E5:q. D5:e C5:q A4 | D5:w",
              },
            ],
          },
        ],
        [
          "mix",
          {
            tracks: [
              { track: "Lead", remove: true },
              { track: "Pad", gain: 0.28, cutoff: 1800, reverb: 0.6 },
              { track: "Keys", gain: 0.36, cutoff: 3200, reverb: 0.35 },
              {
                track: "Drops",
                gain: 0.18,
                pan: 0.35,
                reverb: 0.6,
                delay: 0.35,
              },
              { track: "Drums", gain: 0.5, reverb: 0.15 },
              { track: "Bass", gain: 0.5 },
              {
                track: "Melody",
                gain: 0.32,
                pan: -0.15,
                reverb: 0.35,
                delay: 0.2,
              },
            ],
          },
        ],
      ],
      [
        [
          "finish",
          {
            summary:
              "새벽 빗소리 같은 74 BPM 도리안 곡: 잔잔한 패드와 빗방울 같은 벨, 중반에 부드러운 스윙 드럼.",
          },
        ],
      ],
    ],
    check: (s) => [
      ["calm tempo ≤ 95", s.bpm <= 95],
      ["≥ 3 sections", (s.sections?.length ?? 0) >= 3],
      [
        "soft instruments",
        s.tracks.some((t) =>
          ["pad", "epiano", "piano", "bell"].includes(t.instrument),
        ),
      ],
      ["space (reverb)", s.tracks.some((t) => (t.reverb ?? 0) >= 0.4)],
      ["quiet start", energy(s, "Emerge") < energy(s, "Drift")],
    ],
  },
  {
    id: "pop",
    kind: "multi-section song",
    prompt: "An upbeat pop song with verse, pre-chorus, chorus and bridge.",
    script: [
      [
        ["set_form", popForm],
        ["write_parts", { parts: popParts }],
        ["mix", popMix],
      ],
      [["analyze", {}]],
      [
        [
          "finish",
          {
            summary:
              "A 40-bar C major pop song with a lifting pre-chorus and a final chorus arp.",
          },
        ],
      ],
    ],
    check: (s) => [
      ["≥ 4 sections", (s.sections?.length ?? 0) >= 4],
      ["≥ 32 bars", s.bars >= 32],
      [
        "chorus louder than verse (measured)",
        energy(s, "Chorus") > energy(s, "Verse"),
      ],
      [
        "melody climax in chorus",
        Math.max(
          ...inSection(s, "Chorus", track(s, "Lead")!.notes).map(
            (n) => n.pitch,
          ),
        ) >=
          Math.max(
            ...inSection(s, "Verse", track(s, "Lead")!.notes).map(
              (n) => n.pitch,
            ),
          ),
      ],
    ],
  },
  {
    id: "edit-bridge",
    kind: "partial edit",
    from: "pop",
    prompt: "Make the bridge sparser and quieter.",
    script: [
      [["read", { sections: ["Bridge"] }]],
      [
        [
          "edit_notes",
          {
            track: "Keys",
            sections: ["Bridge"],
            thin: "half",
            velocity: { scale: 0.75 },
          },
        ],
        ["edit_notes", { track: "Drums", sections: ["Bridge"], clear: true }],
        [
          "edit_notes",
          { track: "Bass", sections: ["Bridge"], velocity: { scale: 0.8 } },
        ],
        [
          "finish",
          {
            summary:
              "The bridge now drops the drums, thins the piano and plays softer.",
          },
        ],
      ],
    ],
    check: (s, before) => {
      const others = (x: Song) =>
        x.tracks.map((t) =>
          t.notes.filter((n) => !inSection(x, "Bridge", [n]).length),
        );
      return [
        [
          "other sections untouched",
          JSON.stringify(others(s)) === JSON.stringify(others(before)),
        ],
        [
          "bridge has fewer notes",
          inSection(s, "Bridge").length < inSection(before, "Bridge").length,
        ],
        ["bridge energy lower", energy(s, "Bridge") < energy(before, "Bridge")],
      ];
    },
  },
  {
    id: "to-house",
    kind: "genre change",
    from: "pop",
    prompt: "Turn this into a house track.",
    script: [
      [
        ["set_form", { bpm: 124 }],
        [
          "write_parts",
          {
            parts: [
              {
                track: "Drums",
                sections: ["Verse", "Pre", "Chorus", "Bridge", "Chorus 2"],
                drums: {
                  pattern: {
                    kick: "x...x...x...x...",
                    clap: "....x.......x...",
                    "open-hat": "..x...x...x...x.",
                    hat: "xoxoxoxoxoxoxoxo",
                  },
                  fill: { clap: "....x...x.x.xxXX", kick: "x...x...x......." },
                  fillEvery: 8,
                },
                swing: 0.2,
              },
              {
                track: "Bass",
                instrument: "synth-bass",
                sections: ["Verse", "Pre", "Chorus", "Bridge", "Chorus 2"],
                line: { pattern: "..1-..1-..1-..18", octave: 1, gate: 0.7 },
                swing: 0.2,
              },
              {
                track: "Keys",
                instrument: "organ",
                sections: ["Chorus", "Chorus 2"],
                chords: { rhythm: "offbeat", octave: 4 },
                swing: 0.2,
              },
            ],
          },
        ],
        [
          "mix",
          {
            tracks: [
              { track: "Drums", gain: 0.75 },
              { track: "Bass", gain: 0.5 },
              { track: "Keys", gain: 0.3, reverb: 0.25 },
            ],
          },
        ],
      ],
      [
        [
          "finish",
          {
            summary:
              "Now a 124 BPM house track: four-on-the-floor, offbeat synth bass and organ stabs; melody and form kept.",
          },
        ],
      ],
    ],
    check: (s, before) => {
      const kicks = drumsOf(s)!.notes.filter(
        (n) => n.pitch === 36 && inSection(s, "Chorus", [n]).length,
      );
      return [
        ["house tempo", s.bpm >= 118 && s.bpm <= 128],
        [
          "four-on-the-floor",
          kicks.filter((n) => n.start % TICKS === 0).length >= 28,
        ],
        [
          "melody kept",
          JSON.stringify(track(s, "Lead")) ===
            JSON.stringify(track(before, "Lead")),
        ],
      ];
    },
  },
  {
    id: "swap",
    kind: "instrument swap",
    from: "pop",
    prompt: "Swap the lead to an electric piano.",
    script: [
      [
        ["mix", { tracks: [{ track: "Lead", instrument: "epiano" }] }],
        [
          "finish",
          { summary: "The lead now plays on electric piano; notes unchanged." },
        ],
      ],
    ],
    check: (s, before) => [
      ["lead is epiano", track(s, "Lead")!.instrument === "epiano"],
      [
        "notes identical",
        JSON.stringify(s.tracks.map((t) => t.notes)) ===
          JSON.stringify(before.tracks.map((t) => t.notes)),
      ],
    ],
  },
  {
    id: "arrange",
    kind: "arrangement improvement",
    from: "flat",
    prompt: "Improve the arrangement; it feels flat.",
    script: [
      [["analyze", {}]],
      [
        [
          "set_form",
          {
            sections: [
              { name: "A", bars: 8, energy: 0.3 },
              { name: "B", bars: 8, energy: 0.6 },
              { name: "C", bars: 8, energy: 0.9 },
              { name: "D", bars: 8, energy: 0.3 },
            ],
          },
        ],
        ["edit_notes", { track: "Drums", sections: ["A", "D"], clear: true }],
        ["edit_notes", { track: "Lead", sections: ["A"], clear: true }],
        [
          "write_parts",
          {
            parts: [
              {
                track: "Drums",
                sections: ["C"],
                mode: "layer",
                drums: {
                  pattern: {
                    "open-hat": "..x...x...x...x.",
                    crash: "x...............................",
                  },
                },
              },
              {
                track: "Counter",
                instrument: "strings",
                role: "counter",
                sections: ["C"],
                notes: "E5:w | D5:w | C5:w | B4:h. r:q",
              },
              {
                track: "Bass",
                sections: ["A"],
                line: { style: "root", octave: 1 },
                velocity: 70,
              },
            ],
          },
        ],
        [
          "finish",
          {
            summary:
              "Layers now enter gradually, the C section peaks with strings and open hats, and the ending thins out.",
          },
        ],
      ],
    ],
    check: (s, before) => {
      const range = (x: Song) => {
        const e = analyze(x).sections.map((y) => y.energy);
        return Math.max(...e) - Math.min(...e);
      };
      return [
        ["wider energy range", range(s) > range(before) + 0.1],
        [
          "no-layering finding gone",
          !analyze(s).issues.some((i) => i.code === "no-layering"),
        ],
      ];
    },
  },
  {
    id: "mix",
    kind: "mix improvement",
    from: "hot",
    prompt: "The mix is too loud and muddy, fix it.",
    script: [
      [["analyze", {}]],
      [
        [
          "mix",
          {
            tracks: [
              { track: "Drums", gain: 0.7 },
              { track: "Bass", gain: 0.55 },
              { track: "Keys", gain: 0.38, pan: -0.2, reverb: 0.2 },
              { track: "Pad", gain: 0.25, pan: 0.2, cutoff: 2200, reverb: 0.5 },
              { track: "Lead", gain: 0.35, reverb: 0.2, delay: 0.15 },
              { track: "Arp", gain: 0.2, pan: 0.4 },
            ],
          },
        ],
        [
          "finish",
          {
            summary:
              "Gains brought down to a balanced level, pad filtered and panned, space added.",
          },
        ],
      ],
    ],
    check: (s, before) => [
      ["lower estimated peak", analyze(s).peak < analyze(before).peak],
      [
        "level warning gone",
        !analyze(s).issues.some((i) => i.code === "level"),
      ],
      [
        "parts panned apart",
        new Set(s.tracks.map((t) => t.pan ?? 0)).size >= 3,
      ],
    ],
  },
  {
    id: "long",
    kind: "long piece",
    prompt:
      "A three-minute cinematic piece that grows from quiet piano to a full orchestral climax.",
    script: [
      [
        [
          "set_form",
          {
            name: "Ascent",
            bpm: 84,
            key: "D minor",
            sections: [
              {
                name: "Prologue",
                bars: 8,
                chords: "Dm | Bb | F | C",
                energy: 0.15,
              },
              {
                name: "Theme",
                bars: 16,
                chords: "Dm | Bb | F | C | Gm | Bb | A7sus4 | A7",
                energy: 0.35,
              },
              {
                name: "Rise",
                bars: 16,
                chords: "Dm | Bb | F | C | Gm | Eb | Bb | A",
                energy: 0.6,
              },
              {
                name: "Climax",
                bars: 16,
                chords: "Bb | C | Dm | F | Gm | Bb | A | A",
                energy: 1,
              },
              {
                name: "Epilogue",
                bars: 8,
                chords: "Dm | Bb | Gm | Dm",
                energy: 0.2,
              },
            ],
          },
        ],
        [
          "write_parts",
          {
            parts: [
              {
                track: "Piano",
                instrument: "piano",
                role: "chords",
                chords: { rhythm: "sustain", voicing: "spread", octave: 4 },
                velocity: 64,
                humanize: 0.3,
              },
              {
                track: "Theme",
                instrument: "piano",
                role: "melody",
                sections: ["Theme", "Epilogue"],
                notes:
                  "A4:q D5 E5:e F5 E5:q | D5:h. r:q | F4:q Bb4 C5:e D5 C5:q | A4:h. r:q",
                humanize: 0.2,
              },
              {
                track: "Ostinato",
                instrument: "strings",
                role: "arp",
                sections: ["Rise", "Climax"],
                line: { pattern: "1.1.1.1.5.5.5.5.", octave: 2 },
              },
              {
                track: "Strings",
                instrument: "strings",
                role: "pad",
                sections: ["Rise", "Climax"],
                chords: { rhythm: "sustain", voicing: "open", octave: 4 },
              },
              {
                track: "Horns",
                instrument: "brass",
                role: "melody",
                sections: ["Climax"],
                notes:
                  "A4:q D5 E5:e F5 E5:q | D5:h. r:q | F5:q Bb5 C6:e D6 C6:q | A5:h. r:q",
              },
              {
                track: "Bells",
                instrument: "bell",
                role: "fx",
                sections: ["Climax"],
                notes: "D6:h A5 | F6:h C6 | D6:h A5 | E6:w",
              },
              {
                track: "Drums",
                instrument: "drums",
                role: "percussion",
                sections: ["Climax"],
                drums: {
                  pattern: {
                    "tom-floor": "x..x..x.x..x..x.",
                    kick: "x.......x.......",
                    crash:
                      "x...............................................................",
                  },
                },
              },
            ],
          },
        ],
        [
          "mix",
          {
            tracks: [
              { track: "Lead", remove: true },
              { track: "Bass", remove: true },
              { track: "Piano", gain: 0.45, reverb: 0.35 },
              { track: "Theme", gain: 0.45, reverb: 0.35 },
              { track: "Ostinato", gain: 0.25, pan: -0.3, reverb: 0.3 },
              { track: "Strings", gain: 0.28, pan: 0.3, reverb: 0.55 },
              { track: "Horns", gain: 0.3, reverb: 0.45 },
              { track: "Bells", gain: 0.15, pan: 0.4, reverb: 0.6 },
              { track: "Drums", gain: 0.6, reverb: 0.2 },
            ],
          },
        ],
      ],
      [["finish", { summary: "A 64-bar D minor cinematic arc." }]],
      [
        // Response to the finish gate: horns down an octave, bells on chord tones.
        ["edit_notes", { track: "Horns", transpose: -12 }],
        [
          "write_parts",
          {
            parts: [
              {
                track: "Bells",
                sections: ["Climax"],
                notes:
                  "D6:h F6 | E6:h C6 | D6:h A5 | C6:w | D6:h Bb5 | F6:h D6 | E6:h C#6 | A5:w",
              },
            ],
          },
        ],
        [
          "finish",
          {
            summary:
              "A 64-bar D minor cinematic arc from solo piano to strings, horns and toms, ending quietly.",
          },
        ],
      ],
    ],
    check: (s) => [
      ["≥ 2.5 minutes", seconds(s) >= 150],
      ["no warnings left", !analyze(s).issues.some((i) => i.level === "warn")],
      ["≥ 5 sections", (s.sections?.length ?? 0) >= 5],
      [
        "climax is the peak",
        energy(s, "Climax") >=
          Math.max(...analyze(s).sections.map((x) => x.energy)),
      ],
      [
        "orchestral palette",
        ["strings", "brass"].every((i) =>
          s.tracks.some((t) => t.instrument === i),
        ),
      ],
    ],
  },
];

/** Projects that cases start from besides the starter. */
function fixtureStart(id: string, results: Map<string, Song>): Song {
  if (id === "flat") {
    // Every part plays in every section with the same velocity: a flat loop.
    const pop = results.get("pop")!;
    const loop = {
      ...pop,
      sections: [
        { name: "Loop", start: 0, bars: 32, chords: "C | G | Am | F" },
      ],
      bars: 32,
    };
    return validate({
      ...loop,
      tracks: pop.tracks
        .filter((t) => ["Drums", "Bass", "Keys", "Lead"].includes(t.name))
        .map((t) => {
          const bar = t.notes.filter(
            (n) => n.start >= 4 * BAR && n.start < 8 * BAR,
          );
          const notes = Array.from({ length: 8 }, (_, k) =>
            bar.map((n) => ({ ...n, start: n.start - 4 * BAR + k * 4 * BAR })),
          ).flat();
          return { ...t, notes };
        }),
    });
  }
  if (id === "hot") {
    const pop = results.get("pop")!;
    return {
      ...pop,
      tracks: pop.tracks.map(({ cutoff: _, ...t }) => ({
        ...t,
        gain: 1,
        pan: 0,
        reverb: 0,
        delay: 0,
      })),
    };
  }
  return results.get(id)!;
}

function scripted(script: Call[][]) {
  let turn = 0;
  globalThis.fetch = (async () => {
    const calls = script[Math.min(turn++, script.length - 1)];
    return new Response(
      JSON.stringify({
        choices: [
          {
            finish_reason: "tool_calls",
            message: {
              content: null,
              tool_calls: calls.map(([name, args], i) => ({
                id: `c${turn}_${i}`,
                type: "function",
                function: { name, arguments: JSON.stringify(args) },
              })),
            },
          },
        ],
      }),
    );
  }) as typeof fetch;
}

/** The previous approach: one replace_song call with the whole song as JSON. */
function legacyFootprint(song: Song) {
  const json = JSON.stringify(song);
  const fits =
    song.bars <= 16 &&
    song.tracks.length <= 12 &&
    song.tracks.every(
      (t) =>
        t.notes.length <= 256 &&
        ["sine", "triangle", "sawtooth", "square"].includes(t.instrument),
    );
  return { outputTokens: tokens(json), fits };
}

interface Row {
  id: string;
  kind: string;
  ok: boolean;
  checks: string;
  turns: number;
  calls: number;
  ms: number;
  bars: number;
  tracks: number;
  notes: number;
  warn: number;
  info: number;
  energyRange: number;
  inputTokens: number;
  outputTokens: number;
  usage?: number;
  legacyOutputTokens: number;
  legacyFits: boolean;
}

function metrics(c: Case, result: Composition, before: Song, ms: number): Row {
  const s = result.song;
  const report = analyze(s);
  const checks = c.check(s, before);
  const e = report.sections.map((x) => x.energy);
  const legacy = legacyFootprint(s);
  return {
    id: c.id,
    kind: c.kind,
    ok: checks.every(([, v]) => v),
    checks: checks.map(([k, v]) => (v ? "✓ " : "✗ ") + k).join("; "),
    turns: result.turns,
    calls: result.steps.length,
    ms,
    bars: s.bars,
    tracks: s.tracks.length,
    notes: s.tracks.reduce((a, t) => a + t.notes.length, 0),
    warn: report.issues.filter((i) => i.level === "warn").length,
    info: report.issues.filter((i) => i.level === "info").length,
    energyRange: Math.round((Math.max(...e) - Math.min(...e)) * 100) / 100,
    inputTokens: Math.round(result.sent / 4),
    outputTokens: Math.round(result.received / 4),
    usage: result.usage,
    legacyOutputTokens: legacy.outputTokens,
    legacyFits: legacy.fits,
  };
}

async function runFixtures() {
  const results = new Map<string, Song>();
  const rows: Row[] = [];
  for (const c of cases) {
    const before = c.from ? fixtureStart(c.from, results) : starter();
    scripted(c.script);
    const t0 = performance.now();
    const result = await compose(
      {
        provider: "OpenRouter",
        endpoint: "",
        key: "fixture",
        model: "fixture",
        limit: 8000,
      },
      before,
      c.prompt,
      new AbortController().signal,
      null,
      { knowledge, history: c.from ? ["An upbeat pop song"] : [] },
    );
    const row = metrics(c, result, before, Math.round(performance.now() - t0));
    if (process.argv.includes("--verbose"))
      console.log(
        `\n## ${c.id}\n${result.steps.join("\n")}\n${formatReport(analyze(result.song))}`,
      );
    rows.push(row);
    results.set(c.id, result.song);
  }
  return rows;
}

async function runLive(legacy: boolean) {
  const provider = process.env.DAISIC_BENCH_PROVIDER as keyof typeof providers;
  if (!provider || !(provider in providers) || provider === "ChatGPT plan")
    throw Error(
      "Set DAISIC_BENCH_PROVIDER to OpenRouter, Anthropic, OpenAI, Gemini or Compatible.",
    );
  const config: ProviderConfig = {
    provider,
    endpoint: process.env.DAISIC_BENCH_ENDPOINT ?? "",
    key: process.env.DAISIC_BENCH_KEY ?? "",
    model: process.env.DAISIC_BENCH_MODEL ?? "",
    limit: Number(process.env.DAISIC_BENCH_LIMIT ?? 8000),
  };
  const results = new Map<string, Song>();
  const rows: (Row & { mode: string; error?: string })[] = [];
  for (const c of cases) {
    const before = c.from
      ? c.from === "flat" || c.from === "hot"
        ? results.has("pop")
          ? fixtureStart(c.from, results)
          : null
        : (results.get(c.from) ?? null)
      : starter();
    if (!before) continue;
    for (const mode of legacy ? ["agent", "legacy"] : ["agent"]) {
      const t0 = performance.now();
      try {
        const result =
          mode === "agent"
            ? await compose(
                config,
                before,
                c.prompt,
                AbortSignal.timeout(600000),
                null,
                { knowledge },
              )
            : await legacyCompose(config, before, c.prompt);
        const row = {
          ...metrics(c, result, before, Math.round(performance.now() - t0)),
          mode,
        };
        rows.push(row);
        if (mode === "agent") results.set(c.id, result.song);
        console.log(mode, c.id, row.ok ? "ok" : "checks failed", row.checks);
      } catch (e) {
        rows.push({
          id: c.id,
          kind: c.kind,
          mode,
          error: (e as Error).message,
        } as Row & { mode: string; error: string });
        console.log(mode, c.id, "error", (e as Error).message);
      }
    }
  }
  return rows;
}

/** The pre-agent request: one forced replace_song call returning the full arrangement JSON. */
async function legacyCompose(
  config: ProviderConfig,
  song: Song,
  prompt: string,
): Promise<Composition> {
  const legacySchema = JSON.parse(
    JSON.stringify((await import("./model.ts")).schema),
  );
  legacySchema.properties.bars.maximum = 16;
  legacySchema.properties.tracks.maxItems = 12;
  const t = legacySchema.properties.tracks.items;
  t.properties.instrument.enum = ["sine", "triangle", "sawtooth", "square"];
  t.properties.notes.maxItems = 256;
  for (const k of ["reverb", "delay", "role"]) delete t.properties[k];
  delete legacySchema.properties.key;
  delete legacySchema.properties.sections;
  const system =
    "Arrange a coherent piece in 4/4. Plan a harmonic arc, contrast registers, leave rests, balance voices. Use replace_song exactly once. Time is counted in ticks: 24 per beat, 96 per bar, and every note must end by bars × 96. Each note has a MIDI pitch, a start tick, a length in ticks and a velocity from 1 to 127; overlapping notes in one track form chords. A sixteenth note is 6 ticks, an eighth 12, a quarter 24. Pan runs from -1 (left) to 1 (right). Keep mute and solo as they are unless asked. Preserve unaffected parts when editing. Set renderWav true only when the user requests an audio file.";
  const { sections: _s, key: _k, ...plain } = song;
  const body = {
    model: config.model,
    messages: [
      { role: "system", content: system },
      {
        role: "user",
        content: JSON.stringify({ song: plain, request: prompt }),
      },
    ],
    tools: [
      {
        type: "function",
        function: {
          name: "replace_song",
          description: "Install the finished arrangement",
          parameters: legacySchema,
        },
      },
    ],
    tool_choice: { type: "function", function: { name: "replace_song" } },
    max_tokens: Number(config.limit),
  };
  const base =
    config.provider === "Compatible"
      ? config.endpoint.replace(/\/$/, "")
      : providers[config.provider];
  const res = await fetch(base + "/chat/completions", {
    method: "POST",
    headers: {
      Authorization: "Bearer " + config.key,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
  if (!res.ok)
    throw Error("HTTP " + res.status + " " + (await res.text()).slice(0, 200));
  const data = await res.json();
  const call = data.choices?.[0]?.message?.tool_calls?.[0];
  if (!call) throw Error("No tool call");
  const { renderWav: _r, ...result } = JSON.parse(call.function.arguments);
  return {
    song: validate(result),
    changed: true,
    renderWav: false,
    summary: "",
    usage: data.usage?.total_tokens,
    turns: 1,
    steps: ["replace_song"],
    knowledge: [],
    sent: JSON.stringify(body).length,
    received: call.function.arguments.length,
  };
}

const live = process.argv.includes("--live");
const rows = live
  ? await runLive(process.argv.includes("--legacy"))
  : await runFixtures();
console.log(
  live
    ? "Live provider run"
    : "Fixture run (scripted tool calls, no model inference)",
);
console.table(
  rows.map((r) => ({
    case: r.id,
    kind: r.kind,
    pass: r.ok ? "yes" : "NO",
    rounds: r.turns,
    calls: r.calls,
    ms: r.ms,
    bars: r.bars,
    tracks: r.tracks,
    notes: r.notes,
    warn: r.warn,
    info: r.info,
    "energy range": r.energyRange,
    "in tok≈": r.inputTokens,
    "out tok≈": r.outputTokens,
    "legacy out tok≈": r.legacyOutputTokens,
    "legacy fits": r.legacyFits ? "yes" : "no",
  })),
);
for (const r of rows) if (!r.ok) console.log("✗", r.id, r.checks);
mkdirSync("build", { recursive: true });
const file = `build/bench-${live ? "live" : "fixture"}.json`;
writeFileSync(file, JSON.stringify(rows, null, 2));
console.log(
  "Saved " +
    file +
    ". Token counts marked ≈ are character estimates (4 characters per token); live runs also record provider usage.",
);
if (!live && rows.some((r) => !r.ok)) process.exitCode = 1;
