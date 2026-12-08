import { pure, stack } from "@strudel/core";
import type { Instrument, Song, Track } from "./model.ts";
import { audible, BAR } from "./model.ts";

/** Strudel schedules each track's note events; Web Audio synthesizes them. */
export function events(song: Song, track: Track) {
  const end = song.bars * BAR;
  if (!track.notes.length) return [];
  return stack(
    ...track.notes.map((n) =>
      pure(n).compress(n.start / end, (n.start + n.length) / end),
    ),
  ).queryArc(0, 1);
}

function voice(
  ctx: BaseAudioContext,
  destination: AudioNode,
  instrument: Instrument,
  pitch: number,
  peak: number,
  start: number,
  end: number,
) {
  const osc = ctx.createOscillator(),
    amp = ctx.createGain();
  osc.type = instrument;
  osc.frequency.value = 440 * 2 ** ((pitch - 69) / 12);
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
  osc.connect(amp).connect(destination);
  osc.start(start);
  osc.stop(end);
}

/** Stereo render of the audible mix, or of one track regardless of mute. */
export async function render(song: Song, onlyTrack?: Track) {
  const seconds = (song.bars * 240) / song.bpm;
  const ctx = new OfflineAudioContext(2, Math.ceil(44100 * seconds), 44100);
  const tracks = onlyTrack ? [onlyTrack] : audible(song);
  for (const track of tracks) {
    let destination: AudioNode = ctx.destination;
    if (track.pan) {
      const pan = ctx.createStereoPanner();
      pan.pan.value = track.pan;
      pan.connect(destination);
      destination = pan;
    }
    if (track.cutoff) {
      const filter = ctx.createBiquadFilter();
      filter.type = "lowpass";
      filter.frequency.value = track.cutoff;
      filter.connect(destination);
      destination = filter;
    }
    if (!track.gain) continue;
    for (const e of events(song, track)) {
      const peak = (track.gain * e.value.velocity) / 127;
      voice(
        ctx,
        destination,
        track.instrument,
        e.value.pitch,
        peak,
        Number(e.whole.begin) * seconds,
        Number(e.whole.end) * seconds,
      );
    }
  }
  return ctx.startRendering();
}

/** Schedule a short window ahead while keeping mixer controls live. */
export function liveMixer(ctx: AudioContext) {
  function channel() {
    const gain = ctx.createGain(),
      pan = ctx.createStereoPanner(),
      filter = ctx.createBiquadFilter();
    filter.connect(pan).connect(gain).connect(ctx.destination);
    return { gain, pan, filter };
  }
  const lanes: ReturnType<typeof channel>[] = [];
  let previous: Song | undefined;
  function retire(lane: ReturnType<typeof channel>) {
    lane.gain.gain.cancelScheduledValues(ctx.currentTime);
    lane.gain.gain.setTargetAtTime(0, ctx.currentTime, 0.003);
    setTimeout(() => lane.gain.disconnect(), 40);
  }
  return {
    schedule(
      song: Song,
      origin: number,
      start: number,
      until: number,
      seek: boolean,
    ) {
      const seconds = (song.bars * 240) / song.bpm;
      const tick = seconds / (song.bars * BAR);
      const sounding = audible(song);
      lanes.splice(song.tracks.length).forEach(retire);
      song.tracks.forEach((track, index) => {
        const prior = previous?.tracks[index];
        const changed =
          !prior ||
          previous?.bars !== song.bars ||
          previous?.bpm !== song.bpm ||
          prior.notes !== track.notes ||
          prior.instrument !== track.instrument;
        if (changed && lanes[index]) retire(lanes[index]);
        const lane = changed ? (lanes[index] = channel()) : lanes[index];
        const from = changed ? ctx.currentTime : start;
        if (changed || prior !== track || previous !== song) {
          lane.gain.gain.setTargetAtTime(
            sounding.includes(track) ? track.gain : 0,
            ctx.currentTime,
            0.005,
          );
        }
        if (changed || prior.pan !== track.pan)
          lane.pan.pan.setTargetAtTime(track.pan ?? 0, ctx.currentTime, 0.005);
        if (changed || prior.cutoff !== track.cutoff) {
          lane.filter.type = track.cutoff ? "lowpass" : "allpass";
          lane.filter.frequency.setTargetAtTime(
            track.cutoff ?? 20000,
            ctx.currentTime,
            0.005,
          );
        }
        for (
          let cycle = Math.floor((from - origin) / seconds);
          origin + cycle * seconds < until;
          cycle++
        ) {
          const base = origin + cycle * seconds;
          for (const note of track.notes) {
            const onset = base + note.start * tick,
              end = onset + note.length * tick;
            if (
              (onset >= from || ((seek || changed) && end > from)) &&
              onset < until
            )
              voice(
                ctx,
                lane.filter,
                track.instrument,
                note.pitch,
                note.velocity / 127,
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
/** Short live preview of one pitch, used by the piano roll. */
export async function audition(track: Track, pitch: number, velocity = 100) {
  preview ??= new AudioContext();
  await preview.resume();
  const t = preview.currentTime + 0.01;
  const pan = preview.createStereoPanner();
  pan.pan.value = track.pan ?? 0;
  pan.connect(preview.destination);
  const filter = preview.createBiquadFilter();
  filter.type = track.cutoff ? "lowpass" : "allpass";
  filter.frequency.value = track.cutoff ?? 20000;
  filter.connect(pan);
  voice(
    preview,
    filter,
    track.instrument,
    pitch,
    (track.gain * velocity) / 127,
    t,
    t + 0.35,
  );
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
