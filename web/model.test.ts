import test from "node:test";
import assert from "node:assert/strict";
import type { Song } from "./model.ts";
import {
  validate,
  starter,
  score,
  migrate,
  audible,
  parseMeter,
  meterOf,
  songDuration,
  sampleAutomation,
  parsePitch,
  pitchName,
  formatPosition,
  parsePosition,
  formatLength,
  parseLength,
} from "./model.ts";
import { wav } from "./audio.ts";
test("portable project roundtrip and bounded tools", () => {
  const s = starter();
  assert.deepEqual(validate(JSON.parse(JSON.stringify(s))), s);
  assert.throws(() => validate({ ...s, bpm: 999 }));
  assert.throws(() => validate({ ...s, key: "secret" }));
  assert.throws(() => validate({ ...s, meter: "5/3" }));
  assert.throws(() => validate({ ...s, meter: "16/2" }));
  const bad = structuredClone(s);
  bad.tracks[0].notes[0].pitch = 109;
  assert.throws(() => validate(bad));
  bad.tracks[0].notes[0] = { pitch: 60, start: 190, length: 4, velocity: 90 };
  assert.throws(() => validate(bad), /past the end/);
  bad.tracks[0].notes[0] = { pitch: 60, start: 0, length: 4, velocity: 0 };
  assert.throws(() => validate(bad));
  assert.throws(() =>
    validate({
      ...bad,
      tracks: [{ ...bad.tracks[0], notes: [], mute: "yes" }],
    }),
  );
  // EQ, compressor and automation validation.
  const rich: Song = {
    ...s,
    meter: "3/4",
    tracks: [
      {
        ...s.tracks[0],
        reverb: 0.3,
        delay: 0.2,
        eq: { low: 3, mid: -2, high: 4, lowCut: 100 },
        compressor: {
          threshold: -18,
          ratio: 4,
          attack: 0.005,
          release: 0.12,
          knee: 6,
          makeup: 3,
        },
        automation: [
          {
            target: "cutoff",
            points: [
              { tick: 0, value: 400, curve: "exponential" },
              { tick: 144, value: 4000 },
            ],
          },
          {
            target: "gain",
            points: [
              { tick: 0, value: 0.2 },
              { tick: 72, value: 0.8, curve: "step" },
            ],
          },
        ],
        notes: [
          { pitch: 60, start: 0, length: 24, velocity: 100 },
          { pitch: 64, start: 72, length: 24, velocity: 100 },
        ],
      },
    ],
  };
  assert.deepEqual(validate(JSON.parse(JSON.stringify(rich))), rich);
  assert.throws(() =>
    validate({
      ...rich,
      tracks: [{ ...rich.tracks[0], eq: { low: 25 } }],
    }),
  );
  assert.throws(() =>
    validate({
      ...rich,
      tracks: [
        { ...rich.tracks[0], compressor: { threshold: -10, ratio: 30 } },
      ],
    }),
  );
  assert.throws(
    () =>
      validate({
        ...rich,
        tracks: [
          {
            ...rich.tracks[0],
            automation: [
              {
                target: "gain",
                points: [
                  { tick: 72, value: 0.5 },
                  { tick: 24, value: 0.2 },
                ],
              },
            ],
          },
        ],
      }),
    /ordered by tick/,
  );
  assert.throws(
    () =>
      validate({
        ...rich,
        tracks: [
          {
            ...rich.tracks[0],
            automation: [
              { target: "cutoff", points: [{ tick: 150, value: 1000 }] },
            ],
          },
        ],
      }),
    /past the end/,
  );
  assert.throws(
    () =>
      validate({
        ...rich,
        tracks: [
          {
            ...rich.tracks[0],
            automation: [
              { target: "pan", points: [{ tick: 0, value: 0 }] },
              { target: "pan", points: [{ tick: 24, value: 0.5 }] },
            ],
          },
        ],
      }),
    /duplicate automation/,
  );
});
test("meters and automation sampling compute exact durations and curves", () => {
  assert.deepEqual(parseMeter("3/4"), {
    num: 3,
    den: 4,
    beatTicks: 24,
    barTicks: 72,
    label: "3/4",
  });
  assert.deepEqual(parseMeter("6/8"), {
    num: 6,
    den: 8,
    beatTicks: 12,
    barTicks: 72,
    label: "6/8",
  });
  assert.deepEqual(parseMeter("7/8"), {
    num: 7,
    den: 8,
    beatTicks: 12,
    barTicks: 84,
    label: "7/8",
  });
  assert.equal(parseMeter("4/3"), null);
  assert.equal(parseMeter("9/2"), null);
  assert.equal(meterOf(undefined).label, "4/4");
  assert.equal(songDuration({ bpm: 120, bars: 4, meter: "3/4" }), 6);
  assert.equal(songDuration({ bpm: 120, bars: 2, meter: "7/8" }), 3.5);
  const lane = {
    target: "cutoff" as const,
    points: [
      { tick: 0, value: 400, curve: "exponential" as const },
      { tick: 48, value: 1600, curve: "step" as const },
      { tick: 96, value: 800, curve: "linear" as const },
      { tick: 144, value: 1200 },
    ],
  };
  assert.equal(sampleAutomation(lane, 0), 400);
  assert.ok(Math.abs(sampleAutomation(lane, 24) - 800) < 1e-6);
  assert.equal(sampleAutomation(lane, 72), 1600);
  assert.equal(sampleAutomation(lane, 120), 1000);
  assert.equal(sampleAutomation(lane, 200), 1200);
});
test("version 1 lanes become timed notes", () => {
  const song = migrate({
    name: "Old",
    bpm: 100,
    bars: 1,
    tracks: [{ name: "A", instrument: "sine", gain: 0.5, notes: [60, -1, 64] }],
  });
  assert.deepEqual(song.tracks[0].notes, [
    { pitch: 60, start: 0, length: 32, velocity: 127 },
    { pitch: 64, start: 64, length: 32, velocity: 127 },
  ]);
  assert.throws(() =>
    migrate({ name: "x", bpm: 100, bars: 1, tracks: [{ notes: [] }] }),
  );
});
test("dense legacy lanes preserve all 128 notes inside one bar", () => {
  const pitches = Array.from({ length: 128 }, (_, i) => 50 + (i % 12));
  const song = migrate({
    name: "Dense",
    bars: 1,
    bpm: 120,
    tracks: [{ name: "Lead", instrument: "sine", gain: 1, notes: pitches }],
  });
  assert.deepEqual(
    song.tracks[0].notes.map((n) => n.pitch),
    pitches,
  );
  assert.ok(
    song.tracks[0].notes.every((n) => n.length > 0 && n.start + n.length <= 96),
  );
});
test("WAV interleaves signed little endian stereo samples", async () => {
  const bytes = new DataView(
    await wav({
      numberOfChannels: 2,
      getChannelData: (c) => Float32Array.of(c ? 1 : -1, 0),
      sampleRate: 44100,
    }).arrayBuffer(),
  );
  assert.equal(bytes.getUint16(22, true), 2);
  assert.equal(bytes.getUint32(40, true), 8);
  assert.equal(bytes.getInt16(44, true), -32767);
  assert.equal(bytes.getInt16(46, true), 32767);
});
test("score matches the Rust host and honours mute, solo, meters, drums and FX", () => {
  const song: Song = {
    name: "Fixture",
    bpm: 90,
    bars: 2,
    tracks: [
      {
        name: "A",
        instrument: "sine",
        gain: 0.2,
        pan: -0.5,
        cutoff: 1800,
        notes: [
          { pitch: 60, start: 0, length: 48, velocity: 100 },
          { pitch: 64, start: 96, length: 12, velocity: 127 },
        ],
      },
      {
        name: "B",
        instrument: "square",
        gain: 0.3,
        mute: true,
        notes: [{ pitch: 40, start: 0, length: 24, velocity: 90 }],
      },
    ],
  };
  assert.equal(
    score(validate(song)),
    'setcps(90/240)\nstack(\n  stack(note(60).velocity(100/127).compress(0/192,48/192), note(64).velocity(127/127).compress(96/192,108/192)).s("sine").gain(0.2).pan(0.25).slow(2).lpf(1800)\n)',
  );
  song.tracks[1].solo = true;
  assert.deepEqual(
    audible(song).map((t) => t.name),
    [],
  );
  song.tracks[1].mute = false;
  assert.deepEqual(
    audible(song).map((t) => t.name),
    ["B"],
  );
  song.tracks[1].mute = true;
  song.tracks[1].solo = false;
  song.tracks[0].mute = true;
  assert.equal(score(song), "setcps(90/240)\nsilence");

  // Non-4/4 meter, drums, FX and automation all emit Strudel chains.
  const full: Song = {
    name: "Full",
    bpm: 120,
    bars: 2,
    meter: "3/4",
    tracks: [
      {
        name: "Lead",
        instrument: "lead",
        gain: 0.35,
        reverb: 0.25,
        delay: 0.2,
        eq: { low: -3, mid: 2, high: 1.5, lowCut: 120 },
        compressor: {
          threshold: -18,
          ratio: 4,
          attack: 0.005,
          release: 0.12,
          knee: 6,
          makeup: 3,
        },
        automation: [
          {
            target: "cutoff",
            points: [
              { tick: 0, value: 400, curve: "exponential" },
              { tick: 144, value: 4000 },
            ],
          },
        ],
        notes: [{ pitch: 64, start: 0, length: 24, velocity: 100 }],
      },
      {
        name: "Drums",
        instrument: "drum-machine",
        gain: 0.7,
        notes: [
          { pitch: 36, start: 0, length: 12, velocity: 110 },
          { pitch: 38, start: 24, length: 12, velocity: 100 },
        ],
      },
    ],
  };
  const text = score(validate(full));
  assert.ok(text.startsWith("setcps(120/180)\nconst auto="));
  assert.ok(text.includes('.lpf(auto([[0,400,1],[144,4000,0]],72,144))'));
  assert.ok(text.includes(".hpf(120)"));
  assert.ok(text.includes(".room(0.25)"));
  assert.ok(text.includes(".delay(0.2).delaytime(0.375).delayfeedback(0.38)"));
  assert.ok(
    text.includes('.compressor("-18:4:6:0.005:0.12").postgain(1.4125)'),
  );
  assert.ok(text.includes('s("bd").bank("RolandTR808").velocity(110/127)'));
});
test("positions, lengths and pitch names roundtrip", () => {
  assert.equal(formatPosition(0), "1.1.0");
  assert.equal(formatPosition(96 + 24 + 6), "2.2.6");
  assert.equal(parsePosition("2.2.6"), 126);
  assert.equal(formatPosition(72 + 24 + 6, "3/4"), "2.2.6");
  assert.equal(parsePosition("2.2.6", "3/4"), 102);
  assert.ok(Number.isNaN(parsePosition("1.4.0", "3/4")));
  assert.equal(formatPosition(72 + 12 + 3, "6/8"), "2.2.3");
  assert.equal(parsePosition("2.2.3", "6/8"), 87);
  assert.equal(formatLength(30), "30 ticks");
  assert.equal(parseLength(formatLength(30)), 30);
  for (const invalid of ["2..", "1.5.0", "2.1.-1", "1.1.24"])
    assert.ok(Number.isNaN(parsePosition(invalid)));
  assert.equal(parsePitch("Bb4"), 70);
  assert.equal(parseLength("1.6"), 30);
  assert.equal(parseLength("2"), 48);
  assert.equal(pitchName(61), "C♯4");
  assert.equal(parsePitch("C#4"), 61);
  assert.equal(parsePitch("a3"), 57);
  assert.equal(parsePitch("72"), 72);
  assert.ok(Number.isNaN(parsePitch("H2")));
});
