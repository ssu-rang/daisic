import { pure, stack } from "@strudel/core";
import type {
  AutomationLane,
  AutomationTarget,
  Song,
  Track,
} from "./model.ts";
import {
  audible,
  meterOf,
  sampleAutomation,
  songDuration,
} from "./model.ts";
import type { Bus } from "./instruments.ts";
import { createBus, info, playNote, prepare } from "./instruments.ts";

/** Strudel schedules each track's note events; Web Audio synthesizes them. */
export function events(song: Song, track: Track) {
  const end = song.bars * meterOf(song).barTicks;
  if (!track.notes.length) return [];
  return stack(
    ...track.notes.map((n) =>
      pure(n).compress(n.start / end, (n.start + n.length) / end),
    ),
  ).queryArc(0, 1);
}

function laneOf(
  track: Track,
  target: AutomationTarget,
): AutomationLane | undefined {
  return track.automation?.find(
    (l) => l.target === target && l.points.length > 0,
  );
}

function hasLowCut(track: Track) {
  return Boolean(track.eq?.lowCut);
}

function hasEq(track: Track) {
  return Boolean(track.eq && (track.eq.low || track.eq.mid || track.eq.high));
}

function hasComp(track: Track) {
  return Boolean(
    track.compressor &&
      (track.compressor.ratio > 1 || track.compressor.makeup),
  );
}

function sameTopology(a?: Track, b?: Track) {
  if (!a || !b) return false;
  return (
    hasLowCut(a) === hasLowCut(b) &&
    hasEq(a) === hasEq(b) &&
    hasComp(a) === hasComp(b)
  );
}

const dbToLinear = (db: number) => 10 ** (db / 20);

interface Channel {
  filter: BiquadFilterNode;
  hpf?: BiquadFilterNode;
  eqLow?: BiquadFilterNode;
  eqMid?: BiquadFilterNode;
  eqHigh?: BiquadFilterNode;
  comp?: DynamicsCompressorNode;
  makeup?: GainNode;
  pan: StereoPannerNode;
  fader: GainNode;
  mute: GainNode;
  reverb: GainNode;
  delay: GainNode;
}

/**
 * Track channel: cutoff filter, optional lowCut/3-band EQ/compressor, pan,
 * fader (track & automated gain) and mute gate, with post-fader effect sends.
 * Optional nodes are only wired when configured so untouched mixes stay exact.
 */
function channel(ctx: BaseAudioContext, bus: Bus, track: Track): Channel {
  const filter = ctx.createBiquadFilter(),
    pan = ctx.createStereoPanner(),
    fader = ctx.createGain(),
    mute = ctx.createGain(),
    reverb = ctx.createGain(),
    delay = ctx.createGain();
  fader.gain.value = track.gain;
  mute.gain.value = 1;
  reverb.gain.value = 0;
  delay.gain.value = 0;

  let head: AudioNode = filter;
  let hpf: BiquadFilterNode | undefined;
  if (hasLowCut(track)) {
    hpf = ctx.createBiquadFilter();
    hpf.type = "highpass";
    hpf.Q.value = 0.707;
    head = head.connect(hpf);
  }
  let eqLow: BiquadFilterNode | undefined,
    eqMid: BiquadFilterNode | undefined,
    eqHigh: BiquadFilterNode | undefined;
  if (hasEq(track)) {
    eqLow = ctx.createBiquadFilter();
    eqLow.type = "lowshelf";
    eqLow.frequency.value = 120;
    eqMid = ctx.createBiquadFilter();
    eqMid.type = "peaking";
    eqMid.frequency.value = 1000;
    eqMid.Q.value = 1;
    eqHigh = ctx.createBiquadFilter();
    eqHigh.type = "highshelf";
    eqHigh.frequency.value = 6000;
    head = head.connect(eqLow).connect(eqMid).connect(eqHigh);
  }
  let comp: DynamicsCompressorNode | undefined,
    makeup: GainNode | undefined;
  if (hasComp(track)) {
    comp = ctx.createDynamicsCompressor();
    makeup = ctx.createGain();
    head = head.connect(comp).connect(makeup);
  }
  head.connect(pan).connect(fader).connect(mute).connect(bus.input);
  mute.connect(reverb).connect(bus.reverb);
  mute.connect(delay).connect(bus.delay);
  return {
    filter,
    hpf,
    eqLow,
    eqMid,
    eqHigh,
    comp,
    makeup,
    pan,
    fader,
    mute,
    reverb,
    delay,
  };
}

function paramFor(lane: Channel, target: AutomationTarget): AudioParam {
  switch (target) {
    case "gain":
      return lane.fader.gain;
    case "cutoff":
      return lane.filter.frequency;
    case "pan":
      return lane.pan.pan;
    case "reverb":
      return lane.reverb.gain;
    case "delay":
      return lane.delay.gain;
  }
}

function staticValue(track: Track, target: AutomationTarget): number {
  switch (target) {
    case "gain":
      return track.gain;
    case "cutoff":
      return track.cutoff ?? 20000;
    case "pan":
      return track.pan ?? 0;
    case "reverb":
      return track.reverb ?? 0;
    case "delay":
      return track.delay ?? 0;
  }
}

function configure(lane: Channel, track: Track, at: number, smooth: number) {
  const set = (param: AudioParam, value: number) =>
    smooth
      ? param.setTargetAtTime(value, at, smooth)
      : param.setValueAtTime(value, at);
  const hasCutoff =
    track.cutoff !== undefined || Boolean(laneOf(track, "cutoff"));
  lane.filter.type = hasCutoff ? "lowpass" : "allpass";
  if (!laneOf(track, "cutoff")) set(lane.filter.frequency, track.cutoff ?? 20000);
  if (!laneOf(track, "pan")) set(lane.pan.pan, track.pan ?? 0);
  if (!laneOf(track, "gain")) set(lane.fader.gain, track.gain);
  if (!laneOf(track, "reverb")) set(lane.reverb.gain, track.reverb ?? 0);
  if (!laneOf(track, "delay")) set(lane.delay.gain, track.delay ?? 0);
  if (lane.hpf && track.eq?.lowCut) set(lane.hpf.frequency, track.eq.lowCut);
  if (lane.eqLow && lane.eqMid && lane.eqHigh) {
    set(lane.eqLow.gain, track.eq?.low ?? 0);
    set(lane.eqMid.gain, track.eq?.mid ?? 0);
    set(lane.eqHigh.gain, track.eq?.high ?? 0);
  }
  if (lane.comp && lane.makeup && track.compressor) {
    const c = track.compressor;
    set(lane.comp.threshold, c.threshold);
    set(lane.comp.ratio, c.ratio);
    set(lane.comp.attack, c.attack ?? 0.01);
    set(lane.comp.release, c.release ?? 0.15);
    set(lane.comp.knee, c.knee ?? 6);
    set(lane.makeup.gain, dbToLinear(c.makeup ?? 0));
  }
}

/** Schedules an automation lane for a single offline pass [0, seconds]. */
function scheduleOfflineAutomation(
  param: AudioParam,
  lane: AutomationLane,
  tickSec: number,
) {
  const pts = lane.points;
  if (!pts.length) return;
  param.setValueAtTime(pts[0].value, 0);
  if (pts[0].tick > 0) {
    param.setValueAtTime(pts[0].value, pts[0].tick * tickSec);
  }
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i],
      b = pts[i + 1];
    const tB = b.tick * tickSec;
    if (a.curve === "step" || b.tick === a.tick) {
      param.setValueAtTime(b.value, tB);
    } else if (a.curve === "exponential" && a.value > 0 && b.value > 0) {
      param.exponentialRampToValueAtTime(b.value, tB);
    } else {
      param.linearRampToValueAtTime(b.value, tB);
    }
  }
}

/** Schedules cycling automation ramps across a live lookahead window. */
function scheduleLiveAutomation(
  param: AudioParam,
  lane: AutomationLane,
  origin: number,
  seconds: number,
  tickSec: number,
  from: number,
  until: number,
  reset: boolean,
) {
  const pts = lane.points;
  if (!pts.length) return;
  if (reset) {
    param.cancelScheduledValues(from);
    const cycle0 = Math.floor((from - origin) / seconds);
    const posTicks = Math.max(0, (from - (origin + cycle0 * seconds)) / tickSec);
    param.setValueAtTime(sampleAutomation(lane, posTicks), from);
  }
  const firstCycle = Math.floor((from - origin) / seconds);
  for (
    let cycle = firstCycle;
    origin + cycle * seconds < until;
    cycle++
  ) {
    const base = origin + cycle * seconds;
    if (base >= from && base < until) {
      param.setValueAtTime(pts[0].value, base);
    }
    const t0 = base + pts[0].tick * tickSec;
    if (pts[0].tick > 0 && t0 >= from && t0 < until) {
      param.setValueAtTime(pts[0].value, t0);
    }
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i],
        b = pts[i + 1];
      const tA = base + a.tick * tickSec;
      const tB = base + b.tick * tickSec;
      if (tB <= from || tA >= until) continue;
      if (tA >= from || reset) {
        if (tA >= from && i > 0) {
          // Ensure clean anchor when preceding segment was a step.
          if (pts[i - 1].curve === "step") param.setValueAtTime(a.value, tA);
        }
        if (a.curve === "step" || b.tick === a.tick) {
          if (tB >= from && tB < until) param.setValueAtTime(b.value, tB);
        } else if (a.curve === "exponential" && a.value > 0 && b.value > 0) {
          param.exponentialRampToValueAtTime(b.value, tB);
        } else {
          param.linearRampToValueAtTime(b.value, tB);
        }
      }
    }
  }
}

function trackPeakGain(track: Track) {
  const gainLane = laneOf(track, "gain");
  return gainLane
    ? Math.max(track.gain, ...gainLane.points.map((p) => p.value))
    : track.gain;
}

/** Seconds of ring-out after the last bar: releases, reverb and delay tails. */
export function tail(tracks: Track[]) {
  let seconds = 0;
  for (const t of tracks) {
    if (!t.notes.length || !trackPeakGain(t)) continue;
    const hasRev = Boolean(
      t.reverb || laneOf(t, "reverb")?.points.some((p) => p.value > 0),
    );
    const hasDel = Boolean(
      t.delay || laneOf(t, "delay")?.points.some((p) => p.value > 0),
    );
    seconds = Math.max(
      seconds,
      info(t.instrument).release,
      hasRev ? 2.4 : 0,
      hasDel ? 1.6 : 0,
    );
  }
  return seconds;
}

/** Stereo render of the audible mix, or of one track regardless of mute. */
export async function render(song: Song, onlyTrack?: Track) {
  const seconds = songDuration(song);
  const totalTicks = song.bars * meterOf(song).barTicks;
  const tickSec = seconds / totalTicks;
  const tracks = onlyTrack ? [onlyTrack] : audible(song);
  const ctx = new OfflineAudioContext(
    2,
    Math.ceil(44100 * (seconds + tail(tracks))),
    44100,
  );
  const bus = createBus(ctx, song.bpm);
  prepare(ctx, tracks);
  for (const track of tracks) {
    if (!trackPeakGain(track)) continue;
    const lane = channel(ctx, bus, track);
    configure(lane, track, 0, 0);
    for (const auto of track.automation ?? []) {
      if (auto.points.length) {
        scheduleOfflineAutomation(paramFor(lane, auto.target), auto, tickSec);
      }
    }
    for (const e of events(song, track))
      playNote(
        ctx,
        lane.filter,
        track.instrument,
        e.value.pitch,
        e.value.velocity,
        Number(e.whole.begin) * seconds,
        Number(e.whole.end) * seconds,
      );
  }
  return ctx.startRendering();
}

/** Peak and RMS of rendered audio, measured rather than heard. */
export function measure(buffer: {
  numberOfChannels: number;
  getChannelData(channel: number): Float32Array;
}) {
  let peak = 0,
    sum = 0,
    count = 0,
    clipped = 0;
  for (let c = 0; c < buffer.numberOfChannels; c++)
    for (const v of buffer.getChannelData(c)) {
      const a = Math.abs(v);
      if (a > peak) peak = a;
      if (a >= 0.999) clipped++;
      sum += v * v;
      count++;
    }
  const db = (x: number) =>
    x > 0 ? Math.round(20 * Math.log10(x) * 10) / 10 : -Infinity;
  return {
    peakDb: db(peak),
    rmsDb: db(Math.sqrt(sum / Math.max(1, count))),
    clipped,
  };
}

/** Notes sorted by onset, cached per notes array, for windowed scheduling. */
const sorted = new WeakMap<Track["notes"], Track["notes"]>();
function byStart(notes: Track["notes"]) {
  let s = sorted.get(notes);
  if (!s) sorted.set(notes, (s = [...notes].sort((a, b) => a.start - b.start)));
  return s;
}

/** Schedule a short window ahead while keeping mixer controls live. */
export function liveMixer(ctx: AudioContext) {
  const bus = createBus(ctx, 120);
  const lanes: Channel[] = [];
  let previous: Song | undefined;
  function retire(lane: Channel) {
    lane.mute.gain.cancelScheduledValues(ctx.currentTime);
    lane.mute.gain.setTargetAtTime(0, ctx.currentTime, 0.003);
    setTimeout(() => lane.mute.disconnect(), 40);
  }
  return {
    schedule(
      song: Song,
      origin: number,
      start: number,
      until: number,
      seek: boolean,
    ) {
      const meter = meterOf(song);
      const seconds = songDuration(song);
      const tick = seconds / (song.bars * meter.barTicks);
      const sounding = audible(song);
      if (previous?.bpm !== song.bpm) bus.tempo(song.bpm);
      lanes.splice(song.tracks.length).forEach(retire);
      song.tracks.forEach((track, index) => {
        const prior = previous?.tracks[index];
        const meterChanged = previous?.meter !== song.meter;
        const changed =
          !prior ||
          previous?.bars !== song.bars ||
          previous?.bpm !== song.bpm ||
          meterChanged ||
          prior.notes !== track.notes ||
          prior.instrument !== track.instrument ||
          !sameTopology(prior, track);
        if (changed) prepare(ctx, [track]);
        if (changed && lanes[index]) retire(lanes[index]);
        const lane = changed
          ? (lanes[index] = channel(ctx, bus, track))
          : lanes[index];
        const from = changed ? ctx.currentTime : start;
        const isAudible = sounding.includes(track);
        if (changed) {
          lane.mute.gain.setValueAtTime(isAudible ? 1 : 0, ctx.currentTime);
        } else if (prior !== track || previous !== song) {
          lane.mute.gain.setTargetAtTime(
            isAudible ? 1 : 0,
            ctx.currentTime,
            0.005,
          );
        }
        const autoChanged =
          changed || seek || prior?.automation !== track.automation;
        if (
          changed ||
          prior.gain !== track.gain ||
          prior.pan !== track.pan ||
          prior.cutoff !== track.cutoff ||
          prior.reverb !== track.reverb ||
          prior.delay !== track.delay ||
          prior.eq !== track.eq ||
          prior.compressor !== track.compressor ||
          prior.automation !== track.automation
        ) {
          // If an automation lane was removed, cancel its scheduled values first.
          if (prior?.automation && prior.automation !== track.automation) {
            for (const old of prior.automation) {
              if (!laneOf(track, old.target)) {
                const p = paramFor(lane, old.target);
                p.cancelScheduledValues(ctx.currentTime);
                p.setTargetAtTime(
                  staticValue(track, old.target),
                  ctx.currentTime,
                  0.005,
                );
              }
            }
          }
          configure(lane, track, ctx.currentTime, changed ? 0 : 0.005);
        }
        for (const auto of track.automation ?? []) {
          if (auto.points.length) {
            scheduleLiveAutomation(
              paramFor(lane, auto.target),
              auto,
              origin,
              seconds,
              tick,
              from,
              until,
              autoChanged,
            );
          }
        }
        const notes = byStart(track.notes);
        for (
          let cycle = Math.floor((from - origin) / seconds);
          origin + cycle * seconds < until;
          cycle++
        ) {
          const base = origin + cycle * seconds;
          // Binary search the first note that starts inside the window.
          const late = (from - base) / tick;
          let lo = 0,
            hi = notes.length;
          while (lo < hi) {
            const mid = (lo + hi) >> 1;
            if (notes[mid].start < late) lo = mid + 1;
            else hi = mid;
          }
          for (let k = seek || changed ? 0 : lo; k < notes.length; k++) {
            const note = notes[k];
            const onset = base + note.start * tick,
              end = onset + note.length * tick;
            if (onset >= until) break;
            if (onset >= from || ((seek || changed) && end > from))
              playNote(
                ctx,
                lane.filter,
                track.instrument,
                note.pitch,
                note.velocity,
                Math.max(onset, from),
                end,
              );
          }
        }
      });
      previous = song;
    },
  };
}

let preview: AudioContext | undefined;
let previewBus: Bus | undefined;
/** Short live preview of one pitch, used by the piano roll. */
export async function audition(track: Track, pitch: number, velocity = 100) {
  preview ??= new AudioContext();
  previewBus ??= createBus(preview, 120);
  await preview.resume();
  const t = preview.currentTime + 0.01;
  const lane = channel(preview, previewBus, track);
  lane.fader.gain.value = track.gain;
  lane.mute.gain.value = 1;
  configure(lane, track, t, 0);
  playNote(
    preview,
    lane.filter,
    track.instrument,
    pitch,
    velocity,
    t,
    t + 0.35,
  );
  setTimeout(() => lane.mute.disconnect(), 4000);
}

/** 16-bit PCM WAV from every channel of the buffer, interleaved. */
export function wav(buffer: {
  numberOfChannels?: number;
  sampleRate: number;
  getChannelData(channel: number): Float32Array;
}) {
  const channels = Array.from(
      { length: buffer.numberOfChannels ?? 1 },
      (_, c) => buffer.getChannelData(c),
    ),
    frames = channels[0].length,
    count = channels.length,
    bytes = new ArrayBuffer(44 + frames * count * 2),
    view = new DataView(bytes);
  const tag = (offset: number, str: string) =>
    [...str].forEach((c, i) => view.setUint8(offset + i, c.charCodeAt(0)));
  tag(0, "RIFF");
  view.setUint32(4, bytes.byteLength - 8, true);
  tag(8, "WAVE");
  tag(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, count, true);
  view.setUint32(24, buffer.sampleRate, true);
  view.setUint32(28, buffer.sampleRate * 2 * count, true);
  view.setUint16(32, 2 * count, true);
  view.setUint16(34, 16, true);
  tag(36, "data");
  view.setUint32(40, frames * count * 2, true);
  for (let i = 0; i < frames; i++)
    for (let c = 0; c < count; c++)
      view.setInt16(
        44 + (i * count + c) * 2,
        Math.round(Math.max(-1, Math.min(1, channels[c][i])) * 32767),
        true,
      );
  return new Blob([bytes], { type: "audio/wav" });
}
