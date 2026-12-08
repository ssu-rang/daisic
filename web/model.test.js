import test from "node:test";
import assert from "node:assert/strict";
import {
  validate,
  starter,
  score,
  migrate,
  audible,
  parsePitch,
  pitchName,
  formatPosition,
  parsePosition,
  formatLength,
  parseLength,
} from "./model.js";
import { wav } from "./audio.js";
test("portable project roundtrip and bounded tools", () => {
  const s = starter();
  assert.deepEqual(validate(JSON.parse(JSON.stringify(s))), s);
  assert.throws(() => validate({ ...s, bpm: 999 }));
  assert.throws(() => validate({ ...s, key: "secret" }));
  const bad = structuredClone(s);
  bad.tracks[0].notes[0].pitch = 109;
  assert.throws(() => validate(bad));
  bad.tracks[0].notes[0] = { pitch: 60, start: 190, length: 4, velocity: 90 };
  assert.throws(() => validate(bad), /past the end/);
  bad.tracks[0].notes[0] = { pitch: 60, start: 0, length: 4, velocity: 0 };
  assert.throws(() => validate(bad));
  bad.tracks[0].notes = [];
  bad.tracks[0].mute = "yes";
  assert.throws(() => validate(bad));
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
test("WAV interleaves signed little endian stereo samples", async () => {
  const bytes = new DataView(
    await wav({
      numberOfChannels: 2,
      getChannelData: (c) => (c ? [1, 0] : [-1, 0]),
      sampleRate: 44100,
    }).arrayBuffer(),
  );
  assert.equal(bytes.getUint16(22, true), 2);
  assert.equal(bytes.getUint32(40, true), 8);
  assert.equal(bytes.getInt16(44, true), -32767);
  assert.equal(bytes.getInt16(46, true), 32767);
});
test("score matches the Rust host and honours mute and solo", () => {
  const song = {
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
});
test("positions, lengths and pitch names roundtrip", () => {
  assert.equal(formatPosition(0), "1.1.0");
  assert.equal(formatPosition(96 + 24 + 6), "2.2.6");
  assert.equal(parsePosition("2.2.6"), 126);
  assert.equal(formatLength(30), "1.6");
  assert.equal(parseLength("1.6"), 30);
  assert.equal(parseLength("2"), 48);
  assert.equal(pitchName(61), "C♯4");
  assert.equal(parsePitch("C#4"), 61);
  assert.equal(parsePitch("a3"), 57);
  assert.equal(parsePitch("72"), 72);
  assert.ok(Number.isNaN(parsePitch("H2")));
});
