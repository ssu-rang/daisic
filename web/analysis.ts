/**
 * Deterministic musical analysis. It measures what code can measure (key fit,
 * clashes against the written chords, ranges, overlaps, density, repetition,
 * dynamics, register crowding, level estimates) and reports findings as
 * advice. Nothing here rejects a song: rules can be broken on purpose.
 */
import type { Note, Song, Track } from "./model.ts";
import { audible, BAR, meterOf, TICKS } from "./model.ts";
import { info } from "./instruments.ts";
import type { ChordSpan } from "./notation.ts";
import {
  chordClasses,
  noteName,
  parseKey,
  parseProgression,
} from "./notation.ts";

export interface Issue {
  level: "warn" | "info";
  code: string;
  track?: string;
  bars?: number[];
  message: string;
}

export interface SectionStats {
  name: string;
  bars: [number, number];
  energy: number;
  planned?: number;
  tracks: string[];
}

export interface TrackStats {
  name: string;
  instrument: string;
  role: string;
  notes: number;
  range?: [number, number];
  perBar: number;
  velocity: { mean: number; sd: number };
  inKey?: number;
}

export interface Report {
  key: { declared?: string; detected?: string; fit?: number };
  sections: SectionStats[];
  tracks: TrackStats[];
  peak: number;
  issues: Issue[];
}

const majorProfile = [
  6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88,
];
const minorProfile = [
  6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17,
];
const names = ["C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"];

function correlate(a: number[], b: number[]) {
  const ma = a.reduce((x, y) => x + y) / 12,
    mb = b.reduce((x, y) => x + y) / 12;
  let num = 0,
    da = 0,
    db = 0;
  for (let i = 0; i < 12; i++) {
    num += (a[i] - ma) * (b[i] - mb);
    da += (a[i] - ma) ** 2;
    db += (b[i] - mb) ** 2;
  }
  return da && db ? num / Math.sqrt(da * db) : 0;
}

/** Krumhansl–Kessler key estimate from duration-weighted pitch classes. */
export function detectKey(tracks: Track[]) {
  const histogram = new Array(12).fill(0);
  for (const t of tracks)
    if (!info(t.instrument).drums)
      for (const n of t.notes) histogram[n.pitch % 12] += n.length;
  if (histogram.every((v) => v === 0)) return null;
  let best = { name: "", score: -2 };
  for (let tonic = 0; tonic < 12; tonic++)
    for (const [mode, profile] of [
      ["major", majorProfile],
      ["minor", minorProfile],
    ] as const) {
      const rotated = profile.map((_, i) => profile[(i - tonic + 12) % 12]);
      const score = correlate(histogram, rotated);
      if (score > best.score) best = { name: names[tonic] + " " + mode, score };
    }
  return best;
}

/** Role from the track's declaration, else from its register and texture. */
export function roleOf(t: Track, barTicks = BAR): string {
  if (t.role) return t.role;
  if (info(t.instrument).drums) return "drums";
  if (!t.notes.length) return "unknown";
  const pitches = t.notes.map((n) => n.pitch).sort((a, b) => a - b);
  const median = pitches[pitches.length >> 1];
  const starts = new Map<number, number>();
  for (const n of t.notes) starts.set(n.start, (starts.get(n.start) ?? 0) + 1);
  const poly = t.notes.length / starts.size;
  const avgLength = t.notes.reduce((a, n) => a + n.length, 0) / t.notes.length;
  if (median < 50 && poly < 1.5) return "bass";
  if (poly >= 2.2) return avgLength >= barTicks ? "pad" : "chords";
  return median >= 58 ? "melody" : "counter";
}

const listBars = (bars: number[]) =>
  bars.length > 8
    ? bars.slice(0, 8).join(", ") + ` and ${bars.length - 8} more`
    : bars.join(", ");

function chordsOf(song: Song): ChordSpan[] {
  const barTicks = meterOf(song).barTicks;
  const out: ChordSpan[] = [];
  for (const s of song.sections ?? [])
    if (s.chords)
      try {
        out.push(
          ...parseProgression(s.chords, s.bars, s.start * barTicks, barTicks),
        );
      } catch {
        /* validated elsewhere */
      }
  return out;
}

function sectionEnergy(song: Song, tracks: Track[], from: number, to: number) {
  const barTicks = meterOf(song).barTicks;
  const bars = (to - from) / barTicks;
  let active = 0,
    notes = 0,
    velocity = 0,
    lo = 127,
    hi = 0;
  for (const t of tracks) {
    const inside = t.notes.filter((n) => n.start >= from && n.start < to);
    if (!inside.length) continue;
    active++;
    notes += inside.length;
    for (const n of inside) {
      velocity += n.velocity;
      if (!info(t.instrument).drums) {
        lo = Math.min(lo, n.pitch);
        hi = Math.max(hi, n.pitch);
      }
    }
  }
  if (!notes) return { energy: 0, active: 0 };
  const layer = active / Math.max(1, tracks.length);
  const density = Math.min(1, notes / bars / (8 * Math.max(1, tracks.length)));
  const loud = velocity / notes / 127;
  const spread = hi > lo ? Math.min(1, (hi - lo) / 48) : 0;
  return {
    energy:
      Math.round(
        (0.4 * layer + 0.3 * density + 0.2 * loud + 0.1 * spread) * 100,
      ) / 100,
    active,
  };
}

export function analyze(song: Song): Report {
  const meter = meterOf(song);
  const barTicks = meter.barTicks;
  const beatTicks = meter.beatTicks;
  const barsOf = (ticks: number[]) =>
    [...new Set(ticks.map((t) => Math.floor(t / barTicks) + 1))].sort(
      (a, b) => a - b,
    );
  const issues: Issue[] = [];
  const tracks = song.tracks;
  const pitched = tracks.filter(
    (t) => !info(t.instrument).drums && t.notes.length,
  );
  const end = song.bars * barTicks;
  const declared = song.key ? parseKey(song.key) : null;
  const detected = detectKey(tracks);
  const scaleKey = declared ?? (detected ? parseKey(detected.name) : null);
  const scale = new Set(scaleKey?.scale ?? []);
  const chords = chordsOf(song);
  const chordAt = (tick: number) =>
    chords.find((c) => c.start <= tick && tick < c.end)?.chord ?? null;

  // ---- per-track statistics and single-track checks
  let totalIn = 0,
    totalDur = 0;
  const stats: TrackStats[] = tracks.map((t) => {
    const meta = info(t.instrument);
    const role = roleOf(t, barTicks);
    const vs = t.notes.map((n) => n.velocity);
    const mean = vs.length ? vs.reduce((a, b) => a + b, 0) / vs.length : 0;
    const sd = vs.length
      ? Math.sqrt(vs.reduce((a, v) => a + (v - mean) ** 2, 0) / vs.length)
      : 0;
    const activeBars = new Set(
      t.notes.map((n) => Math.floor(n.start / barTicks)),
    ).size;
    const s: TrackStats = {
      name: t.name,
      instrument: t.instrument,
      role,
      notes: t.notes.length,
      perBar: activeBars
        ? Math.round((t.notes.length / activeBars) * 10) / 10
        : 0,
      velocity: { mean: Math.round(mean), sd: Math.round(sd * 10) / 10 },
    };
    if (!t.notes.length) {
      issues.push({
        level: "info",
        code: "empty-track",
        track: t.name,
        message: `${t.name} has no notes.`,
      });
      return s;
    }
    if (!meta.drums) {
      const ps = t.notes.map((n) => n.pitch);
      s.range = [Math.min(...ps), Math.max(...ps)];
      const outside = t.notes.filter(
        (n) => n.pitch < meta.range[0] || n.pitch > meta.range[1],
      );
      if (outside.length)
        issues.push({
          level: "warn",
          code: "range",
          track: t.name,
          bars: barsOf(outside.map((n) => n.start)),
          message: `${outside.length} ${t.name} notes lie outside the comfortable ${t.instrument} range ${noteName(meta.range[0])}–${noteName(meta.range[1])} (bars ${listBars(barsOf(outside.map((n) => n.start)))}).`,
        });
      if (scale.size) {
        let inKey = 0,
          dur = 0;
        const off: number[] = [];
        for (const n of t.notes) {
          dur += n.length;
          if (scale.has(n.pitch % 12)) inKey += n.length;
          else off.push(n.start);
        }
        s.inKey = Math.round((inKey / dur) * 100) / 100;
        totalIn += inKey;
        totalDur += dur;
        if (s.inKey < 0.8 && t.notes.length >= 8)
          issues.push({
            level: "info",
            code: "out-of-key",
            track: t.name,
            bars: barsOf(off),
            message: `${Math.round((1 - s.inKey) * 100)}% of ${t.name} lies outside ${scaleKey!.name} (bars ${listBars(barsOf(off))}). Fine for chromatic colour or modulation; otherwise check.`,
          });
      }
    }
    // Same pitch sounding twice at once.
    const byPitch = [...t.notes].sort(
      (a, b) => a.pitch - b.pitch || a.start - b.start,
    );
    const overlaps: number[] = [];
    for (let i = 1; i < byPitch.length; i++)
      if (
        byPitch[i].pitch === byPitch[i - 1].pitch &&
        byPitch[i].start < byPitch[i - 1].start + byPitch[i - 1].length
      )
        overlaps.push(byPitch[i].start);
    if (overlaps.length)
      issues.push({
        level: "warn",
        code: "overlap",
        track: t.name,
        bars: barsOf(overlaps),
        message: `${overlaps.length} overlapping notes of the same pitch in ${t.name} (bars ${listBars(barsOf(overlaps))}).`,
      });
    if (t.notes.length >= 16 && sd < 3)
      issues.push({
        level: "info",
        code: "flat-velocity",
        track: t.name,
        message: `${t.name} uses one velocity throughout; accents and softer passing notes sound less mechanical.`,
      });
    return s;
  });

  // ---- melody against harmony
  const isStrongBeat = (tick: number) => {
    const pos = tick % barTicks;
    if (pos === 0) return true;
    if (meter.den === 8 && meter.num % 3 === 0) return pos % 36 === 0;
    if (meter.num >= 4 && meter.num % 2 === 0)
      return pos % (beatTicks * 2) === 0;
    return false;
  };
  if (chords.some((c) => c.chord))
    for (const t of pitched) {
      const role = roleOf(t, barTicks);
      if (role === "bass") {
        const changes = chords.filter((c) => c.chord);
        let landed = 0,
          checked = 0;
        for (const c of changes) {
          const n = t.notes.find(
            (n) => n.start >= c.start && n.start < c.start + TICKS / 2,
          );
          if (!n) continue;
          checked++;
          if (n.pitch % 12 === c.chord!.bass || n.pitch % 12 === c.chord!.root)
            landed++;
        }
        if (checked >= 4 && landed / checked < 0.5)
          issues.push({
            level: "info",
            code: "bass-roots",
            track: t.name,
            message: `${t.name} lands on the chord root at only ${landed} of ${checked} chord changes; the harmony may read unclearly.`,
          });
        continue;
      }
      if (role === "pad" || role === "chords") {
        const wrong = t.notes.filter((n) => {
          const chord = chordAt(n.start);
          return (
            chord &&
            n.length >= TICKS &&
            !chordClasses(chord).includes(n.pitch % 12) &&
            !scale.has(n.pitch % 12)
          );
        });
        if (wrong.length >= 3)
          issues.push({
            level: "warn",
            code: "chord-mismatch",
            track: t.name,
            bars: barsOf(wrong.map((n) => n.start)),
            message: `${wrong.length} sustained ${t.name} notes are neither chord tones nor in the key (bars ${listBars(barsOf(wrong.map((n) => n.start)))}).`,
          });
        continue;
      }
      const strong = t.notes.filter(
        (n) => isStrongBeat(n.start) && n.length >= TICKS / 2,
      );
      const clashes = strong.filter((n) => {
        const chord = chordAt(n.start);
        if (!chord) return false;
        const pcs = chordClasses(chord);
        const pc = n.pitch % 12;
        // A semitone above a chord tone held on a strong beat is the classic "avoid note".
        return !pcs.includes(pc) && pcs.includes((pc + 11) % 12);
      });
      if (
        clashes.length >= 2 &&
        clashes.length / Math.max(1, strong.length) > 0.12
      )
        issues.push({
          level: "warn",
          code: "chord-clash",
          track: t.name,
          bars: barsOf(clashes.map((n) => n.start)),
          message: `${clashes.length} of ${strong.length} strong-beat ${t.name} notes sit a semitone above a chord tone (bars ${listBars(barsOf(clashes.map((n) => n.start)))}). Resolve them down by step or move them off the beat unless the tension is intended.`,
        });
      const chordTones = strong.filter((n) => {
        const chord = chordAt(n.start);
        return chord && chordClasses(chord).includes(n.pitch % 12);
      });
      if (strong.length >= 8 && chordTones.length / strong.length < 0.4)
        issues.push({
          level: "info",
          code: "weak-harmony-link",
          track: t.name,
          message: `Only ${Math.round((chordTones.length / strong.length) * 100)}% of ${t.name}'s strong-beat notes are chord tones; melodies usually anchor on chord tones at strong beats.`,
        });
    }

  // ---- vertical checks on an eighth-note grid
  const mud = new Set<number>(),
    rubs = new Set<number>();
  for (let tick = 0; tick < end; tick += TICKS / 2) {
    const sounding: (Note & { owner: number })[] = [];
    pitched.forEach((t, owner) => {
      for (const n of t.notes)
        if (n.start <= tick && tick < n.start + n.length)
          sounding.push({ ...n, owner });
    });
    const low = [
      ...new Set(sounding.filter((n) => n.pitch < 48).map((n) => n.pitch)),
    ].sort((a, b) => a - b);
    for (let i = 1; i < low.length; i++)
      if (low[i] - low[i - 1] < 7 && (low[i] - low[i - 1]) % 12)
        mud.add(Math.floor(tick / barTicks) + 1);
    const mid = sounding.filter(
      (n) => n.pitch >= 48 && n.pitch <= 84 && n.length >= TICKS / 2,
    );
    for (let i = 0; i < mid.length; i++)
      for (let j = i + 1; j < mid.length; j++) {
        const d = Math.abs(mid[i].pitch - mid[j].pitch);
        // Rubs inside one part are its own voicing choice; between parts they are usually accidents.
        if (
          mid[i].owner !== mid[j].owner &&
          (d === 1 || d === 13) &&
          (mid[i].start === tick || mid[j].start === tick)
        )
          rubs.add(Math.floor(tick / barTicks) + 1);
      }
  }
  if (mud.size >= 2)
    issues.push({
      level: "warn",
      code: "low-mud",
      bars: [...mud],
      message: `Close intervals below C3 blur the low end (bars ${listBars([...mud])}). Keep one bass voice there or space low notes a fifth or more apart.`,
    });
  if (rubs.size >= 3)
    issues.push({
      level: "info",
      code: "semitone-rub",
      bars: [...rubs],
      message: `Notes a semitone (or minor ninth) apart start together in bars ${listBars([...rubs])}. Keep if it is deliberate colour.`,
    });

  // ---- melody shape and repetition
  for (const t of pitched) {
    const role = roleOf(t, barTicks);
    const bars = new Map<number, string>();
    for (const n of t.notes) {
      const b = Math.floor(n.start / barTicks);
      bars.set(
        b,
        (bars.get(b) ?? "") + `${n.pitch}@${n.start % barTicks}/${n.length};`,
      );
    }
    const unique = new Set(bars.values()).size;
    if (
      song.bars >= 16 &&
      bars.size >= 8 &&
      unique / bars.size < (role === "melody" ? 0.3 : 0.12)
    )
      issues.push({
        level: "info",
        code: "repetition",
        track: t.name,
        message: `${t.name} repeats ${unique} distinct bar${unique > 1 ? "s" : ""} across ${bars.size} bars. Vary endings, rhythm or register between sections.`,
      });
    if (role !== "melody") continue;
    const line = [...t.notes].sort((a, b) => a.start - b.start);
    const ps = line.map((n) => n.pitch);
    if (line.length >= 12 && Math.max(...ps) - Math.min(...ps) < 5)
      issues.push({
        level: "info",
        code: "narrow-melody",
        track: t.name,
        message: `${t.name} spans under a fourth; a wider contour with one high point per phrase is more memorable.`,
      });
    let repeats = 0,
      leaps = 0,
      longest = 0,
      run = line[0]?.start ?? 0;
    for (let i = 1; i < line.length; i++) {
      if (line[i].pitch === line[i - 1].pitch) repeats++;
      if (Math.abs(line[i].pitch - line[i - 1].pitch) > 12) leaps++;
      const gap = line[i].start - (line[i - 1].start + line[i - 1].length);
      if (gap >= TICKS / 2) run = line[i].start;
      longest = Math.max(longest, line[i].start + line[i].length - run);
    }
    if (line.length >= 12 && repeats / line.length > 0.5)
      issues.push({
        level: "info",
        code: "static-melody",
        track: t.name,
        message: `Over half of ${t.name}'s notes repeat the previous pitch.`,
      });
    if (leaps >= 3)
      issues.push({
        level: "info",
        code: "wide-leaps",
        track: t.name,
        message: `${t.name} leaps more than an octave ${leaps} times; balance big leaps with stepwise motion back.`,
      });
    if (longest > 4 * barTicks)
      issues.push({
        level: "info",
        code: "no-breath",
        track: t.name,
        message: `${t.name} plays over ${Math.floor(longest / barTicks)} bars without a rest; phrases of 2–4 bars with breaths read as phrases.`,
      });
  }

  // ---- sections: energy arc, contrast and layering
  const sections = song.sections?.length
    ? song.sections
    : [{ name: "Song", start: 0, bars: song.bars }];
  const sectionStats: SectionStats[] = sections.map((s) => {
    const { energy } = sectionEnergy(
      song,
      tracks,
      s.start * barTicks,
      (s.start + s.bars) * barTicks,
    );
    return {
      name: s.name,
      bars: [s.start + 1, s.start + s.bars] as [number, number],
      energy,
      planned: "energy" in s ? s.energy : undefined,
      tracks: tracks
        .filter((t) =>
          t.notes.some(
            (n) =>
              n.start >= s.start * barTicks &&
              n.start < (s.start + s.bars) * barTicks,
          ),
        )
        .map((t) => t.name),
    };
  });
  for (const s of sectionStats)
    if (!s.tracks.length)
      issues.push({
        level: "info",
        code: "silent-section",
        message: `${s.name} (bars ${s.bars[0]}-${s.bars[1]}) is silent.`,
      });
  if (sectionStats.length >= 3) {
    const es = sectionStats.map((s) => s.energy);
    if (Math.max(...es) - Math.min(...es) < 0.12)
      issues.push({
        level: "info",
        code: "flat-energy",
        message:
          "All sections have about the same intensity; add or drop layers, density and velocity to shape an arc.",
      });
    const planned = sectionStats.filter((s) => s.planned !== undefined);
    if (planned.length >= 3) {
      const off = planned.filter((a) =>
        planned.some(
          (b) => a.planned! - b.planned! >= 0.25 && a.energy + 0.03 < b.energy,
        ),
      );
      if (off.length)
        issues.push({
          level: "info",
          code: "energy-plan",
          message: `Measured intensity does not follow the planned energy: ${off.map((s) => `${s.name} planned ${s.planned} measured ${s.energy}`).join("; ")}.`,
        });
    }
    const always = tracks.filter(
      (t) =>
        t.notes.length && sectionStats.every((s) => s.tracks.includes(t.name)),
    );
    if (
      tracks.length >= 3 &&
      always.length === tracks.filter((t) => t.notes.length).length
    )
      issues.push({
        level: "info",
        code: "no-layering",
        message:
          "Every track plays in every section; leaving parts out of intros, verses or breakdowns creates contrast.",
      });
    // Different sections with identical content.
    const body = (s: SectionStats) =>
      tracks
        .map((t) =>
          t.notes
            .filter(
              (n) =>
                n.start >= (s.bars[0] - 1) * barTicks &&
                n.start < s.bars[1] * barTicks,
            )
            .map((n) => `${n.pitch}@${n.start - (s.bars[0] - 1) * barTicks}`)
            .join(","),
        )
        .join("|");
    const base = (name: string) => name.replace(/\s*\d+$/, "").toLowerCase();
    for (let i = 0; i < sectionStats.length; i++)
      for (let j = i + 1; j < sectionStats.length; j++) {
        const a = sectionStats[i],
          b = sectionStats[j];
        if (
          base(a.name) !== base(b.name) &&
          a.bars[1] - a.bars[0] === b.bars[1] - b.bars[0] &&
          a.tracks.length &&
          body(a) === body(b)
        )
          issues.push({
            level: "info",
            code: "duplicate-section",
            message: `${a.name} and ${b.name} are note-for-note identical.`,
          });
      }
  }

  // ---- register crowding between parts
  for (const s of sections) {
    const from = s.start * barTicks,
      to = (s.start + s.bars) * barTicks;
    const busy = pitched
      .filter((t) => roleOf(t, barTicks) !== "bass")
      .map((t) => {
        const inside = t.notes.filter((n) => n.start >= from && n.start < to);
        const ps = inside.map((n) => n.pitch).sort((a, b) => a - b);
        return {
          t,
          median: ps[ps.length >> 1],
          perBar: inside.length / s.bars,
        };
      })
      .filter((x) => x.perBar >= 4);
    for (let i = 0; i < busy.length; i++)
      for (let j = i + 1; j < busy.length; j++)
        if (
          Math.abs(busy[i].median - busy[j].median) <= 3 &&
          (busy[i].t.pan ?? 0) === (busy[j].t.pan ?? 0)
        )
          issues.push({
            level: "info",
            code: "masking",
            message: `${busy[i].t.name} and ${busy[j].t.name} are both busy around ${noteName(busy[i].median)} in ${s.name}; separate them by octave, pan, rhythm or cutoff.`,
          });
  }

  // ---- level estimate (the browser can also measure a render)
  let peak = 0;
  for (const t of audible(song)) {
    if (!t.notes.length) continue;
    let voices = 1;
    const sorted = [...t.notes].sort((a, b) => a.start - b.start);
    for (let i = 0; i < sorted.length; i++) {
      let k = 1;
      for (
        let j = i + 1;
        j < sorted.length &&
        sorted[j].start < sorted[i].start + sorted[i].length;
        j++
      )
        k++;
      voices = Math.max(voices, k);
    }
    const loud = Math.max(...t.notes.map((n) => n.velocity)) / 127;
    const gainLane = t.automation?.find((l) => l.target === "gain");
    const maxGain = gainLane?.points.length
      ? Math.max(t.gain, ...gainLane.points.map((p) => p.value))
      : t.gain;
    const makeup = t.compressor?.makeup ? 10 ** (t.compressor.makeup / 20) : 1;
    // Uncorrelated parts add by power, not amplitude.
    peak += (maxGain * makeup * loud * Math.sqrt(voices) * 0.7) ** 2;
  }
  peak = Math.round(Math.sqrt(peak) * 120) / 100;
  if (peak > 1.4)
    issues.push({
      level: "warn",
      code: "level",
      message: `Estimated summed peak ${peak} is high; the master limiter will squash it. Lower track gains (drums ~0.7, bass ~0.55, others 0.2–0.45).`,
    });
  else if (peak > 0 && peak < 0.3)
    issues.push({
      level: "info",
      code: "quiet",
      message: `Estimated level ${peak} is quiet; raise track gains.`,
    });
  const fit = totalDur
    ? Math.round((totalIn / totalDur) * 100) / 100
    : undefined;
  return {
    key: { declared: declared?.name, detected: detected?.name, fit },
    sections: sectionStats,
    tracks: stats,
    peak,
    issues,
  };
}

/** Compact text for the model. */
export function formatReport(r: Report) {
  const lines = [
    `Key: ${r.key.declared ? "declared " + r.key.declared + ", " : ""}notes suggest ${r.key.detected ?? "n/a"}${r.key.fit !== undefined ? `, ${Math.round(r.key.fit * 100)}% in key` : ""}.`,
    "Sections: " +
      r.sections
        .map(
          (s) =>
            `${s.name} ${s.bars[0]}-${s.bars[1]} energy ${s.energy}${s.planned !== undefined ? "/" + s.planned + " planned" : ""} [${s.tracks.join(", ") || "silent"}]`,
        )
        .join("; "),
    "Tracks: " +
      r.tracks
        .map(
          (t) =>
            `${t.name} (${t.instrument}, ${t.role}) ${t.notes} notes${t.range ? " " + noteName(t.range[0]) + "–" + noteName(t.range[1]) : ""}, ${t.perBar}/bar, vel ${t.velocity.mean}±${t.velocity.sd}`,
        )
        .join("; "),
    `Estimated peak ${r.peak}.`,
  ];
  if (!r.issues.length) lines.push("No issues found.");
  else
    lines.push(
      "Findings:",
      ...r.issues.map((i) => `- ${i.level} ${i.code}: ${i.message}`),
    );
  return lines.join("\n");
}
