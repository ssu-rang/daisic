/**
 * Daisic's built-in instruments. Everything is synthesized in code: graph
 * synths run on Web Audio nodes, and acoustic-style instruments and drum kits
 * are rendered once per pitch into buffers by the deterministic generators
 * below. No samples are downloaded, so the studio works offline and live
 * playback and WAV export use the same sounds.
 */

export type Wave = "sine" | "triangle" | "sawtooth" | "square";

export interface InstrumentInfo {
  /** Comfortable playing range as MIDI numbers. */
  range: [number, number];
  /** Suggested track gain. */
  gain: number;
  /** Oscillator used when the native Strudel/Rustel score approximates this sound. */
  wave: Wave | null;
  /** Seconds a note keeps sounding after it ends. */
  release: number;
  drums?: boolean;
  description: string;
}

const table = {
  sine: {
    range: [24, 108],
    gain: 0.4,
    wave: "sine",
    release: 0,
    description:
      "Bare sine oscillator. Sub layers, test tones, soft simple leads.",
  },
  triangle: {
    range: [24, 108],
    gain: 0.35,
    wave: "triangle",
    release: 0,
    description:
      "Bare triangle oscillator. Soft chiptune or flute-like simple lines.",
  },
  sawtooth: {
    range: [24, 96],
    gain: 0.22,
    wave: "sawtooth",
    release: 0,
    description: "Bare sawtooth oscillator; buzzy, use cutoff to tame.",
  },
  square: {
    range: [24, 96],
    gain: 0.22,
    wave: "square",
    release: 0,
    description: "Bare square oscillator; hollow chiptune tone.",
  },
  piano: {
    range: [21, 108],
    gain: 0.55,
    wave: "triangle",
    release: 0.25,
    description:
      "Acoustic-style piano: natural decay, velocity controls brightness. Ballads, pop, classical, jazz comping.",
  },
  epiano: {
    range: [28, 103],
    gain: 0.5,
    wave: "sine",
    release: 0.3,
    description:
      "Electric piano (FM tine), bell-like when hit hard. Neo-soul, lo-fi, R&B, jazz, house chords.",
  },
  organ: {
    range: [36, 96],
    gain: 0.3,
    wave: "sine",
    release: 0.08,
    description:
      "Drawbar organ, sustains while held. Gospel, rock, reggae skank, house stabs.",
  },
  strings: {
    range: [28, 103],
    gain: 0.32,
    wave: "sawtooth",
    release: 0.45,
    description:
      "Ensemble strings with slow bow attack and vibrato. Cinematic, ballad, disco lines and pads.",
  },
  pad: {
    range: [36, 96],
    gain: 0.3,
    wave: "sawtooth",
    release: 1.2,
    description:
      "Warm filtered synth pad, slow attack and long release. Ambient beds, sustained chords.",
  },
  brass: {
    range: [40, 84],
    gain: 0.3,
    wave: "sawtooth",
    release: 0.15,
    description:
      "Synth brass with filter swell. Funk hits, synthwave, cinematic swells.",
  },
  lead: {
    range: [48, 96],
    gain: 0.28,
    wave: "sawtooth",
    release: 0.12,
    description:
      "Bright synth lead with vibrato. Hooks and top lines in EDM, synthwave, pop.",
  },
  pluck: {
    range: [40, 96],
    gain: 0.35,
    wave: "sawtooth",
    release: 0.2,
    description:
      "Short filtered synth pluck. House, trance and future-bass riffs, arpeggios.",
  },
  bell: {
    range: [60, 108],
    gain: 0.25,
    wave: "sine",
    release: 0.4,
    description:
      "Glockenspiel/celesta-like bell. Music-box sparkle, ambient and cinematic highlights.",
  },
  mallet: {
    range: [45, 96],
    gain: 0.42,
    wave: "sine",
    release: 0.15,
    description:
      "Marimba-like wooden mallet. Light melodies, tropical, minimal, kids' music.",
  },
  guitar: {
    range: [40, 88],
    gain: 0.42,
    wave: "triangle",
    release: 0.12,
    description:
      "Plucked steel-string guitar. Folk and pop arpeggios, strums (stagger chord notes), funk muted 16ths (short notes).",
  },
  bass: {
    range: [28, 60],
    gain: 0.58,
    wave: "triangle",
    release: 0.08,
    description: "Fingered electric bass. Funk, rock, pop, jazz walking lines.",
  },
  "synth-bass": {
    range: [24, 60],
    gain: 0.42,
    wave: "sawtooth",
    release: 0.08,
    description:
      "Saw bass with resonant filter envelope. House, techno, synthwave, acid lines.",
  },
  "sub-bass": {
    range: [24, 55],
    gain: 0.6,
    wave: "sine",
    release: 0.12,
    description:
      "Clean sine sub, long notes boom like an 808. Trap, drill, dnb, dubstep foundations.",
  },
  drums: {
    range: [35, 81],
    gain: 0.7,
    wave: null,
    release: 0,
    drums: true,
    description: "Acoustic-style drum kit on General MIDI notes.",
  },
  "drum-machine": {
    range: [35, 81],
    gain: 0.7,
    wave: null,
    release: 0,
    drums: true,
    description:
      "Electronic drum machine: deep long boom kick, snappy clap, metallic hats.",
  },
} as const satisfies Record<string, InstrumentInfo>;

export type InstrumentName = keyof typeof table;
export const instrumentInfo: Record<InstrumentName, InstrumentInfo> = table;
export const instrumentNames = Object.keys(instrumentInfo) as InstrumentName[];
export const info = (name: string): InstrumentInfo =>
  (instrumentInfo as Record<string, InstrumentInfo>)[name] ??
  instrumentInfo.sine;

/** General MIDI drum notes understood by both kits. */
export const drumMap = {
  kick: 36,
  rim: 37,
  snare: 38,
  clap: 39,
  snare2: 40,
  "tom-floor": 41,
  hat: 42,
  "tom-low": 45,
  "pedal-hat": 44,
  "open-hat": 46,
  "tom-mid": 47,
  "tom-high": 50,
  crash: 49,
  ride: 51,
  "ride-bell": 53,
  tambourine: 54,
  cowbell: 56,
  shaker: 70,
  clave: 75,
} as const;
export const drumNames = Object.fromEntries(
  Object.entries(drumMap).map(([k, v]) => [v, k]),
) as Record<number, string>;
const drumPitches = Object.values(drumMap) as number[];
/** Unmapped drum notes fall back to the nearest supported sound. */
export const drumSound = (pitch: number) =>
  drumNames[pitch] ??
  drumNames[
    drumPitches.reduce((a, b) =>
      Math.abs(b - pitch) < Math.abs(a - pitch) ? b : a,
    )
  ];

const freq = (pitch: number) => 440 * 2 ** ((pitch - 69) / 12);

// ------------------------------------------------------------ buffer synthesis

/** Deterministic noise. */
function noise(seed: number) {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return ((s >>> 0) / 4294967296) * 2 - 1;
  };
}

/** RBJ biquad applied in place. */
function biquad(
  data: Float32Array,
  sr: number,
  type: "lowpass" | "highpass" | "bandpass",
  f: number,
  q = 0.707,
) {
  const w = (2 * Math.PI * Math.min(f, sr * 0.45)) / sr,
    cos = Math.cos(w),
    alpha = Math.sin(w) / (2 * q);
  let b0, b1, b2;
  if (type === "lowpass")
    [b0, b1, b2] = [(1 - cos) / 2, 1 - cos, (1 - cos) / 2];
  else if (type === "highpass")
    [b0, b1, b2] = [(1 + cos) / 2, -(1 + cos), (1 + cos) / 2];
  else [b0, b1, b2] = [alpha, 0, -alpha];
  const a0 = 1 + alpha,
    a1 = -2 * cos,
    a2 = 1 - alpha;
  let x1 = 0,
    x2 = 0,
    y1 = 0,
    y2 = 0;
  for (let i = 0; i < data.length; i++) {
    const x = data[i];
    const y = (b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2) / a0;
    x2 = x1;
    x1 = x;
    y2 = y1;
    y1 = y;
    data[i] = y;
  }
  return data;
}

function normalize(data: Float32Array, peak: number) {
  let max = 0;
  for (const v of data) max = Math.max(max, Math.abs(v));
  if (max > 0) for (let i = 0; i < data.length; i++) data[i] *= peak / max;
  return data;
}

/** Adds a decaying sine partial using a rotating phasor (cheap and exact). */
function partial(
  out: Float32Array,
  sr: number,
  f: number,
  amp: number,
  t60: number,
  attack = 0,
) {
  if (f >= sr * 0.45 || amp <= 0) return;
  const w = (2 * Math.PI * f) / sr,
    c = Math.cos(w),
    s = Math.sin(w),
    decay = Math.exp(Math.log(0.001) / (t60 * sr)),
    rise = attack > 0 ? 1 / (attack * sr) : 1;
  let x = 1,
    y = 0,
    a = amp,
    env = attack > 0 ? 0 : 1;
  const end = Math.min(out.length, Math.ceil(t60 * sr));
  for (let i = 0; i < end; i++) {
    out[i] += y * a * env;
    const nx = x * c - y * s;
    y = x * s + y * c;
    x = nx;
    a *= decay;
    if (env < 1) env = Math.min(1, env + rise);
  }
}

function piano(sr: number, pitch: number) {
  const f0 = freq(pitch);
  const base = Math.min(9, Math.max(0.7, 7 * 2 ** (-(pitch - 36) / 22)));
  const out = new Float32Array(Math.ceil(sr * Math.min(3.2, base * 0.8 + 0.3)));
  const B = Math.min(0.004, 0.00012 * 2 ** ((pitch - 21) / 14));
  for (let n = 1; n <= 24; n++) {
    const f = n * f0 * Math.sqrt(1 + B * n * n);
    if (f > Math.min(sr * 0.45, 10000)) break;
    const strike = 0.35 + 0.65 * Math.abs(Math.sin(Math.PI * n * 0.12));
    const amp = strike / n ** 0.95;
    const t60 = base / (1 + 0.28 * (n - 1));
    // Two slightly detuned strings beat gently; the prompt sound decays faster than the aftersound.
    partial(out, sr, f * 1.0003, amp * 0.5, t60 * 0.6);
    partial(out, sr, f * 0.9997, amp * 0.3, t60 * 1.6);
    if (n <= 6) partial(out, sr, f, amp * 0.25, t60 * 0.35);
  }
  // Hammer thump.
  const rnd = noise(pitch * 7919);
  const thump = new Float32Array(Math.ceil(sr * 0.02));
  for (let i = 0; i < thump.length; i++)
    thump[i] = rnd() * Math.exp(-i / (sr * 0.003));
  biquad(thump, sr, "lowpass", Math.min(6000, f0 * 6));
  for (let i = 0; i < thump.length; i++) out[i] += thump[i] * 0.15;
  return normalize(out, 0.7);
}

function plucked(sr: number, pitch: number, kind: "guitar" | "bass") {
  const f0 = freq(pitch),
    seconds = kind === "bass" ? 2.4 : 2.6,
    out = new Float32Array(Math.ceil(sr * seconds)),
    period = sr / f0,
    length = Math.max(2, Math.floor(period - 0.5)),
    d = period - length - 0.5,
    coefficient = (1 - d) / (1 + d),
    t60 =
      kind === "bass" ? 2.2 : Math.max(0.8, 3.2 * 2 ** (-(pitch - 40) / 30)),
    loss = Math.pow(0.001, 1 / (f0 * t60)),
    rnd = noise(pitch * 104729 + (kind === "bass" ? 1 : 0));
  const line = new Float32Array(length);
  for (let i = 0; i < length; i++) line[i] = rnd();
  // Pluck brightness and picking position.
  biquad(
    line,
    sr,
    "lowpass",
    kind === "bass" ? Math.min(1800, f0 * 8) : Math.min(7000, f0 * 18),
  );
  const pick = Math.max(
    1,
    Math.round(length * (kind === "bass" ? 0.25 : 0.13)),
  );
  const excitation = line.map((v, i) => v - (i >= pick ? line[i - pick] : 0));
  line.set(excitation);
  let index = 0,
    previous = 0,
    allpassIn = 0,
    allpassOut = 0;
  for (let i = 0; i < out.length; i++) {
    const current = line[index];
    const averaged = loss * 0.5 * (current + previous);
    previous = current;
    // First-order allpass tunes the fractional part of the period.
    const tuned = coefficient * averaged + allpassIn - coefficient * allpassOut;
    allpassIn = averaged;
    allpassOut = tuned;
    line[index] = tuned;
    out[i] = current;
    index = (index + 1) % length;
  }
  if (kind === "bass") partial(out, sr, f0, 0.6, 1.8, 0.004);
  biquad(out, sr, "highpass", kind === "bass" ? 30 : 70);
  return normalize(out, 0.7);
}

function bell(sr: number, pitch: number) {
  const f0 = freq(pitch),
    out = new Float32Array(Math.ceil(sr * 3));
  const ratios = [1, 2.756, 5.404, 8.933, 13.34],
    amps = [1, 0.45, 0.22, 0.1, 0.05],
    decays = [2.8, 1.2, 0.6, 0.35, 0.2];
  ratios.forEach((r, i) =>
    partial(
      out,
      sr,
      f0 * r,
      amps[i],
      decays[i] * Math.max(0.5, 2 ** (-(pitch - 72) / 24)),
    ),
  );
  partial(out, sr, f0 * 1.002, 0.2, 2.4);
  return normalize(out, 0.6);
}

function mallet(sr: number, pitch: number) {
  const f0 = freq(pitch),
    t = Math.max(0.35, 1.6 * 2 ** (-(pitch - 48) / 24)),
    out = new Float32Array(Math.ceil(sr * (t + 0.1)));
  partial(out, sr, f0, 1, t, 0.0015);
  partial(out, sr, f0 * 3.99, 0.32, t * 0.25, 0.001);
  partial(out, sr, f0 * 9.9, 0.08, t * 0.08, 0.001);
  return normalize(out, 0.65);
}

/** Inharmonic square cluster used for hats and cymbals. */
function metallic(out: Float32Array, sr: number, scale: number, amp: number) {
  for (const f of [205.3, 304.4, 369.6, 522.7, 540, 800])
    for (let i = 0, phase = 0; i < out.length; i++) {
      phase = (phase + (f * scale) / sr) % 1;
      out[i] += (phase < 0.5 ? amp : -amp) / 6;
    }
}

function envelope(data: Float32Array, sr: number, decay: number, attack = 0) {
  for (let i = 0; i < data.length; i++) {
    const t = i / sr;
    data[i] *=
      (attack > 0 ? Math.min(1, t / attack) : 1) * Math.exp(-t / decay);
  }
  return data;
}

function sweep(
  sr: number,
  seconds: number,
  from: number,
  to: number,
  bend: number,
  decay: number,
  amp = 1,
) {
  const out = new Float32Array(Math.ceil(sr * seconds));
  let phase = 0;
  for (let i = 0; i < out.length; i++) {
    const t = i / sr;
    phase += (to + (from - to) * Math.exp(-t / bend)) / sr;
    out[i] = Math.sin(2 * Math.PI * phase) * Math.exp(-t / decay) * amp;
  }
  return out;
}

function noiseBuffer(sr: number, seconds: number, seed: number) {
  const rnd = noise(seed),
    out = new Float32Array(Math.ceil(sr * seconds));
  for (let i = 0; i < out.length; i++) out[i] = rnd();
  return out;
}

function mix(
  target: Float32Array,
  source: Float32Array,
  amp: number,
  offset = 0,
) {
  for (let i = 0; i < source.length && i + offset < target.length; i++)
    target[i + offset] += source[i] * amp;
  return target;
}

function drum(sr: number, pitch: number, machine: boolean) {
  const sound = drumSound(pitch);
  const seed = pitch * 31 + (machine ? 7 : 0);
  switch (sound) {
    case "kick": {
      if (machine) {
        const out = sweep(sr, 1.3, 130, 47, 0.04, 0.5);
        for (let i = 0; i < out.length; i++) out[i] = Math.tanh(out[i] * 1.6);
        return normalize(
          mix(
            out,
            envelope(
              biquad(noiseBuffer(sr, 0.01, seed), sr, "highpass", 2000),
              sr,
              0.002,
            ),
            0.3,
          ),
          0.95,
        );
      }
      const out = sweep(sr, 0.5, 160, 52, 0.03, 0.18);
      return normalize(
        mix(
          out,
          envelope(
            biquad(noiseBuffer(sr, 0.02, seed), sr, "lowpass", 3500),
            sr,
            0.004,
          ),
          0.4,
        ),
        0.95,
      );
    }
    case "snare":
    case "snare2": {
      const tone = sweep(
        sr,
        0.3,
        machine ? 240 : 200,
        machine ? 190 : 175,
        0.02,
        0.07,
      );
      mix(tone, sweep(sr, 0.3, 340, 330, 0.02, 0.05), 0.5);
      const hiss = envelope(
        biquad(
          noiseBuffer(sr, 0.35, seed),
          sr,
          "highpass",
          machine ? 1800 : 1200,
        ),
        sr,
        machine ? 0.11 : 0.16,
      );
      biquad(hiss, sr, "lowpass", 9000);
      return normalize(mix(tone, hiss, machine ? 1.4 : 1.1), 0.9);
    }
    case "clap": {
      const out = new Float32Array(Math.ceil(sr * 0.4));
      const burst = biquad(
        noiseBuffer(sr, 0.4, seed),
        sr,
        "bandpass",
        1200,
        0.8,
      );
      for (const [delay, decay, amp] of [
        [0, 0.006, 1],
        [0.011, 0.006, 0.9],
        [0.022, 0.006, 0.8],
        [0.032, 0.13, 0.9],
      ])
        mix(
          out,
          envelope(burst.slice(0, Math.ceil(sr * 0.37)), sr, decay),
          amp,
          Math.round(delay * sr),
        );
      return normalize(out, 0.85);
    }
    case "rim": {
      const out = sweep(sr, 0.08, 1700, 1600, 0.01, 0.012);
      return normalize(
        mix(
          out,
          envelope(
            biquad(noiseBuffer(sr, 0.03, seed), sr, "bandpass", 3000, 2),
            sr,
            0.006,
          ),
          0.6,
        ),
        0.7,
      );
    }
    case "hat":
    case "pedal-hat":
    case "open-hat": {
      const seconds = sound === "open-hat" ? 0.5 : 0.12;
      const out = new Float32Array(Math.ceil(sr * seconds));
      if (machine) metallic(out, sr, 1.7, 1);
      mix(out, noiseBuffer(sr, seconds, seed), machine ? 0.5 : 1);
      biquad(out, sr, "highpass", machine ? 7000 : 6000);
      biquad(out, sr, "highpass", 5000);
      envelope(
        out,
        sr,
        sound === "open-hat" ? 0.16 : sound === "pedal-hat" ? 0.025 : 0.04,
      );
      return normalize(out, sound === "pedal-hat" ? 0.35 : 0.55);
    }
    case "crash":
    case "ride":
    case "ride-bell": {
      const seconds = sound === "crash" ? 2.2 : 1.4;
      const out = new Float32Array(Math.ceil(sr * seconds));
      metallic(
        out,
        sr,
        sound === "ride-bell" ? 2.4 : 1.3,
        sound === "crash" ? 0.6 : 1,
      );
      mix(out, noiseBuffer(sr, seconds, seed), sound === "crash" ? 1 : 0.35);
      biquad(out, sr, "highpass", sound === "crash" ? 3000 : 4500);
      envelope(
        out,
        sr,
        sound === "crash" ? 0.7 : sound === "ride" ? 0.45 : 0.3,
      );
      return normalize(out, sound === "crash" ? 0.6 : 0.45);
    }
    case "tambourine": {
      const out = biquad(noiseBuffer(sr, 0.3, seed), sr, "highpass", 7000);
      metallic(out, sr, 4, 0.4);
      return normalize(envelope(out, sr, 0.07, 0.003), 0.45);
    }
    case "shaker": {
      const out = biquad(noiseBuffer(sr, 0.15, seed), sr, "highpass", 6000);
      return normalize(envelope(out, sr, 0.035, 0.012), 0.35);
    }
    case "cowbell": {
      const out = new Float32Array(Math.ceil(sr * 0.4));
      for (const f of [587, 845])
        for (let i = 0, phase = 0; i < out.length; i++) {
          phase = (phase + f / sr) % 1;
          out[i] += phase < 0.5 ? 0.5 : -0.5;
        }
      biquad(out, sr, "bandpass", 900, 1.5);
      return normalize(envelope(out, sr, 0.09), 0.5);
    }
    case "clave":
      return normalize(sweep(sr, 0.1, 2500, 2500, 1, 0.025), 0.55);
    default: {
      // Toms: pitch follows the GM note.
      const f = 70 * 2 ** ((pitch - 41) / 9);
      const out = sweep(sr, 0.7, f * 1.7, f, 0.05, machine ? 0.28 : 0.22);
      return normalize(
        mix(
          out,
          envelope(
            biquad(noiseBuffer(sr, 0.05, seed), sr, "lowpass", 2500),
            sr,
            0.01,
          ),
          0.25,
        ),
        0.85,
      );
    }
  }
}

const generators: Partial<
  Record<InstrumentName, (sr: number, pitch: number) => Float32Array>
> = {
  piano,
  guitar: (sr, p) => plucked(sr, p, "guitar"),
  bass: (sr, p) => plucked(sr, p, "bass"),
  bell,
  mallet,
  drums: (sr, p) => drum(sr, p, false),
  "drum-machine": (sr, p) => drum(sr, p, true),
};

/** Mono sample data of one note, or null for graph-synthesized instruments. */
export function renderSample(
  instrument: string,
  pitch: number,
  sampleRate: number,
) {
  const make = generators[instrument as InstrumentName];
  return make ? make(sampleRate, pitch) : null;
}

const cache = new Map<string, AudioBuffer>();
function sample(ctx: BaseAudioContext, instrument: string, pitch: number) {
  const id =
    instrument +
    ":" +
    (info(instrument).drums ? drumSound(pitch) : pitch) +
    ":" +
    ctx.sampleRate;
  let buffer = cache.get(id);
  if (!buffer) {
    const data = renderSample(instrument, pitch, ctx.sampleRate);
    if (!data) return null;
    buffer = new AudioBuffer({
      length: data.length,
      sampleRate: ctx.sampleRate,
      numberOfChannels: 1,
    });
    buffer.copyToChannel(data as Float32Array<ArrayBuffer>, 0);
    if (cache.size > 400) cache.delete(cache.keys().next().value!);
    cache.set(id, buffer);
  } else {
    cache.delete(id);
    cache.set(id, buffer);
  }
  return buffer;
}

/** Renders every buffer a song needs ahead of playback. */
export function prepare(
  ctx: BaseAudioContext,
  tracks: { instrument: string; notes: { pitch: number }[] }[],
) {
  for (const t of tracks)
    if (generators[t.instrument as InstrumentName])
      for (const pitch of new Set(t.notes.map((n) => n.pitch)))
        sample(ctx, t.instrument, pitch);
}

// ------------------------------------------------------------ graph synthesis

interface Synth {
  oscs: { type: Wave; detune?: number; octave?: number; level: number }[];
  attack: number;
  decay: number;
  sustain: number;
  release: number;
  filter?: {
    base: number;
    keytrack: number;
    env: number;
    decay: number;
    q: number;
    velocity: number;
    attack?: number;
  };
  vibrato?: { rate: number; depth: number; delay: number };
  fm?: { ratio: number; index: number; decay: number; tine?: number };
  level: number;
}

const synths: Partial<Record<InstrumentName, Synth>> = {
  epiano: {
    oscs: [{ type: "sine", level: 1 }],
    fm: { ratio: 1, index: 3, decay: 0.5, tine: 0.6 },
    attack: 0.002,
    decay: 2.2,
    sustain: 0.12,
    release: 0.3,
    level: 0.9,
  },
  organ: {
    oscs: [
      { type: "sine", octave: -1, level: 0.55 },
      { type: "sine", level: 1 },
      { type: "sine", octave: 1, level: 0.55 },
      { type: "sine", octave: 1, detune: 702, level: 0.3 },
      { type: "sine", octave: 2, level: 0.25 },
    ],
    attack: 0.006,
    decay: 0.1,
    sustain: 1,
    release: 0.08,
    vibrato: { rate: 6.2, depth: 6, delay: 0 },
    level: 0.75,
  },
  strings: {
    oscs: [
      { type: "sawtooth", detune: -9, level: 1 },
      { type: "sawtooth", detune: 0, level: 1 },
      { type: "sawtooth", detune: 8, level: 1 },
    ],
    attack: 0.18,
    decay: 0.4,
    sustain: 0.85,
    release: 0.45,
    filter: {
      base: 1400,
      keytrack: 1.5,
      env: 600,
      decay: 0.6,
      q: 0.5,
      velocity: 2200,
      attack: 0.15,
    },
    vibrato: { rate: 5.2, depth: 9, delay: 0.3 },
    level: 0.8,
  },
  pad: {
    oscs: [
      { type: "sawtooth", detune: -12, level: 1 },
      { type: "sawtooth", detune: 11, level: 1 },
      { type: "triangle", octave: -1, level: 0.6 },
    ],
    attack: 0.7,
    decay: 1.2,
    sustain: 0.8,
    release: 1.2,
    filter: {
      base: 700,
      keytrack: 0.6,
      env: 900,
      decay: 1.6,
      q: 0.8,
      velocity: 900,
      attack: 0.6,
    },
    vibrato: { rate: 0.3, depth: 7, delay: 0 },
    level: 0.85,
  },
  brass: {
    oscs: [
      { type: "sawtooth", detune: -5, level: 1 },
      { type: "sawtooth", detune: 5, level: 1 },
    ],
    attack: 0.04,
    decay: 0.3,
    sustain: 0.75,
    release: 0.15,
    filter: {
      base: 450,
      keytrack: 1,
      env: 2600,
      decay: 0.35,
      q: 1.2,
      velocity: 1800,
      attack: 0.07,
    },
    vibrato: { rate: 5, depth: 6, delay: 0.35 },
    level: 0.8,
  },
  lead: {
    oscs: [
      { type: "sawtooth", level: 1 },
      { type: "square", detune: 7, level: 0.6 },
    ],
    attack: 0.006,
    decay: 0.25,
    sustain: 0.8,
    release: 0.12,
    filter: {
      base: 1800,
      keytrack: 2,
      env: 2500,
      decay: 0.3,
      q: 2,
      velocity: 2000,
    },
    vibrato: { rate: 5.6, depth: 14, delay: 0.25 },
    level: 0.75,
  },
  pluck: {
    oscs: [
      { type: "sawtooth", detune: -7, level: 1 },
      { type: "sawtooth", detune: 7, level: 1 },
    ],
    attack: 0.002,
    decay: 0.35,
    sustain: 0,
    release: 0.2,
    filter: {
      base: 250,
      keytrack: 1,
      env: 4200,
      decay: 0.16,
      q: 3,
      velocity: 3000,
    },
    level: 1,
  },
  "synth-bass": {
    oscs: [
      { type: "sawtooth", level: 1 },
      { type: "square", detune: -6, level: 0.6 },
      { type: "sine", octave: -1, level: 0.7 },
    ],
    attack: 0.003,
    decay: 0.3,
    sustain: 0.7,
    release: 0.08,
    filter: {
      base: 160,
      keytrack: 0.8,
      env: 1900,
      decay: 0.16,
      q: 5,
      velocity: 1400,
    },
    level: 0.9,
  },
  "sub-bass": {
    oscs: [
      { type: "sine", level: 1 },
      { type: "triangle", octave: 1, level: 0.08 },
    ],
    attack: 0.008,
    decay: 0.4,
    sustain: 0.9,
    release: 0.12,
    level: 1,
  },
};

/** Perceptual velocity: soft notes are quieter than a linear scale. */
const loudness = (velocity: number) => (velocity / 127) ** 1.6;

/** Legacy bare oscillators keep the exact envelope earlier projects were made with. */
function oscillatorVoice(
  ctx: BaseAudioContext,
  out: AudioNode,
  type: Wave,
  pitch: number,
  peak: number,
  start: number,
  end: number,
) {
  const osc = ctx.createOscillator(),
    amp = ctx.createGain();
  osc.type = type;
  osc.frequency.value = freq(pitch);
  amp.gain.setValueAtTime(0, start);
  amp.gain.linearRampToValueAtTime(
    peak,
    start + Math.min(0.008, (end - start) / 4),
  );
  amp.gain.exponentialRampToValueAtTime(
    Math.max(0.000001, peak * 0.55),
    start + (end - start) * 0.8,
  );
  amp.gain.linearRampToValueAtTime(0, end);
  osc.connect(amp).connect(out);
  osc.start(start);
  osc.stop(end);
}

function synthVoice(
  ctx: BaseAudioContext,
  out: AudioNode,
  s: Synth,
  pitch: number,
  velocity: number,
  start: number,
  end: number,
) {
  const f = freq(pitch),
    v = velocity / 127,
    peak = loudness(velocity) * s.level,
    stop = end + s.release + 0.05;
  const amp = ctx.createGain();
  let input: AudioNode = amp;
  if (s.filter) {
    const filter = ctx.createBiquadFilter();
    filter.type = "lowpass";
    filter.Q.value = s.filter.q;
    const resting = Math.min(
      18000,
      s.filter.base + s.filter.keytrack * f + s.filter.velocity * v * 0.4,
    );
    const top = Math.min(18000, resting + s.filter.env * (0.4 + 0.6 * v));
    if (s.filter.attack) {
      filter.frequency.setValueAtTime(resting, start);
      filter.frequency.linearRampToValueAtTime(top, start + s.filter.attack);
      filter.frequency.setTargetAtTime(
        resting,
        start + s.filter.attack,
        s.filter.decay / 3,
      );
    } else {
      filter.frequency.setValueAtTime(top, start);
      filter.frequency.setTargetAtTime(resting, start, s.filter.decay / 3);
    }
    filter.connect(amp);
    input = filter;
  }
  const scale = 1 / Math.sqrt(s.oscs.reduce((a, o) => a + o.level, 0));
  let vibrato: GainNode | undefined;
  if (s.vibrato) {
    const lfo = ctx.createOscillator();
    lfo.frequency.value = s.vibrato.rate;
    vibrato = ctx.createGain();
    vibrato.gain.setValueAtTime(0, start);
    if (s.vibrato.delay > 0)
      vibrato.gain.setValueAtTime(0, start + s.vibrato.delay);
    vibrato.gain.linearRampToValueAtTime(
      s.vibrato.depth,
      start + s.vibrato.delay + 0.2,
    );
    lfo.connect(vibrato);
    lfo.start(start);
    lfo.stop(stop);
  }
  for (const o of s.oscs) {
    const osc = ctx.createOscillator(),
      level = ctx.createGain();
    osc.type = o.type;
    osc.frequency.value = f * 2 ** (o.octave ?? 0);
    osc.detune.value = o.detune ?? 0;
    level.gain.value = o.level * scale;
    vibrato?.connect(osc.detune);
    if (s.fm) {
      const mod = ctx.createOscillator(),
        index = ctx.createGain();
      mod.frequency.value = f * s.fm.ratio;
      const depth = f * s.fm.index * (0.3 + 0.9 * v);
      index.gain.setValueAtTime(depth, start);
      index.gain.setTargetAtTime(depth * 0.12, start, s.fm.decay / 3);
      mod.connect(index).connect(osc.frequency);
      mod.start(start);
      mod.stop(stop);
      if (s.fm.tine) {
        const tine = ctx.createOscillator(),
          tineDepth = ctx.createGain();
        tine.frequency.value = f * 14;
        tineDepth.gain.setValueAtTime(f * s.fm.tine * v * 2, start);
        tineDepth.gain.setTargetAtTime(0, start, 0.02);
        tine.connect(tineDepth).connect(osc.frequency);
        tine.start(start);
        tine.stop(Math.min(stop, start + 0.3));
      }
    }
    osc.connect(level).connect(input);
    osc.start(start);
    osc.stop(stop);
  }
  // Attack, decay towards sustain, then release from the level reached at note end.
  const attack = Math.min(s.attack, Math.max(0.001, (end - start) * 0.9));
  const sustain = peak * s.sustain,
    tc = s.decay / 3;
  const held = end - start - attack;
  const atEnd =
    held <= 0 ? peak : sustain + (peak - sustain) * Math.exp(-held / tc);
  amp.gain.setValueAtTime(0, start);
  amp.gain.linearRampToValueAtTime(peak, start + attack);
  amp.gain.setTargetAtTime(sustain, start + attack, tc);
  amp.gain.setValueAtTime(atEnd, end);
  amp.gain.setTargetAtTime(0, end, Math.max(0.005, s.release / 4));
  amp.connect(out);
}

function sampleVoice(
  ctx: BaseAudioContext,
  out: AudioNode,
  instrument: string,
  pitch: number,
  velocity: number,
  start: number,
  end: number,
) {
  const buffer = sample(ctx, instrument, pitch);
  if (!buffer) return;
  const meta = info(instrument);
  const src = ctx.createBufferSource(),
    amp = ctx.createGain();
  src.buffer = buffer;
  const peak = meta.drums ? (velocity / 127) ** 1.3 : loudness(velocity);
  amp.gain.value = peak;
  let chain: AudioNode = amp;
  if (!meta.drums) {
    // Harder strikes are brighter.
    const tone = ctx.createBiquadFilter();
    tone.type = "lowpass";
    tone.frequency.value = Math.min(
      18000,
      freq(pitch) * (3 + 22 * (velocity / 127) ** 1.5) + 800,
    );
    tone.connect(amp);
    chain = tone;
    amp.gain.setValueAtTime(peak, end);
    amp.gain.setTargetAtTime(0, end, Math.max(0.01, meta.release / 4));
  }
  src.connect(chain);
  amp.connect(out);
  src.start(start);
  if (!meta.drums) src.stop(end + meta.release + 0.05);
}

/** Schedules one note of any instrument into `out`. */
export function playNote(
  ctx: BaseAudioContext,
  out: AudioNode,
  instrument: string,
  pitch: number,
  velocity: number,
  start: number,
  end: number,
) {
  if (end <= start) return;
  const meta = info(instrument);
  const synth = synths[instrument as InstrumentName];
  if (synth) synthVoice(ctx, out, synth, pitch, velocity, start, end);
  else if (generators[instrument as InstrumentName])
    sampleVoice(ctx, out, instrument, pitch, velocity, start, end);
  else
    oscillatorVoice(
      ctx,
      out,
      (meta.wave ?? "sine") as Wave,
      pitch,
      velocity / 127,
      start,
      end,
    );
}

// ------------------------------------------------------------ mix bus

const impulses = new Map<number, AudioBuffer>();
/** A stereo room impulse built from decaying, gradually darker noise. */
export function impulse(sampleRate: number) {
  let buffer = impulses.get(sampleRate);
  if (buffer) return buffer;
  const seconds = 2.6,
    length = Math.ceil(seconds * sampleRate);
  buffer = new AudioBuffer({ length, sampleRate, numberOfChannels: 2 });
  for (let c = 0; c < 2; c++) {
    const rnd = noise(c ? 9001 : 4242),
      data = new Float32Array(length);
    let low = 0;
    for (let i = 0; i < length; i++) {
      const t = i / sampleRate;
      const n = rnd();
      // The low-passed part outlasts the bright part, like air absorption.
      low += (n - low) * 0.12;
      data[i] =
        (n * Math.exp(-t / 0.28) * 0.5 + low * 2.2 * Math.exp(-t / 0.55)) *
        Math.min(1, t / 0.012);
    }
    for (const [at, gain] of [
      [0.011, 0.5],
      [0.019, 0.35],
      [0.027, 0.3],
      [0.041, 0.22],
    ])
      data[Math.round((at + c * 0.003) * sampleRate)] += gain;
    buffer.copyToChannel(normalize(data, 0.5) as Float32Array<ArrayBuffer>, c);
  }
  impulses.set(sampleRate, buffer);
  return buffer;
}

export interface Bus {
  input: GainNode;
  reverb: GainNode;
  delay: GainNode;
  tempo(bpm: number): void;
}

/** Shared reverb and tempo-synced delay returns feeding a gentle master limiter. */
export function createBus(ctx: BaseAudioContext, bpm: number): Bus {
  const input = ctx.createGain(),
    limiter = ctx.createDynamicsCompressor();
  limiter.threshold.value = -3;
  limiter.knee.value = 3;
  limiter.ratio.value = 20;
  limiter.attack.value = 0.002;
  limiter.release.value = 0.2;
  input.connect(limiter).connect(ctx.destination);
  const reverb = ctx.createGain(),
    convolver = ctx.createConvolver(),
    reverbTone = ctx.createBiquadFilter();
  convolver.buffer = impulse(ctx.sampleRate);
  reverbTone.type = "highpass";
  reverbTone.frequency.value = 180;
  reverb.connect(reverbTone).connect(convolver).connect(input);
  const delay = ctx.createGain(),
    line = ctx.createDelay(2),
    feedback = ctx.createGain(),
    damp = ctx.createBiquadFilter(),
    ret = ctx.createGain();
  damp.type = "lowpass";
  damp.frequency.value = 3200;
  feedback.gain.value = 0.38;
  ret.gain.value = 0.7;
  delay.connect(line);
  line.connect(damp).connect(feedback).connect(line);
  damp.connect(ret).connect(input);
  const tempo = (b: number) => {
    // Dotted eighth: the most common musical delay time.
    line.delayTime.setValueAtTime(
      Math.min(1.9, (0.75 * 60) / b),
      ctx.currentTime,
    );
  };
  tempo(bpm);
  return { input, reverb, delay, tempo };
}
