---
id: sound/mixing
title: Mixing in Daisic
summary: Gain staging, panning, per-track EQ and compressor, automation curves, reverb and delay amounts, avoiding masking and clipping
keywords: mix, mixing, balance, level, volume, loud, quiet, pan, stereo, wide, eq, lowcut, highpass, compression, compressor, automation, sweep, fade, reverb, delay, space, clipping, mastering, master, gain staging, 믹싱, 믹스, 밸런스, 볼륨, 패닝, 스테레오, 이큐, 컴프레서, 오토메이션, 자동화, 리버브, 딜레이, 공간감, 클리핑, 마스터링
related: sound/instruments, arrangement/roles
applies: any
---
Signal flow: each track has a low-pass cutoff, optional high-pass lowCut (20–1000 Hz), 3-band EQ (low shelf 120 Hz, mid peak 1 kHz, high shelf 6 kHz, ±18 dB), dynamics compressor (threshold, ratio, attack, release, knee, makeup), stereo pan, fader (gain 0–1) and post-fader reverb and delay sends; everything sums into a gentle master limiter. Any track also supports timeline automation curves for gain, cutoff, pan, reverb and delay (linear, exponential, or step).

Gain staging starting points (sum stays below the limiter for up to ~8 tracks): drums 0.6–0.75, bass 0.5–0.6, sub-bass 0.5–0.65, chords/keys 0.3–0.45, pads/strings 0.25–0.35, lead 0.3–0.45, plucks/arps 0.2–0.35, bells 0.15–0.25. With more tracks, lower everything by 10–20%. The lead and kick/snare should be the clearest elements.

Panning: kick, snare, bass, sub and lead centred. Spread supporting parts: keys −0.25, guitar +0.3, arp +0.4 with pad −0.2, counter-melody opposite the arp, percussion ±0.3–0.5.

Frequency space and EQ:
- Only one part below C3 at a time (bass or sub); apply eq.lowCut (80–150 Hz) on chords, pads, guitars and leads to clear bass mud.
- Carve 2–4 dB at mid (1 kHz) on pads/chords to let leads breathe, or gently boost high (+2 to +4 dB) on leads and hi-hats for air.
- Pads and strings behind the lead: cutoff 1500–3500 Hz.

Space & automation: dry low end, wetter top. Reverb makes parts distant; keep the lead less wet than the pad. Use automation curves via mix.automation for filter sweeps (cutoff opening into a chorus/drop), smooth volume fades (intro fade-in, outro fade-out), pan movement, or delay throws at phrase endings.

Dynamics: use per-track compression to glue drums (threshold −18 dB, ratio 3–4, attack 0.01, release 0.12), level bass (−16 dB, ratio 3–5), or tame spiky leads, alongside musical velocity variation. Lower gains rather than overloading the master limiter.

Loudness target: measured render peak around −1 to −3 dBFS and RMS between −20 and −12 dBFS.
