//! Deterministic offline buffer synthesis and WAV/EQ DSP matching `web/instruments.ts`
//! and `web/audio.ts`, used by host-side Rustel 0.1.13 native export.

use std::{f64::consts::PI, path::Path};

/// Matches Rustel 0.1.13's native export sample rate so no resampling is needed.
pub const SAMPLE_RATE: u32 = 48_000;

/// General MIDI drum map in the exact tie-break order of `drumMap` in `web/instruments.ts`.
pub const DRUM_MAP: &[(&str, u8)] = &[
    ("kick", 36),
    ("rim", 37),
    ("snare", 38),
    ("clap", 39),
    ("snare2", 40),
    ("tom-floor", 41),
    ("hat", 42),
    ("tom-low", 45),
    ("pedal-hat", 44),
    ("open-hat", 46),
    ("tom-mid", 47),
    ("tom-high", 50),
    ("crash", 49),
    ("ride", 51),
    ("ride-bell", 53),
    ("tambourine", 54),
    ("cowbell", 56),
    ("shaker", 70),
    ("clave", 75),
];

/// Maps any MIDI pitch to the nearest supported drum sound name, matching `drumSound` in `web/instruments.ts`.
pub fn drum_sound(pitch: u8) -> &'static str {
    for &(name, p) in DRUM_MAP {
        if p == pitch {
            return name;
        }
    }
    let mut best = DRUM_MAP[0];
    let mut best_dist = best.1.abs_diff(pitch);
    for &entry in &DRUM_MAP[1..] {
        let dist = entry.1.abs_diff(pitch);
        if dist < best_dist {
            best = entry;
            best_dist = dist;
        }
    }
    best.0
}

pub fn has_sample_generator(instrument: &str) -> bool {
    matches!(
        instrument,
        "piano" | "guitar" | "bass" | "bell" | "mallet" | "drums" | "drum-machine"
    )
}

pub fn is_drums(instrument: &str) -> bool {
    matches!(instrument, "drums" | "drum-machine")
}

/// Tail release seconds matching `instrumentInfo[name].release` in `web/instruments.ts`.
pub fn release_seconds(instrument: &str) -> f64 {
    match instrument {
        "piano" => 0.25,
        "epiano" => 0.3,
        "organ" => 0.08,
        "strings" => 0.45,
        "pad" => 1.2,
        "brass" => 0.15,
        "lead" => 0.12,
        "pluck" => 0.2,
        "bell" => 0.4,
        "mallet" => 0.15,
        "guitar" => 0.12,
        "bass" | "synth-bass" => 0.08,
        "sub-bass" => 0.12,
        _ => 0.0,
    }
}

fn freq(pitch: u8) -> f64 {
    440.0 * 2.0_f64.powf((f64::from(pitch) - 69.0) / 12.0)
}

struct XorShift32(u32);
impl XorShift32 {
    fn new(seed: u32) -> Self {
        Self(if seed == 0 { 1 } else { seed })
    }
    fn next(&mut self) -> f64 {
        let mut s = self.0;
        s ^= s << 13;
        s ^= s >> 17;
        s ^= s << 5;
        self.0 = s;
        (f64::from(s) / 4_294_967_296.0) * 2.0 - 1.0
    }
}

#[derive(Clone, Copy)]
enum BiquadKind {
    Lowpass,
    Highpass,
    Bandpass,
}

fn biquad(data: &mut [f32], sr: f64, kind: BiquadKind, f: f64, q: f64) {
    let w = (2.0 * PI * f.min(sr * 0.45)) / sr;
    let cos = w.cos();
    let alpha = w.sin() / (2.0 * q);
    let (b0, b1, b2) = match kind {
        BiquadKind::Lowpass => ((1.0 - cos) / 2.0, 1.0 - cos, (1.0 - cos) / 2.0),
        BiquadKind::Highpass => ((1.0 + cos) / 2.0, -(1.0 + cos), (1.0 + cos) / 2.0),
        BiquadKind::Bandpass => (alpha, 0.0, -alpha),
    };
    let a0 = 1.0 + alpha;
    let a1 = -2.0 * cos;
    let a2 = 1.0 - alpha;
    let (mut x1, mut x2, mut y1, mut y2) = (0.0_f64, 0.0_f64, 0.0_f64, 0.0_f64);
    for sample in data.iter_mut() {
        let x = f64::from(*sample);
        let y = (b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2) / a0;
        x2 = x1;
        x1 = x;
        y2 = y1;
        y1 = y;
        *sample = y as f32;
    }
}

fn normalize(data: &mut [f32], peak: f32) {
    let mut max = 0.0_f32;
    for &v in data.iter() {
        max = max.max(v.abs());
    }
    if max > 0.0 {
        let scale = peak / max;
        for v in data.iter_mut() {
            *v *= scale;
        }
    }
}

fn partial(out: &mut [f32], sr: f64, f: f64, amp: f64, t60: f64, attack: f64) {
    if f >= sr * 0.45 || amp <= 0.0 {
        return;
    }
    let w = (2.0 * PI * f) / sr;
    let c = w.cos();
    let s = w.sin();
    let decay = (0.001_f64.ln() / (t60 * sr)).exp();
    let rise = if attack > 0.0 {
        1.0 / (attack * sr)
    } else {
        1.0
    };
    let mut x = 1.0_f64;
    let mut y = 0.0_f64;
    let mut a = amp;
    let mut env = if attack > 0.0 { 0.0 } else { 1.0 };
    let end = out.len().min((t60 * sr).ceil() as usize);
    for sample in &mut out[..end] {
        *sample += (y * a * env) as f32;
        let nx = x * c - y * s;
        y = x * s + y * c;
        x = nx;
        a *= decay;
        if env < 1.0 {
            env = (env + rise).min(1.0);
        }
    }
}

fn piano(sr: f64, pitch: u8) -> Vec<f32> {
    let f0 = freq(pitch);
    let base = (7.0 * 2.0_f64.powf(-(f64::from(pitch) - 36.0) / 22.0))
        .max(0.7)
        .min(9.0);
    let mut out = vec![0.0_f32; (sr * (base * 0.8 + 0.3).min(3.2)).ceil() as usize];
    let b = (0.00012 * 2.0_f64.powf((f64::from(pitch) - 21.0) / 14.0)).min(0.004);
    for n in 1..=24 {
        let nf = f64::from(n);
        let f = nf * f0 * (1.0 + b * nf * nf).sqrt();
        if f > (sr * 0.45).min(10_000.0) {
            break;
        }
        let strike = 0.35 + 0.65 * (PI * nf * 0.12).sin().abs();
        let amp = strike / nf.powf(0.95);
        let t60 = base / (1.0 + 0.28 * (nf - 1.0));
        partial(&mut out, sr, f * 1.0003, amp * 0.5, t60 * 0.6, 0.0);
        partial(&mut out, sr, f * 0.9997, amp * 0.3, t60 * 1.6, 0.0);
        if n <= 6 {
            partial(&mut out, sr, f, amp * 0.25, t60 * 0.35, 0.0);
        }
    }
    let mut rnd = XorShift32::new(u32::from(pitch) * 7919);
    let mut thump = vec![0.0_f32; (sr * 0.02).ceil() as usize];
    for (i, sample) in thump.iter_mut().enumerate() {
        *sample = (rnd.next() * (-(i as f64) / (sr * 0.003)).exp()) as f32;
    }
    biquad(
        &mut thump,
        sr,
        BiquadKind::Lowpass,
        (f0 * 6.0).min(6000.0),
        0.707,
    );
    for (i, &v) in thump.iter().enumerate() {
        if i < out.len() {
            out[i] += v * 0.15;
        }
    }
    normalize(&mut out, 0.7);
    out
}

fn plucked(sr: f64, pitch: u8, is_bass: bool) -> Vec<f32> {
    let f0 = freq(pitch);
    let seconds = if is_bass { 2.4 } else { 2.6 };
    let mut out = vec![0.0_f32; (sr * seconds).ceil() as usize];
    let period = sr / f0;
    let length = ((period - 0.5).floor() as usize).max(2);
    let d = period - (length as f64) - 0.5;
    let coefficient = (1.0 - d) / (1.0 + d);
    let t60 = if is_bass {
        2.2
    } else {
        (3.2 * 2.0_f64.powf(-(f64::from(pitch) - 40.0) / 30.0)).max(0.8)
    };
    let loss = 0.001_f64.powf(1.0 / (f0 * t60));
    let mut rnd = XorShift32::new(u32::from(pitch) * 104_729 + u32::from(is_bass));
    let mut line = vec![0.0_f32; length];
    for sample in &mut line {
        *sample = rnd.next() as f32;
    }
    biquad(
        &mut line,
        sr,
        BiquadKind::Lowpass,
        if is_bass {
            (f0 * 8.0).min(1800.0)
        } else {
            (f0 * 18.0).min(7000.0)
        },
        0.707,
    );
    let pick = ((length as f64) * if is_bass { 0.25 } else { 0.13 })
        .round()
        .max(1.0) as usize;
    let excitation: Vec<f32> = line
        .iter()
        .enumerate()
        .map(|(i, &v)| v - if i >= pick { line[i - pick] } else { 0.0 })
        .collect();
    line.copy_from_slice(&excitation);
    let mut index = 0_usize;
    let mut previous = 0.0_f64;
    let mut allpass_in = 0.0_f64;
    let mut allpass_out = 0.0_f64;
    for sample in &mut out {
        let current = f64::from(line[index]);
        let averaged = loss * 0.5 * (current + previous);
        previous = current;
        let tuned = coefficient * averaged + allpass_in - coefficient * allpass_out;
        allpass_in = averaged;
        allpass_out = tuned;
        line[index] = tuned as f32;
        *sample = current as f32;
        index = (index + 1) % length;
    }
    if is_bass {
        partial(&mut out, sr, f0, 0.6, 1.8, 0.004);
    }
    biquad(
        &mut out,
        sr,
        BiquadKind::Highpass,
        if is_bass { 30.0 } else { 70.0 },
        0.707,
    );
    normalize(&mut out, 0.7);
    out
}

fn bell(sr: f64, pitch: u8) -> Vec<f32> {
    let f0 = freq(pitch);
    let mut out = vec![0.0_f32; (sr * 3.0).ceil() as usize];
    let ratios = [1.0, 2.756, 5.404, 8.933, 13.34];
    let amps = [1.0, 0.45, 0.22, 0.1, 0.05];
    let decays = [2.8, 1.2, 0.6, 0.35, 0.2];
    let scale = 2.0_f64.powf(-(f64::from(pitch) - 72.0) / 24.0).max(0.5);
    for i in 0..ratios.len() {
        partial(
            &mut out,
            sr,
            f0 * ratios[i],
            amps[i],
            decays[i] * scale,
            0.0,
        );
    }
    partial(&mut out, sr, f0 * 1.002, 0.2, 2.4, 0.0);
    normalize(&mut out, 0.6);
    out
}

fn mallet(sr: f64, pitch: u8) -> Vec<f32> {
    let f0 = freq(pitch);
    let t = (1.6 * 2.0_f64.powf(-(f64::from(pitch) - 48.0) / 24.0)).max(0.35);
    let mut out = vec![0.0_f32; (sr * (t + 0.1)).ceil() as usize];
    partial(&mut out, sr, f0, 1.0, t, 0.0015);
    partial(&mut out, sr, f0 * 3.99, 0.32, t * 0.25, 0.001);
    partial(&mut out, sr, f0 * 9.9, 0.08, t * 0.08, 0.001);
    normalize(&mut out, 0.65);
    out
}

fn metallic(out: &mut [f32], sr: f64, scale: f64, amp: f32) {
    for &f in &[205.3_f64, 304.4, 369.6, 522.7, 540.0, 800.0] {
        let mut phase = 0.0_f64;
        let step = (f * scale) / sr;
        for sample in out.iter_mut() {
            phase = (phase + step) % 1.0;
            *sample += (if phase < 0.5 { amp } else { -amp }) / 6.0;
        }
    }
}

fn envelope(data: &mut [f32], sr: f64, decay: f64, attack: f64) {
    for (i, sample) in data.iter_mut().enumerate() {
        let t = (i as f64) / sr;
        let att = if attack > 0.0 {
            (t / attack).min(1.0)
        } else {
            1.0
        };
        *sample *= (att * (-t / decay).exp()) as f32;
    }
}

fn sweep(sr: f64, seconds: f64, from: f64, to: f64, bend: f64, decay: f64) -> Vec<f32> {
    let mut out = vec![0.0_f32; (sr * seconds).ceil() as usize];
    let mut phase = 0.0_f64;
    for (i, sample) in out.iter_mut().enumerate() {
        let t = (i as f64) / sr;
        phase += (to + (from - to) * (-t / bend).exp()) / sr;
        *sample = ((2.0 * PI * phase).sin() * (-t / decay).exp()) as f32;
    }
    out
}

fn noise_buffer(sr: f64, seconds: f64, seed: u32) -> Vec<f32> {
    let mut rnd = XorShift32::new(seed);
    let mut out = vec![0.0_f32; (sr * seconds).ceil() as usize];
    for sample in &mut out {
        *sample = rnd.next() as f32;
    }
    out
}

fn mix_into(target: &mut [f32], source: &[f32], amp: f32, offset: usize) {
    for (i, &v) in source.iter().enumerate() {
        let idx = i + offset;
        if idx >= target.len() {
            break;
        }
        target[idx] += v * amp;
    }
}

fn drum(sr: f64, pitch: u8, machine: bool) -> Vec<f32> {
    let sound = drum_sound(pitch);
    let seed = u32::from(pitch) * 31 + if machine { 7 } else { 0 };
    match sound {
        "kick" => {
            if machine {
                let mut out = sweep(sr, 1.3, 130.0, 47.0, 0.04, 0.5);
                for v in &mut out {
                    *v = (f64::from(*v) * 1.6).tanh() as f32;
                }
                let mut click = noise_buffer(sr, 0.01, seed);
                biquad(&mut click, sr, BiquadKind::Highpass, 2000.0, 0.707);
                envelope(&mut click, sr, 0.002, 0.0);
                mix_into(&mut out, &click, 0.3, 0);
                normalize(&mut out, 0.95);
                out
            } else {
                let mut out = sweep(sr, 0.5, 160.0, 52.0, 0.03, 0.18);
                let mut click = noise_buffer(sr, 0.02, seed);
                biquad(&mut click, sr, BiquadKind::Lowpass, 3500.0, 0.707);
                envelope(&mut click, sr, 0.004, 0.0);
                mix_into(&mut out, &click, 0.4, 0);
                normalize(&mut out, 0.95);
                out
            }
        }
        "snare" | "snare2" => {
            let mut tone = sweep(
                sr,
                0.3,
                if machine { 240.0 } else { 200.0 },
                if machine { 190.0 } else { 175.0 },
                0.02,
                0.07,
            );
            let tone2 = sweep(sr, 0.3, 340.0, 330.0, 0.02, 0.05);
            mix_into(&mut tone, &tone2, 0.5, 0);
            let mut hiss = noise_buffer(sr, 0.35, seed);
            biquad(
                &mut hiss,
                sr,
                BiquadKind::Highpass,
                if machine { 1800.0 } else { 1200.0 },
                0.707,
            );
            envelope(&mut hiss, sr, if machine { 0.11 } else { 0.16 }, 0.0);
            biquad(&mut hiss, sr, BiquadKind::Lowpass, 9000.0, 0.707);
            mix_into(&mut tone, &hiss, if machine { 1.4 } else { 1.1 }, 0);
            normalize(&mut tone, 0.9);
            tone
        }
        "clap" => {
            let mut out = vec![0.0_f32; (sr * 0.4).ceil() as usize];
            let mut burst = noise_buffer(sr, 0.4, seed);
            biquad(&mut burst, sr, BiquadKind::Bandpass, 1200.0, 0.8);
            let slice_len = ((sr * 0.37).ceil() as usize).min(burst.len());
            for &(delay, decay, amp) in &[
                (0.0, 0.006, 1.0_f32),
                (0.011, 0.006, 0.9),
                (0.022, 0.006, 0.8),
                (0.032, 0.13, 0.9),
            ] {
                let mut part = burst[..slice_len].to_vec();
                envelope(&mut part, sr, decay, 0.0);
                mix_into(&mut out, &part, amp, (delay * sr).round() as usize);
            }
            normalize(&mut out, 0.85);
            out
        }
        "rim" => {
            let mut out = sweep(sr, 0.08, 1700.0, 1600.0, 0.01, 0.012);
            let mut snap = noise_buffer(sr, 0.03, seed);
            biquad(&mut snap, sr, BiquadKind::Bandpass, 3000.0, 2.0);
            envelope(&mut snap, sr, 0.006, 0.0);
            mix_into(&mut out, &snap, 0.6, 0);
            normalize(&mut out, 0.7);
            out
        }
        "hat" | "pedal-hat" | "open-hat" => {
            let seconds = if sound == "open-hat" { 0.5 } else { 0.12 };
            let mut out = vec![0.0_f32; (sr * seconds).ceil() as usize];
            if machine {
                metallic(&mut out, sr, 1.7, 1.0);
            }
            let nb = noise_buffer(sr, seconds, seed);
            mix_into(&mut out, &nb, if machine { 0.5 } else { 1.0 }, 0);
            biquad(
                &mut out,
                sr,
                BiquadKind::Highpass,
                if machine { 7000.0 } else { 6000.0 },
                0.707,
            );
            biquad(&mut out, sr, BiquadKind::Highpass, 5000.0, 0.707);
            let dec = if sound == "open-hat" {
                0.16
            } else if sound == "pedal-hat" {
                0.025
            } else {
                0.04
            };
            envelope(&mut out, sr, dec, 0.0);
            normalize(&mut out, if sound == "pedal-hat" { 0.35 } else { 0.55 });
            out
        }
        "crash" | "ride" | "ride-bell" => {
            let seconds = if sound == "crash" { 2.2 } else { 1.4 };
            let mut out = vec![0.0_f32; (sr * seconds).ceil() as usize];
            metallic(
                &mut out,
                sr,
                if sound == "ride-bell" { 2.4 } else { 1.3 },
                if sound == "crash" { 0.6 } else { 1.0 },
            );
            let nb = noise_buffer(sr, seconds, seed);
            mix_into(&mut out, &nb, if sound == "crash" { 1.0 } else { 0.35 }, 0);
            biquad(
                &mut out,
                sr,
                BiquadKind::Highpass,
                if sound == "crash" { 3000.0 } else { 4500.0 },
                0.707,
            );
            let dec = if sound == "crash" {
                0.7
            } else if sound == "ride" {
                0.45
            } else {
                0.3
            };
            envelope(&mut out, sr, dec, 0.0);
            normalize(&mut out, if sound == "crash" { 0.6 } else { 0.45 });
            out
        }
        "tambourine" => {
            let mut out = noise_buffer(sr, 0.3, seed);
            biquad(&mut out, sr, BiquadKind::Highpass, 7000.0, 0.707);
            metallic(&mut out, sr, 4.0, 0.4);
            envelope(&mut out, sr, 0.07, 0.003);
            normalize(&mut out, 0.45);
            out
        }
        "shaker" => {
            let mut out = noise_buffer(sr, 0.15, seed);
            biquad(&mut out, sr, BiquadKind::Highpass, 6000.0, 0.707);
            envelope(&mut out, sr, 0.035, 0.012);
            normalize(&mut out, 0.35);
            out
        }
        "cowbell" => {
            let mut out = vec![0.0_f32; (sr * 0.4).ceil() as usize];
            for &f in &[587.0_f64, 845.0] {
                let mut phase = 0.0_f64;
                let step = f / sr;
                for sample in &mut out {
                    phase = (phase + step) % 1.0;
                    *sample += if phase < 0.5 { 0.5 } else { -0.5 };
                }
            }
            biquad(&mut out, sr, BiquadKind::Bandpass, 900.0, 1.5);
            envelope(&mut out, sr, 0.09, 0.0);
            normalize(&mut out, 0.5);
            out
        }
        "clave" => {
            let mut out = sweep(sr, 0.1, 2500.0, 2500.0, 1.0, 0.025);
            normalize(&mut out, 0.55);
            out
        }
        _ => {
            let f = 70.0 * 2.0_f64.powf((f64::from(pitch) - 41.0) / 9.0);
            let mut out = sweep(sr, 0.7, f * 1.7, f, 0.05, if machine { 0.28 } else { 0.22 });
            let mut stick = noise_buffer(sr, 0.05, seed);
            biquad(&mut stick, sr, BiquadKind::Lowpass, 2500.0, 0.707);
            envelope(&mut stick, sr, 0.01, 0.0);
            mix_into(&mut out, &stick, 0.25, 0);
            normalize(&mut out, 0.85);
            out
        }
    }
}

/// Synthesizes a mono sample buffer for one note of a buffer-based instrument.
pub fn render_sample(instrument: &str, pitch: u8, sr: u32) -> Option<Vec<f32>> {
    let srf = f64::from(sr);
    Some(match instrument {
        "piano" => piano(srf, pitch),
        "guitar" => plucked(srf, pitch, false),
        "bass" => plucked(srf, pitch, true),
        "bell" => bell(srf, pitch),
        "mallet" => mallet(srf, pitch),
        "drums" => drum(srf, pitch, false),
        "drum-machine" => drum(srf, pitch, true),
        _ => return None,
    })
}

fn float_to_i16(v: f32) -> i16 {
    let clamped = if v.abs() <= 0.95 {
        v
    } else {
        v.signum() * (0.95 + 0.05 * ((v.abs() - 0.95) / 0.05).tanh())
    };
    (clamped.clamp(-1.0, 1.0) * 32767.0).round() as i16
}

/// Writes a 16-bit mono PCM WAV file.
pub fn write_mono_wav(path: &Path, samples: &[f32], sr: u32) -> std::io::Result<()> {
    let data_bytes = (samples.len() * 2) as u32;
    let mut out = Vec::with_capacity(44 + data_bytes as usize);
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&(36 + data_bytes).to_le_bytes());
    out.extend_from_slice(b"WAVE");
    out.extend_from_slice(b"fmt ");
    out.extend_from_slice(&16_u32.to_le_bytes());
    out.extend_from_slice(&1_u16.to_le_bytes()); // PCM
    out.extend_from_slice(&1_u16.to_le_bytes()); // mono
    out.extend_from_slice(&sr.to_le_bytes());
    out.extend_from_slice(&(sr * 2).to_le_bytes());
    out.extend_from_slice(&2_u16.to_le_bytes());
    out.extend_from_slice(&16_u16.to_le_bytes());
    out.extend_from_slice(b"data");
    out.extend_from_slice(&data_bytes.to_le_bytes());
    for &s in samples {
        out.extend_from_slice(&float_to_i16(s).to_le_bytes());
    }
    std::fs::write(path, out)
}

pub struct StereoWav {
    pub sample_rate: u32,
    pub left: Vec<f32>,
    pub right: Vec<f32>,
}

/// Decodes a RIFF/WAVE file (16-bit PCM, 24-bit PCM, or 32-bit float; mono or stereo).
pub fn read_wav_stereo(bytes: &[u8]) -> Option<StereoWav> {
    if bytes.len() < 44 || &bytes[0..4] != b"RIFF" || &bytes[8..12] != b"WAVE" {
        return None;
    }
    let mut pos = 12;
    let mut audio_format = 0_u16;
    let mut channels = 0_u16;
    let mut sample_rate = 0_u32;
    let mut bits_per_sample = 0_u16;
    let mut data: Option<&[u8]> = None;
    while pos + 8 <= bytes.len() {
        let id = &bytes[pos..pos + 4];
        let size = u32::from_le_bytes(bytes[pos + 4..pos + 8].try_into().ok()?) as usize;
        pos += 8;
        if pos + size > bytes.len() {
            return None;
        }
        let chunk = &bytes[pos..pos + size];
        if id == b"fmt " && chunk.len() >= 16 {
            audio_format = u16::from_le_bytes([chunk[0], chunk[1]]);
            channels = u16::from_le_bytes([chunk[2], chunk[3]]);
            sample_rate = u32::from_le_bytes([chunk[4], chunk[5], chunk[6], chunk[7]]);
            bits_per_sample = u16::from_le_bytes([chunk[14], chunk[15]]);
        } else if id == b"data" {
            data = Some(chunk);
        }
        pos += size + (size & 1);
    }
    let raw = data?;
    if sample_rate == 0 || (channels != 1 && channels != 2) {
        return None;
    }
    let bytes_per_sample = usize::from(bits_per_sample / 8);
    let frame_size = bytes_per_sample * usize::from(channels);
    if frame_size == 0 || raw.len() % frame_size != 0 {
        return None;
    }
    let frames = raw.len() / frame_size;
    let mut left = Vec::with_capacity(frames);
    let mut right = Vec::with_capacity(frames);
    let decode = |slice: &[u8]| -> Option<f32> {
        match (audio_format, bits_per_sample) {
            (1, 16) => {
                let v = i16::from_le_bytes([slice[0], slice[1]]);
                Some(f32::from(v) / 32768.0)
            }
            (1, 24) => {
                let mut v = (i32::from(slice[0]))
                    | (i32::from(slice[1]) << 8)
                    | (i32::from(slice[2]) << 16);
                if (v & 0x80_0000) != 0 {
                    v |= !0xFF_FFFF;
                }
                Some((v as f32) / 8_388_608.0)
            }
            (3, 32) => Some(f32::from_le_bytes([slice[0], slice[1], slice[2], slice[3]])),
            _ => None,
        }
    };
    for frame in raw.chunks_exact(frame_size) {
        let l = decode(&frame[..bytes_per_sample])?;
        let r = if channels == 2 {
            decode(&frame[bytes_per_sample..])?
        } else {
            l
        };
        left.push(l);
        right.push(r);
    }
    Some(StereoWav {
        sample_rate,
        left,
        right,
    })
}

/// Encodes stereo f32 buffers into a 16-bit PCM WAV byte vector.
pub fn encode_stereo_wav(left: &[f32], right: &[f32], sr: u32) -> Vec<u8> {
    let frames = left.len().min(right.len());
    let data_bytes = (frames * 4) as u32;
    let mut out = Vec::with_capacity(44 + data_bytes as usize);
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&(36 + data_bytes).to_le_bytes());
    out.extend_from_slice(b"WAVE");
    out.extend_from_slice(b"fmt ");
    out.extend_from_slice(&16_u32.to_le_bytes());
    out.extend_from_slice(&1_u16.to_le_bytes());
    out.extend_from_slice(&2_u16.to_le_bytes());
    out.extend_from_slice(&sr.to_le_bytes());
    out.extend_from_slice(&(sr * 4).to_le_bytes());
    out.extend_from_slice(&4_u16.to_le_bytes());
    out.extend_from_slice(&16_u16.to_le_bytes());
    out.extend_from_slice(b"data");
    out.extend_from_slice(&data_bytes.to_le_bytes());
    for i in 0..frames {
        out.extend_from_slice(&float_to_i16(left[i]).to_le_bytes());
        out.extend_from_slice(&float_to_i16(right[i]).to_le_bytes());
    }
    out
}

fn apply_biquad_coeffs(data: &mut [f32], b0: f64, b1: f64, b2: f64, a0: f64, a1: f64, a2: f64) {
    let (mut x1, mut x2, mut y1, mut y2) = (0.0_f64, 0.0_f64, 0.0_f64, 0.0_f64);
    for sample in data.iter_mut() {
        let x = f64::from(*sample);
        let y = (b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2) / a0;
        x2 = x1;
        x1 = x;
        y2 = y1;
        y1 = y;
        *sample = y as f32;
    }
}

/// Applies the same 3-band EQ as `web/audio.ts`:
/// low shelf at 120 Hz, mid peaking at 1000 Hz (Q = 1), high shelf at 6000 Hz.
pub fn apply_eq_3band(
    left: &mut [f32],
    right: &mut [f32],
    sr: f64,
    low_db: f64,
    mid_db: f64,
    high_db: f64,
) {
    if low_db != 0.0 {
        let a = 10.0_f64.powf(low_db / 40.0);
        let w0 = 2.0 * PI * 120.0 / sr;
        let cos = w0.cos();
        let alpha = w0.sin() / 2.0_f64.sqrt(); // S = 1.0
        let two_sqrt_a_alpha = 2.0 * a.sqrt() * alpha;
        let b0 = a * ((a + 1.0) - (a - 1.0) * cos + two_sqrt_a_alpha);
        let b1 = 2.0 * a * ((a - 1.0) - (a + 1.0) * cos);
        let b2 = a * ((a + 1.0) - (a - 1.0) * cos - two_sqrt_a_alpha);
        let a0 = (a + 1.0) + (a - 1.0) * cos + two_sqrt_a_alpha;
        let a1 = -2.0 * ((a - 1.0) + (a + 1.0) * cos);
        let a2 = (a + 1.0) + (a - 1.0) * cos - two_sqrt_a_alpha;
        apply_biquad_coeffs(left, b0, b1, b2, a0, a1, a2);
        apply_biquad_coeffs(right, b0, b1, b2, a0, a1, a2);
    }
    if mid_db != 0.0 {
        let a = 10.0_f64.powf(mid_db / 40.0);
        let w0 = 2.0 * PI * 1000.0 / sr;
        let cos = w0.cos();
        let alpha = w0.sin() / 2.0; // Q = 1.0
        let b0 = 1.0 + alpha * a;
        let b1 = -2.0 * cos;
        let b2 = 1.0 - alpha * a;
        let a0 = 1.0 + alpha / a;
        let a1 = -2.0 * cos;
        let a2 = 1.0 - alpha / a;
        apply_biquad_coeffs(left, b0, b1, b2, a0, a1, a2);
        apply_biquad_coeffs(right, b0, b1, b2, a0, a1, a2);
    }
    if high_db != 0.0 {
        let a = 10.0_f64.powf(high_db / 40.0);
        let w0 = 2.0 * PI * 6000.0 / sr;
        let cos = w0.cos();
        let alpha = w0.sin() / 2.0_f64.sqrt(); // S = 1.0
        let two_sqrt_a_alpha = 2.0 * a.sqrt() * alpha;
        let b0 = a * ((a + 1.0) + (a - 1.0) * cos + two_sqrt_a_alpha);
        let b1 = -2.0 * a * ((a - 1.0) + (a + 1.0) * cos);
        let b2 = a * ((a + 1.0) + (a - 1.0) * cos - two_sqrt_a_alpha);
        let a0 = (a + 1.0) - (a - 1.0) * cos + two_sqrt_a_alpha;
        let a1 = 2.0 * ((a - 1.0) - (a + 1.0) * cos);
        let a2 = (a + 1.0) - (a - 1.0) * cos - two_sqrt_a_alpha;
        apply_biquad_coeffs(left, b0, b1, b2, a0, a1, a2);
        apply_biquad_coeffs(right, b0, b1, b2, a0, a1, a2);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn renders_all_buffer_instruments_with_energy() {
        for (inst, pitch) in [
            ("piano", 60),
            ("guitar", 52),
            ("bass", 40),
            ("bell", 72),
            ("mallet", 64),
            ("drums", 36),
            ("drums", 38),
            ("drums", 42),
            ("drums", 49),
            ("drum-machine", 36),
            ("drum-machine", 39),
        ] {
            let buf = render_sample(inst, pitch, SAMPLE_RATE).expect("generator");
            assert!(buf.len() > 1000, "{inst} {pitch} too short");
            let peak = buf.iter().fold(0.0_f32, |m, &v| m.max(v.abs()));
            assert!(peak > 0.25 && peak <= 1.0, "{inst} {pitch} peak {peak}");
        }
        assert!(render_sample("sine", 60, SAMPLE_RATE).is_none());
    }

    #[test]
    fn eq_3band_boosts_and_cuts_expected_frequencies() {
        let sr = 48_000.0;
        let make_sine = |freq: f64| -> Vec<f32> {
            (0..4800)
                .map(|i| (2.0 * PI * freq * (i as f64) / sr).sin() as f32 * 0.2)
                .collect()
        };
        let rms = |s: &[f32]| -> f64 {
            let sum: f64 = s[480..].iter().map(|&v| f64::from(v) * f64::from(v)).sum();
            (sum / (s.len() - 480) as f64).sqrt()
        };
        let mut l_low = make_sine(80.0);
        let mut r_low = l_low.clone();
        let base_low = rms(&l_low);
        apply_eq_3band(&mut l_low, &mut r_low, sr, 12.0, 0.0, 0.0);
        assert!(rms(&l_low) > base_low * 2.5);

        let mut l_mid = make_sine(1000.0);
        let mut r_mid = l_mid.clone();
        let base_mid = rms(&l_mid);
        apply_eq_3band(&mut l_mid, &mut r_mid, sr, 0.0, -12.0, 0.0);
        assert!(rms(&l_mid) < base_mid * 0.4);

        let mut l_high = make_sine(8000.0);
        let mut r_high = l_high.clone();
        let base_high = rms(&l_high);
        apply_eq_3band(&mut l_high, &mut r_high, sr, 0.0, 0.0, 12.0);
        assert!(rms(&l_high) > base_high * 2.5);
    }

    #[test]
    fn wav_roundtrip_preserves_stereo_channels() {
        let left = vec![0.0_f32, 0.25, -0.5, 0.75];
        let right = vec![-0.25_f32, 0.5, -0.75, 0.1];
        let wav = encode_stereo_wav(&left, &right, 48_000);
        let decoded = read_wav_stereo(&wav).expect("valid wav");
        assert_eq!(decoded.sample_rate, 48_000);
        assert_eq!(decoded.left.len(), 4);
        for i in 0..4 {
            assert!((decoded.left[i] - left[i]).abs() < 1e-3);
            assert!((decoded.right[i] - right[i]).abs() < 1e-3);
        }
    }
}
