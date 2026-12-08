import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { Song } from "./model.ts";
import { BAR, score, starter, strudelVoice, validate } from "./model.ts";
import {
  formatPhrase,
  noteNumber,
  parseChord,
  parseKey,
  parsePhrase,
  parseProgression,
  voiceChord,
} from "./notation.ts";
import { execute, untangle } from "./tools.ts";
import { analyze } from "./analysis.ts";
import {
  drumMap,
  instrumentInfo,
  instrumentNames,
  renderSample,
} from "./instruments.ts";
import { loadKnowledge } from "./knowledge-files.ts";
import { consult, selectKnowledge, tokens } from "./knowledge.ts";
import { compose, describeProject, system } from "./agent.ts";
import type { ProviderConfig } from "./agent.ts";

const knowledge = loadKnowledge();
const context = { knowledge, original: starter() };
function run(song: Song, name: string, args: unknown) {
  const r = execute(song, name, args, context);
  assert.ok(!r.error, r.text);
  return r.song;
}
function sketch() {
  let s = run(starter(), "set_form", {
    bpm: 90,
    key: "A minor",
    sections: [
      { name: "Verse", bars: 4, chords: "Am | F | C | G", energy: 0.4 },
      { name: "Chorus", bars: 4, chords: "F G | Am | F G | C E7", energy: 0.9 },
    ],
  });
  s = run(s, "mix", { tracks: [{ track: "Lead", remove: true }] });
  return run(s, "write_parts", {
    parts: [
      {
        track: "Keys",
        instrument: "piano",
        role: "chords",
        chords: { rhythm: "sustain" },
      },
      {
        track: "Bass",
        instrument: "bass",
        role: "bass",
        line: { style: "root-fifth", octave: 1 },
      },
      {
        track: "Drums",
        instrument: "drums",
        sections: ["Chorus"],
        drums: {
          pattern: {
            kick: "x.......x.x.....",
            snare: "....x.......x...",
            hat: "x.x.x.x.x.x.x.x.",
          },
          fill: { snare: "........x.x.xxXX" },
        },
        swing: 0.5,
        humanize: 0.3,
      },
      {
        track: "Melody",
        instrument: "lead",
        role: "melody",
        sections: ["Chorus"],
        notes: "A4:e C5 E5:q D5:e C5 B4:q | A4:h. r:q",
      },
    ],
  });
}

test("pitches, keys and chord symbols", () => {
  assert.equal(noteNumber("C4"), 60);
  assert.equal(noteNumber("F#3"), 54);
  assert.equal(noteNumber("Bb-1"), 10);
  assert.equal(noteNumber("B#3"), 60);
  assert.equal(noteNumber("Cb4"), 59);
  assert.ok(Number.isNaN(noteNumber("H2")));
  assert.deepEqual(parseKey("F#m")!.scale, [6, 8, 9, 11, 1, 2, 4]);
  assert.equal(parseKey("d dorian")!.name, "D dorian");
  assert.equal(parseKey("Q major"), null);
  assert.deepEqual(parseChord("Am7")!.tones, [0, 3, 7, 10]);
  assert.equal(parseChord("G/B")!.bass, 11);
  assert.deepEqual(parseChord("F#m7b5")!.tones, [0, 3, 6, 10]);
  assert.equal(parseChord("Cxyz"), null);
});

test("progressions loop and split bars", () => {
  const spans = parseProgression("C . G | Am", 4);
  assert.deepEqual(
    spans.map((s) => [s.start, s.end, s.chord?.symbol]),
    [
      [0, 64, "C"],
      [64, 96, "G"],
      [96, 192, "Am"],
      [192, 256, "C"],
      [256, 288, "G"],
      [288, 384, "Am"],
    ],
  );
  assert.throws(() => parseProgression("C | Hm", 2), /Unknown chord/);
});

test("voicings stay in register and move smoothly", () => {
  const cmaj7 = voiceChord(parseChord("Cmaj7")!, 64);
  assert.deepEqual(cmaj7, [60, 64, 67, 71]);
  let previous = cmaj7,
    travel = 0;
  for (const symbol of ["Am7", "Dm7", "G7", "Cmaj7"]) {
    const next = voiceChord(parseChord(symbol)!, 64, "close", previous);
    assert.ok(
      next.every((p) => p >= 52 && p <= 76),
      symbol + " " + next,
    );
    travel += next.reduce((a, p, i) => a + Math.abs(p - previous[i]), 0);
    previous = next;
  }
  assert.ok(travel <= 24, "voice leading moved " + travel + " semitones");
  // No semitone clusters in close voicings of seventh chords.
  for (const symbol of ["Fmaj7", "Gmaj7", "Bbmaj7", "Am7", "E7"]) {
    const v = voiceChord(parseChord(symbol)!, 64);
    assert.ok(
      v.every((p, i) => i === 0 || p - v[i - 1] > 1),
      symbol + " " + v,
    );
  }
  assert.ok(voiceChord(parseChord("Am7")!, 64, "spread")[0] < 50);
});

test("phrase text round-trips through notes", () => {
  const text = "A4:e C5 E5:q D5:e C5 B4:q | A4:h. r:q | [C4,E4,G4]:w@70";
  const parsed = parsePhrase(text);
  assert.equal(parsed.length, 3 * BAR);
  assert.equal(parsed.notes.length, 10);
  assert.deepEqual(parsed.warnings, []);
  assert.equal(formatPhrase(parsed.notes, 0, parsed.length)[0], text);
  assert.deepEqual(
    parsePhrase("C4:e3 D4 E4 F4:q.").notes.map((n) => n.length),
    [8, 8, 8, 36],
  );
  assert.match(parsePhrase("C4:q | D4").warnings[0], /bar line/);
  assert.throws(() => parsePhrase("C4:z"), /Unreadable/);
  assert.throws(() => parsePhrase("C9"), /outside/);
});

test("write_parts compiles every material into valid editable notes", () => {
  const s = sketch();
  validate(JSON.parse(JSON.stringify(s)));
  const t = (name: string) => s.tracks.find((x) => x.name === name)!;
  // The starter's Bass track is reused; Keys, Drums and Melody are new.
  assert.deepEqual(
    s.tracks.map((x) => x.name),
    ["Bass", "Keys", "Drums", "Melody"],
  );
  // Bass plays chord roots on the downbeats, in the bass register.
  const roots = t("Bass").notes.filter(
    (n) => n.start % BAR === 0 && n.start < 4 * BAR,
  );
  assert.deepEqual(
    roots.map((n) => n.pitch % 12),
    [9, 5, 0, 7],
  );
  assert.ok(t("Bass").notes.every((n) => n.pitch >= 28 && n.pitch <= 52));
  // Drums only in the chorus, fill in its last bar, no same-pitch overlaps after swing.
  assert.ok(t("Drums").notes.every((n) => n.start >= 4 * BAR));
  assert.ok(
    t("Drums").notes.filter(
      (n) => n.pitch === drumMap.snare && n.start >= 7 * BAR,
    ).length >= 5,
  );
  assert.equal(untangle(t("Drums").notes).length, t("Drums").notes.length);
  // The melody phrase loops to fill the chorus.
  assert.equal(t("Melody").notes.length, 14);
  // Every chord tone of the keys belongs to the chord sounding at that time.
  for (const n of t("Keys").notes) {
    const chord = parseProgression(
      n.start < 4 * BAR ? "Am | F | C | G" : "F G | Am | F G | C E7",
      4,
      n.start < 4 * BAR ? 0 : 4 * BAR,
    ).find((c) => c.start <= n.start && n.start < c.end)!.chord!;
    assert.ok(
      chordClassesOf(chord).includes(n.pitch % 12),
      `${n.pitch} in ${chord.symbol}`,
    );
  }
});
const chordClassesOf = (c: { root: number; tones: number[]; bass: number }) => [
  ...c.tones.map((t) => (c.root + t) % 12),
  c.bass,
];

test("form changes move sections with their notes", () => {
  const s = sketch();
  const next = run(s, "set_form", {
    sections: [
      { name: "Chorus", bars: 4 },
      { name: "Verse", bars: 4 },
      { name: "Chorus 2", bars: 8, from: "Chorus" },
    ],
  });
  assert.equal(next.bars, 16);
  assert.deepEqual(
    next.sections!.map((x) => [x.name, x.start, x.chords]),
    [
      ["Chorus", 0, "F G | Am | F G | C E7"],
      ["Verse", 4, "Am | F | C | G"],
      ["Chorus 2", 8, "F G | Am | F G | C E7"],
    ],
  );
  const melody = next.tracks.find((t) => t.name === "Melody")!.notes;
  // Chorus melody now opens the song and loops through the longer Chorus 2.
  assert.equal(melody.filter((n) => n.start < 4 * BAR).length, 14);
  assert.equal(melody.filter((n) => n.start >= 8 * BAR).length, 28);
  assert.equal(
    melody.filter((n) => n.start >= 4 * BAR && n.start < 8 * BAR).length,
    0,
  );
});

test("edits, mixing and errors keep the project valid", () => {
  const s = sketch();
  const up = run(s, "edit_notes", { track: "*", transpose: 2 });
  assert.equal(up.key, "B minor");
  assert.equal(up.sections![0].chords, "Bm | G | D | A");
  assert.deepEqual(
    up.tracks.find((t) => t.name === "Drums")!.notes,
    s.tracks.find((t) => t.name === "Drums")!.notes,
  );
  const mixed = run(s, "mix", {
    tracks: [
      {
        track: "keys",
        instrument: "epiano",
        reverb: 0.3,
        pan: -0.2,
        cutoff: 3000,
      },
      { track: "Melody", rename: "Hook", delay: 0.25 },
    ],
  });
  assert.equal(mixed.tracks[1].instrument, "epiano");
  assert.equal(mixed.tracks[1].reverb, 0.3);
  assert.equal(mixed.tracks[3].name, "Hook");
  for (const [name, args, message] of [
    ["mix", { tracks: [{ track: "Drums", instrument: "piano" }] }, /drum hits/],
    ["write_parts", { parts: [{ track: "New", notes: "C4" }] }, /instrument/],
    [
      "write_parts",
      { parts: [{ track: "Keys", notes: "C4", chords: {} }] },
      /one material/,
    ],
    [
      "write_parts",
      { parts: [{ track: "Drums", drums: { pattern: { cowbel: "x" } } }] },
      /Unknown drum voice/,
    ],
    ["set_form", { key: "H minor" }, /key/],
    ["edit_notes", { track: "Nope", transpose: 1 }, /No track/],
    ["teleport", {}, /Unknown tool/],
  ] as const) {
    const r = execute(s, name, args, context);
    assert.ok(r.error, name);
    assert.match(r.text, message);
    assert.equal(r.song, s);
  }
  const read = execute(
    s,
    "read",
    { tracks: ["Melody", "Drums"], sections: ["Chorus"] },
    context,
  );
  assert.match(read.text, /A4:e C5 E5:q D5:e C5 B4:q \| A4:h\. r:q/);
  assert.match(read.text, /kick: x/);
});

test("analysis flags real problems and leaves clean writing alone", () => {
  const clean = analyze(sketch());
  assert.equal(clean.key.declared, "A minor");
  assert.ok(
    !clean.issues.some((i) => i.level === "warn"),
    JSON.stringify(clean.issues),
  );
  assert.ok(clean.sections[1].energy > clean.sections[0].energy);
  // A held avoid note over every chord and a muddy low cluster.
  let bad = sketch();
  bad = run(bad, "write_parts", {
    parts: [
      {
        track: "Melody",
        sections: ["Verse"],
        notes: "Bb4:h Bb4 | F#4:h F#4 | C#5:h C#5 | G#4:h G#4",
      },
      { track: "Low", instrument: "pad", notes: "[C1,D1,E1]:w" },
    ],
  });
  const codes = analyze(bad).issues.map((i) => i.code);
  for (const code of ["chord-clash", "low-mud", "range"])
    assert.ok(codes.includes(code), code);
});

test("instruments synthesize finite, bounded, audible buffers", () => {
  for (const name of instrumentNames) {
    const pitches = instrumentInfo[name].drums
      ? Object.values(drumMap)
      : [instrumentInfo[name].range[0], 60, instrumentInfo[name].range[1]];
    for (const pitch of pitches) {
      const data = renderSample(name, pitch, 22050);
      if (!data) continue; // graph synth
      let peak = 0;
      for (const v of data) {
        assert.ok(Number.isFinite(v), `${name} ${pitch}`);
        peak = Math.max(peak, Math.abs(v));
      }
      assert.ok(peak > 0.1 && peak <= 1, `${name} ${pitch} peak ${peak}`);
    }
  }
  // Deterministic: the same note renders identically every time.
  assert.deepEqual(
    renderSample("guitar", 52, 22050),
    renderSample("guitar", 52, 22050),
  );
});

test("the Rust host maps all 20 instruments to the same Strudel voices", () => {
  const rust = readFileSync("server/src/render.rs", "utf8");
  const fnBody = /fn strudel_voice[\s\S]*?\n\}/.exec(rust)?.[0] ?? "";
  const arms = [
    ...fnBody.matchAll(
      /((?:"[a-z-]+"\s*\|?\s*)+)=>\s*(?:Some\(\s*r#"([\s\S]*?)"#,?\s*\)|None)/g,
    ),
  ];
  const mapped = new Map<string, string | null>();
  for (const arm of arms)
    for (const name of arm[1].match(/[a-z-]+/g)!)
      mapped.set(name, arm[2] ?? null);
  for (const name of instrumentNames)
    assert.equal(mapped.get(name), strudelVoice[name], name);
  const s = sketch();
  const text = score(s);
  assert.match(text, /\.s\("piano"\)\.release\(0\.25\)/);
  assert.match(text, /s\("bd"\)\.velocity/);
  assert.equal(text.match(/stack\(note/g)!.length, 3);
  assert.equal(text.match(/stack\(s\("/g)!.length, 1);
});

test("knowledge guides are well formed and selected by meaning", () => {
  const ids = new Set(knowledge.map((d) => d.id));
  assert.equal(ids.size, knowledge.length);
  assert.ok(knowledge.length >= 35);
  for (const d of knowledge) {
    for (const r of d.related)
      assert.ok(ids.has(r), `${d.id} relates to unknown ${r}`);
    assert.ok(tokens(d.body) < 1200, d.id + " is too long to preload");
  }
  // Guides may only name instruments the engine has.
  const known = new Set<string>([
    ...instrumentNames,
    "combos",
    "choice",
    "and",
    "settings",
    "palette",
    "for",
    "answer",
    "swap",
    "to",
  ]);
  for (const d of knowledge)
    for (const m of d.body.matchAll(/instrument ([a-z-]+)/g))
      assert.ok(known.has(m[1]), `${d.id}: ${m[1]}`);
  const abstract = selectKnowledge(
    knowledge,
    "비 오는 새벽에 듣기 좋은 음악을 만들어줘.",
    starter(),
  );
  assert.equal(abstract.task, "new");
  assert.ok(abstract.docs.some((d) => d.id === "composition/emotion"));
  assert.ok(abstract.docs.some((d) => d.id === "core/workflow"));
  const specific = selectKnowledge(
    knowledge,
    "132 BPM, F# minor, UK Garage 스타일로 싱코페이션이 강한 베이스와 드럼을 만들어줘.",
    starter(),
  );
  for (const id of ["genre/uk-garage", "rhythm/syncopation", "rhythm/drums"])
    assert.ok(
      specific.docs.some((d) => d.id === id),
      id,
    );
  const fusion = selectKnowledge(
    knowledge,
    "jazz meets drum and bass with a lo-fi intro",
    starter(),
  );
  assert.ok(
    ["genre/jazz", "genre/drum-and-bass", "genre/lofi"].every((id) =>
      fusion.docs.some((d) => d.id === id),
    ),
  );
  for (const s of [abstract, specific, fusion])
    assert.ok(s.docs.reduce((a, d) => a + tokens(d.body), 0) <= 2600);
  // Revisions follow the project's history even when the request names no genre.
  const edit = selectKnowledge(
    knowledge,
    "make the drop hit harder",
    sketch(),
    ["Deep house groove in A minor"],
  );
  assert.equal(edit.task, "edit");
  assert.ok(edit.docs.some((d) => d.id === "core/editing"));
  assert.ok(edit.docs.some((d) => d.id === "genre/house"));
  assert.match(
    consult(knowledge, ["genre/techno", "nope"]),
    /Techno[\s\S]*Unknown ids: nope/,
  );
});

// ------------------------------------------------------------------ agent loop with test responses

type Reply = { calls: [string, unknown][]; text?: string };
function chatProvider(script: Reply[], seen: unknown[]) {
  let turn = 0;
  globalThis.fetch = (async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    seen.push(body);
    const reply = script[Math.min(turn++, script.length - 1)];
    return new Response(
      JSON.stringify({
        choices: [
          {
            finish_reason: "tool_calls",
            message: {
              content: reply.text ?? null,
              tool_calls: reply.calls.map(([name, args], i) => ({
                id: `t${turn}_${i}`,
                type: "function",
                function: { name, arguments: JSON.stringify(args) },
              })),
            },
          },
        ],
        usage: { total_tokens: 1000 },
      }),
      { headers: { "Content-Type": "application/json" } },
    );
  }) as typeof fetch;
}
const config: ProviderConfig = {
  provider: "OpenRouter",
  endpoint: "",
  key: "test",
  model: "test-model",
  limit: 8000,
};

test("agent runs several rounds, gates finish on new warnings and commits the result", async () => {
  const seen: any[] = [];
  chatProvider(
    [
      {
        calls: [
          [
            "set_form",
            {
              bpm: 84,
              key: "A minor",
              sections: [{ name: "A", bars: 4, chords: "Am | F | C | G" }],
            },
          ],
          ["mix", { tracks: [{ track: "Lead", remove: true }] }],
        ],
      },
      {
        calls: [
          [
            "write_parts",
            {
              parts: [
                {
                  track: "Keys",
                  instrument: "epiano",
                  chords: { rhythm: "sustain" },
                },
                { track: "Low", instrument: "pad", notes: "[C2,D2,E2]:w" },
              ],
            },
          ],
          ["finish", { summary: "Rainy sketch" }],
        ],
      },
      {
        calls: [
          ["mix", { tracks: [{ track: "Low", remove: true }] }],
          ["finish", { summary: "Rainy sketch, cleaned" }],
        ],
      },
    ],
    seen,
  );
  const steps: string[] = [];
  const result = await compose(
    config,
    starter(),
    "비 오는 새벽",
    new AbortController().signal,
    null,
    {
      knowledge,
      onProgress: (s) => steps.push(s),
    },
  );
  assert.equal(result.summary, "Rainy sketch, cleaned");
  assert.equal(result.turns, 3);
  assert.equal(result.usage, 3000);
  assert.ok(result.changed);
  assert.deepEqual(
    result.song.tracks.map((t) => t.name),
    ["Keys"],
  );
  assert.ok(
    result.steps.some((s) => s.startsWith("finish → review requested")),
  );
  assert.ok(steps.some((s) => s.startsWith("Planning the form")));
  // The first request carries the static system prompt, tools, selected guides and the catalog.
  const first = seen[0];
  assert.equal(first.messages[0].content, system);
  assert.deepEqual(
    first.tools.map((t: any) => t.function.name),
    [
      "set_form",
      "write_parts",
      "edit_notes",
      "mix",
      "read",
      "analyze",
      "consult",
      "finish",
    ],
  );
  assert.match(
    first.messages[1].content,
    /Guides selected[\s\S]*composition\/emotion/,
  );
  assert.match(first.messages[1].content, /More guides \(load with consult\)/);
  // Later rounds send tool results back with matching ids.
  const toolMessages = seen[1].messages.filter((m: any) => m.role === "tool");
  assert.deepEqual(
    toolMessages.map((m: any) => m.tool_call_id),
    ["t1_0", "t1_1"],
  );
  assert.match(
    seen[2].messages.at(-1).content,
    /Not finished yet[\s\S]*below C3/,
  );
});

test("agent handles plain answers, bad arguments and Anthropic tool use", async () => {
  chatProvider([{ calls: [], text: "That is in A minor." }], []);
  const answer = await compose(
    config,
    sketch(),
    "What key is this?",
    new AbortController().signal,
    null,
    { knowledge },
  );
  assert.equal(answer.changed, false);
  assert.equal(answer.summary, "That is in A minor.");

  let turn = 0;
  const bodies: any[] = [];
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    assert.match(url, /anthropic\.com\/v1\/messages$/);
    bodies.push(JSON.parse(String(init.body)));
    turn++;
    const content =
      turn === 1
        ? [
            {
              type: "tool_use",
              id: "a1",
              name: "set_form",
              input: { bpm: 120 },
            },
          ]
        : [
            { type: "text", text: "Done" },
            {
              type: "tool_use",
              id: "a2",
              name: "finish",
              input: { summary: "Faster" },
            },
          ];
    return new Response(
      JSON.stringify({
        content,
        stop_reason: "tool_use",
        usage: {
          input_tokens: 10,
          output_tokens: 5,
          cache_read_input_tokens: 7,
        },
      }),
    );
  }) as typeof fetch;
  const song = sketch();
  const faster = await compose(
    { ...config, provider: "Anthropic" },
    song,
    "Make it faster",
    new AbortController().signal,
    null,
    { knowledge },
  );
  assert.equal(faster.song.bpm, 120);
  assert.deepEqual(faster.song.tracks, song.tracks);
  assert.equal(faster.usage, 44);
  assert.equal(bodies[0].system[0].cache_control.type, "ephemeral");
  assert.deepEqual(bodies[1].messages.at(-1).content[0], {
    type: "tool_result",
    tool_use_id: "a1",
    content: "Form set: 120 BPM.",
  });

  // Arguments cut off by the output limit come back as an error the model can retry.
  turn = 0;
  globalThis.fetch = (async () => {
    turn++;
    const tool_calls =
      turn === 1
        ? [
            {
              id: "x",
              type: "function",
              function: {
                name: "write_parts",
                arguments: '{"parts":[{"track":"Keys"',
              },
            },
          ]
        : [
            {
              id: "y",
              type: "function",
              function: { name: "finish", arguments: '{"summary":"ok"}' },
            },
          ];
    return new Response(
      JSON.stringify({
        choices: [
          {
            finish_reason: turn === 1 ? "length" : "tool_calls",
            message: { tool_calls },
          },
        ],
      }),
    );
  }) as typeof fetch;
  const retried = await compose(
    config,
    song,
    "Change keys",
    new AbortController().signal,
    null,
    { knowledge },
  );
  assert.ok(retried.steps[0].includes("invalid arguments"));
  assert.equal(retried.changed, false);
});

test("agent works over the ChatGPT plan Responses stream", async () => {
  const inputs: any[] = [];
  let turn = 0;
  const session = {
    account: "test",
    disconnect: async () => {},
    request: async (_op: string, _signal: AbortSignal, body?: any) => {
      inputs.push(structuredClone(body));
      turn++;
      const output =
        turn === 1
          ? [
              { type: "reasoning", id: "r1" },
              {
                type: "function_call",
                id: "fc1",
                call_id: "c1",
                name: "set_form",
                arguments: '{"bpm":100}',
                namespace: "daisic",
              },
            ]
          : [
              {
                type: "function_call",
                id: "fc2",
                call_id: "c2",
                name: "finish",
                arguments: '{"summary":"Tempo 100"}',
              },
            ];
      return new Response(
        "data: " +
          JSON.stringify({
            type: "response.completed",
            response: {
              status: "completed",
              output,
              usage: { total_tokens: 50 },
            },
          }) +
          "\n\n",
        {
          headers: { "Content-Type": "text/event-stream" },
        },
      );
    },
  };
  const result = await compose(
    { ...config, provider: "ChatGPT plan", key: "" },
    sketch(),
    "tempo 100",
    new AbortController().signal,
    session,
    { knowledge },
  );
  assert.equal(result.song.bpm, 100);
  assert.equal(result.usage, 100);
  assert.equal(inputs[0].store, false);
  assert.equal(inputs[0].tools[0].type, "namespace");
  // Calls are echoed without server item ids; reasoning items are dropped.
  assert.deepEqual(inputs[1].input.slice(1), [
    {
      type: "function_call",
      call_id: "c1",
      name: "set_form",
      arguments: '{"bpm":100}',
      namespace: "daisic",
    },
    {
      type: "function_call_output",
      call_id: "c1",
      output: "Form set: 100 BPM.",
    },
  ]);
});

test("project summaries stay compact and show small projects' notes", () => {
  const text = describeProject(sketch());
  assert.match(
    text,
    /Sections: Verse bars 1-4 chords "Am \| F \| C \| G" energy 0.4/,
  );
  assert.match(text, /Melody \(lead, melody; gain 0.28\)/);
  assert.ok(tokens(text) < 1500);
});

test("slash bass lines stay stepwise, swing+humanize compose, and invalid enums fail", () => {
  assert.deepEqual(parseChord("G7b5")!.tones, [0, 4, 6, 10]);
  assert.deepEqual(parseChord("Cmaj9#11")!.tones, [0, 4, 7, 11, 14, 18]);
  let s = run(starter(), "set_form", {
    bpm: 100,
    key: "F major",
    sections: [{ name: "A", bars: 3, chords: "F | F/E | Dm" }],
  });
  s = run(s, "write_parts", {
    parts: [
      {
        track: "Bass",
        instrument: "bass",
        role: "bass",
        line: { pattern: "1---------------", octave: 1 },
      },
      {
        track: "Drums",
        instrument: "drums",
        drums: { pattern: { hat: "x.x.x.x.x.x.x.x." } },
        swing: 0.5,
        humanize: 0.8,
      },
    ],
  });
  const bassPitches = s.tracks
    .find((t) => t.name === "Bass")!
    .notes.map((n) => n.pitch);
  assert.deepEqual(bassPitches, [29, 28, 38]); // F1 -> E1 -> D2 (stepwise F -> E)
  const swungOnly = run(s, "write_parts", {
    parts: [
      {
        track: "Drums",
        drums: { pattern: { hat: "x.x.x.x.x.x.x.x." } },
        swing: 0.5,
      },
    ],
  });
  const hatsH = s.tracks.find((t) => t.name === "Drums")!.notes;
  const hatsS = swungOnly.tracks.find((t) => t.name === "Drums")!.notes;
  // Swung offbeat notes (odd indices) also get humanized velocities.
  assert.ok(
    hatsH.some((n, i) => i % 2 === 1 && n.velocity !== hatsS[i].velocity),
  );
  for (const [name, args, pattern] of [
    [
      "write_parts",
      { parts: [{ track: "Bass", mode: "append", notes: "C2:w" }] },
      /mode must be/,
    ],
    [
      "write_parts",
      { parts: [{ track: "Bass", loop: "yes", notes: "C2:w" }] },
      /loop must be/,
    ],
    [
      "write_parts",
      { parts: [{ track: "Bass", swing: 0.5, swingUnit: "q", notes: "C2:w" }] },
      /swingUnit/,
    ],
    [
      "write_parts",
      { parts: [{ track: "Lead", arp: { style: "zigzag" } }] },
      /arp\.style/,
    ],
    ["edit_notes", { track: "Bass", thin: "all" }, /thin must be/],
    ["edit_notes", { track: "Bass", clear: "yes" }, /clear must be/],
  ] as const) {
    const r = execute(s, name, args, context);
    assert.ok(r.error, name);
    assert.match(r.text, pattern);
    assert.equal(r.song, s);
  }
});

test("tools support non-4/4 meters, per-track EQ, compressor and automation", () => {
  let waltz = run(starter(), "set_form", {
    name: "Waltz",
    bpm: 112,
    meter: "3/4",
    key: "D minor",
    sections: [{ name: "A", bars: 4, chords: "Dm | Gm | A7 | Dm" }],
  });
  assert.equal(waltz.meter, "3/4");
  waltz = run(waltz, "write_parts", {
    parts: [
      {
        track: "Piano",
        instrument: "piano",
        role: "chords",
        chords: { rhythm: "sustain" },
      },
      {
        track: "Bass",
        instrument: "bass",
        role: "bass",
        line: { pattern: "1-----------", octave: 2 },
      },
      {
        track: "Drums",
        instrument: "drums",
        role: "drums",
        drums: { pattern: { kick: "x...........", hat: "x...x...x..." } },
      },
    ],
  });
  const piano = waltz.tracks.find((t) => t.name === "Piano")!;
  assert.ok(piano.notes.every((n) => n.start + n.length <= 4 * 72));
  assert.equal(piano.notes[0].length, 72);
  const drums = waltz.tracks.find((t) => t.name === "Drums")!;
  assert.equal(drums.notes.filter((n) => n.pitch === 36).length, 4);
  assert.equal(drums.notes.filter((n) => n.pitch === 42).length, 12);

  waltz = run(waltz, "mix", {
    tracks: [
      {
        track: "Piano",
        eq: { low: -2, mid: 1.5, high: 3, lowCut: 90 },
        compressor: { threshold: -18, ratio: 3.5, makeup: 2 },
        automation: [
          {
            target: "cutoff",
            points: [
              { bar: 1, beat: 1, value: 600, curve: "exponential" },
              { bar: 5, beat: 1, value: 5000 },
            ],
          },
          {
            target: "gain",
            points: [
              { tick: 0, value: 0.2 },
              { tick: 288, value: 0.55 },
            ],
          },
        ],
      },
    ],
  });
  const mixedPiano = waltz.tracks.find((t) => t.name === "Piano")!;
  assert.deepEqual(mixedPiano.eq, { low: -2, mid: 1.5, high: 3, lowCut: 90 });
  assert.equal(mixedPiano.compressor?.threshold, -18);
  assert.equal(mixedPiano.automation?.length, 2);
  assert.equal(mixedPiano.automation?.[0].points[1].tick, 288);

  const summary = describeProject(waltz);
  assert.match(summary, /3\/4/);
  assert.match(summary, /eq HPF 90Hz/);
  assert.match(summary, /comp -18dB 3\.5:1/);
  assert.match(summary, /auto cutoff/);

  const readOut = execute(waltz, "read", { track: "Drums", bars: "1-2" }, context);
  assert.ok(!readOut.error, readOut.text);
  assert.match(readOut.text, /12 steps per bar/);
  assert.match(readOut.text, /Piano fx: EQ\(/);

  const report = analyze(waltz);
  assert.ok(report.peak > 0);

  // Clear EQ, compressor and cutoff automation cleanly.
  waltz = run(waltz, "mix", {
    tracks: [
      {
        track: "Piano",
        eq: null,
        compressor: null,
        automation: [{ target: "cutoff", points: [] }],
      },
    ],
  });
  const cleared = waltz.tracks.find((t) => t.name === "Piano")!;
  assert.equal(cleared.eq, undefined);
  assert.equal(cleared.compressor, undefined);
  assert.equal(cleared.automation?.length, 1);

  // 6/8 compound meter works cleanly too.
  const compound = run(starter(), "set_form", {
    bpm: 108,
    meter: "6/8",
    sections: [{ name: "A", bars: 2, chords: "Am | F" }],
  });
  const compoundWritten = run(compound, "write_parts", {
    parts: [
      {
        track: "Keys",
        instrument: "epiano",
        chords: { rhythm: "sustain" },
      },
    ],
  });
  assert.equal(
    compoundWritten.tracks.find((t) => t.name === "Keys")!.notes[0].length,
    72,
  );
});