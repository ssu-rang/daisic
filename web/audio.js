import { pure, stack } from "@strudel/core";
import { audible, BAR } from "./model.js";

/** Strudel schedules each track's note events; Web Audio synthesizes them. */
export function events(song, track) {
  const end = song.bars * BAR;
  if (!track.notes.length) return [];
  return stack(
    ...track.notes.map((n) =>
      pure(n).compress(n.start / end, (n.start + n.length) / end),
    ),
  ).queryArc(0, 1);
}

function voice(ctx, destination, instrument, pitch, peak, start, end) {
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
export async function render(song, onlyTrack) {
  const seconds = (song.bars * 240) / song.bpm;
  const ctx = new OfflineAudioContext(2, Math.ceil(44100 * seconds), 44100);
  const tracks = onlyTrack ? [onlyTrack] : audible(song);
  for (const track of tracks) {
    let destination = ctx.destination;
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
      const peak = ((track.gain / song.tracks.length) * e.value.velocity) / 127;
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

let preview;
/** Short live preview of one pitch, used by the piano roll. */
export function audition(instrument, pitch, velocity = 100) {
  preview ??= new AudioContext();
  void preview.resume();
  const t = preview.currentTime + 0.01;
  voice(
    preview,
    preview.destination,
    instrument,
    pitch,
    (0.25 * velocity) / 127,
    t,
    t + 0.35,
  );
}

/** 16-bit PCM WAV from every channel of the buffer, interleaved. */
export function wav(buffer) {
  const channels = Array.from(
      { length: buffer.numberOfChannels ?? 1 },
      (_, c) => buffer.getChannelData(c),
    ),
    frames = channels[0].length,
    count = channels.length,
    bytes = new ArrayBuffer(44 + frames * count * 2),
    view = new DataView(bytes);
  const tag = (offset, str) =>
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
