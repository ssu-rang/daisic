use crate::synth;
use axum::{
    Json,
    extract::State,
    http::{StatusCode, header},
    response::IntoResponse,
};
use serde::Deserialize;
use std::{
    collections::HashSet,
    path::{Path, PathBuf},
    sync::Arc,
    time::Duration,
};
use tokio::{process::Command, sync::Semaphore};

#[derive(Clone)]
pub struct Engine {
    pub binary: Option<PathBuf>,
    pub slots: Arc<Semaphore>,
}
pub async fn capabilities(State(engine): State<Engine>) -> Json<bool> {
    Json(engine.binary.is_some())
}

/// Ticks per 4/4 bar; 24 per quarter note, as in web/model.ts.
const BAR: u32 = 96;
const MAX_BAR_TICKS: u32 = 192;
const MAX_BARS: u16 = 128;
const MAX_TRACKS: usize = 16;
const MAX_NOTES: usize = 4096;
const MAX_AUTOMATION_POINTS: usize = 256;

const AUTO_HELPER: &str = "const auto=(p,b,e)=>signal(t=>{const x=Math.max(0,Math.min(e,t*b));if(x<=p[0][0])return p[0][1];for(let i=0;i<p.length-1;i++){const[a,v,m]=p[i],[c,w]=p[i+1];if(x<=c){if(m===2||c===a)return v;const u=(x-a)/(c-a);return m===1&&v>0&&w>0?v*Math.pow(w/v,u):v+(w-v)*u;}}return p[p.length-1][1];});\n";

fn parse_meter(text: &str) -> Option<(u32, u32, u32, u32)> {
    let mut parts = text.trim().split('/');
    let num_s = parts.next()?.trim();
    let den_s = parts.next()?.trim();
    if parts.next().is_some() || num_s.is_empty() || den_s.is_empty() {
        return None;
    }
    if num_s.len() > 2 || den_s.len() > 2 {
        return None;
    }
    let num: u32 = num_s.parse().ok()?;
    let den: u32 = den_s.parse().ok()?;
    if !(1..=16).contains(&num) || !matches!(den, 2 | 4 | 8 | 16) {
        return None;
    }
    let beat_ticks = BAR / den;
    let bar_ticks = num * beat_ticks;
    if bar_ticks > MAX_BAR_TICKS {
        return None;
    }
    Some((num, den, beat_ticks, bar_ticks))
}

/// Strudel synthesis chain for every melodic instrument, matching `strudelVoice` in web/model.ts.
fn strudel_voice(instrument: &str) -> Option<Option<&'static str>> {
    Some(match instrument {
        "sine" => Some(r#".s("sine")"#),
        "triangle" => Some(r#".s("triangle")"#),
        "sawtooth" => Some(r#".s("sawtooth")"#),
        "square" => Some(r#".s("square")"#),
        "piano" => Some(r#".s("piano").release(0.25)"#),
        "epiano" => Some(
            r#".s("sine").fm(3).fmh(1).fmdecay(0.5).attack(0.002).decay(2.2).sustain(0.12).release(0.3)"#,
        ),
        "organ" => Some(
            r#".s("sine").fm(1.2).fmh(2).attack(0.006).decay(0.1).sustain(1).release(0.08).vib(6.2).vibmod(0.06)"#,
        ),
        "strings" => Some(
            r#".s("supersaw").attack(0.18).decay(0.4).sustain(0.85).release(0.45).lpf(1400).lpq(0.5).lpenv(2).lpattack(0.15).lpdecay(0.6).vib(5.2).vibmod(0.09)"#,
        ),
        "pad" => Some(
            r#".s("supersaw").attack(0.7).decay(1.2).sustain(0.8).release(1.2).lpf(700).lpq(0.8).lpenv(2).lpattack(0.6).lpdecay(1.6)"#,
        ),
        "brass" => Some(
            r#".s("supersaw").attack(0.04).decay(0.3).sustain(0.75).release(0.15).lpf(450).lpq(1.2).lpenv(4).lpattack(0.07).lpdecay(0.35).vib(5).vibmod(0.06)"#,
        ),
        "lead" => Some(
            r#".s("supersaw").attack(0.006).decay(0.25).sustain(0.8).release(0.12).lpf(1800).lpq(2).lpenv(3).lpdecay(0.3).vib(5.6).vibmod(0.14)"#,
        ),
        "pluck" => Some(
            r#".s("supersaw").attack(0.002).decay(0.35).sustain(0).release(0.2).lpf(250).lpq(3).lpenv(6).lpdecay(0.16)"#,
        ),
        "bell" => Some(
            r#".s("sine").fm(2.5).fmh(2.756).fmdecay(0.6).attack(0.001).decay(1.8).sustain(0).release(0.4)"#,
        ),
        "mallet" => Some(
            r#".s("sine").fm(1.2).fmh(3.99).fmdecay(0.18).attack(0.0015).decay(0.9).sustain(0).release(0.15)"#,
        ),
        "guitar" => Some(
            r#".s("triangle").attack(0.002).decay(1.4).sustain(0).release(0.12).lpf(2800).lpenv(3).lpdecay(0.25)"#,
        ),
        "bass" => Some(
            r#".s("triangle").attack(0.003).decay(1.2).sustain(0.25).release(0.08).lpf(900).lpenv(2).lpdecay(0.2)"#,
        ),
        "synth-bass" => Some(
            r#".s("sawtooth").attack(0.003).decay(0.3).sustain(0.7).release(0.08).lpf(160).lpq(5).lpenv(5).lpdecay(0.16)"#,
        ),
        "sub-bass" => Some(r#".s("sine").attack(0.008).decay(0.4).sustain(0.9).release(0.12)"#),
        "drums" | "drum-machine" => None,
        _ => return None,
    })
}

#[cfg(test)]
fn strudel_drum(pitch: u8, machine: bool) -> String {
    let voice = match synth::drum_sound(pitch) {
        "kick" => "bd",
        "rim" => "rim",
        "snare" | "snare2" => "sd",
        "clap" => "cp",
        "tom-floor" | "tom-low" => "lt",
        "hat" | "pedal-hat" => "hh",
        "open-hat" => "oh",
        "tom-mid" => "mt",
        "tom-high" => "ht",
        "crash" => "cr",
        "ride" | "ride-bell" => "rd",
        "tambourine" => "tb",
        "cowbell" => "cb",
        "shaker" => "sh",
        "clave" => "clave",
        _ => "bd",
    };
    let tr808 = matches!(
        voice,
        "bd" | "sd" | "hh" | "oh" | "cp" | "rim" | "cr" | "cb" | "lt" | "mt" | "ht" | "sh"
    );
    if machine && tr808 {
        format!(r#"s("{voice}").bank("RolandTR808")"#)
    } else {
        format!(r#"s("{voice}")"#)
    }
}

fn local_bank_name(instrument: &str, pitch: u8) -> Option<String> {
    let prefix = match instrument {
        "piano" => "dpiano",
        "guitar" => "dguitar",
        "bass" => "dbass",
        "bell" => "dbell",
        "mallet" => "dmallet",
        "drums" => "ddrum",
        "drum-machine" => "ddm",
        _ => return None,
    };
    Some(format!("{prefix}{pitch}"))
}

fn fmt_num(v: f64, digits: i32) -> String {
    let factor = 10_f64.powi(digits);
    let rounded = (v * factor).round() / factor;
    let rounded = if rounded == 0.0 { 0.0 } else { rounded };
    format!("{rounded}")
}

fn automation_bounds(target: &str) -> Option<(f64, f64)> {
    Some(match target {
        "cutoff" => (40.0, 20000.0),
        "pan" => (-1.0, 1.0),
        "gain" | "reverb" | "delay" => (0.0, 1.0),
        _ => return None,
    })
}

#[derive(Deserialize, Clone)]
pub struct Song {
    bpm: u16,
    bars: u16,
    meter: Option<String>,
    tracks: Vec<Track>,
}

#[derive(Deserialize, Clone)]
struct TrackEq {
    low: Option<f64>,
    mid: Option<f64>,
    high: Option<f64>,
    #[serde(rename = "lowCut")]
    low_cut: Option<u16>,
}

#[derive(Deserialize, Clone)]
struct TrackCompressor {
    threshold: f64,
    ratio: f64,
    attack: Option<f64>,
    release: Option<f64>,
    knee: Option<f64>,
    makeup: Option<f64>,
}

#[derive(Deserialize, Clone)]
struct AutomationPoint {
    tick: u32,
    value: f64,
    curve: Option<String>,
}

#[derive(Deserialize, Clone)]
struct AutomationLane {
    target: String,
    points: Vec<AutomationPoint>,
}

#[derive(Deserialize, Clone)]
struct Track {
    instrument: String,
    gain: f64,
    pan: Option<f64>,
    cutoff: Option<u16>,
    reverb: Option<f64>,
    delay: Option<f64>,
    eq: Option<TrackEq>,
    compressor: Option<TrackCompressor>,
    automation: Option<Vec<AutomationLane>>,
    #[serde(default)]
    mute: bool,
    #[serde(default)]
    solo: bool,
    notes: Vec<Note>,
}

#[derive(Deserialize, Clone)]
struct Note {
    pitch: u8,
    start: u32,
    length: u32,
    velocity: u8,
}

fn auto_expr(
    lane: &AutomationLane,
    bar_ticks: u32,
    end: u32,
    map_val: Option<fn(f64) -> f64>,
) -> String {
    let encoded = lane
        .points
        .iter()
        .map(|p| {
            let val = match map_val {
                Some(f) => f(p.value),
                None => p.value,
            };
            let mode = match p.curve.as_deref() {
                Some("exponential") => 1,
                Some("step") => 2,
                _ => 0,
            };
            format!("[{},{},{}]", p.tick, fmt_num(val, 6), mode)
        })
        .collect::<Vec<_>>()
        .join(",");
    format!("auto([{encoded}],{bar_ticks},{end})")
}

struct NativePlan {
    source: String,
    uses_local_samples: bool,
    needs_tail: bool,
    needs_stems: bool,
    track_eqs: Vec<Option<(f64, f64, f64)>>,
}

impl Song {
    fn validate_and_bar_ticks(&self) -> Option<u32> {
        if !(40..=240).contains(&self.bpm)
            || !(1..=MAX_BARS).contains(&self.bars)
            || !(1..=MAX_TRACKS).contains(&self.tracks.len())
        {
            return None;
        }
        let bar_ticks = match self.meter.as_deref() {
            Some(m) => parse_meter(m)?.3,
            None => BAR,
        };
        let end = u32::from(self.bars) * bar_ticks;
        for t in &self.tracks {
            if strudel_voice(&t.instrument).is_none()
                || !t.gain.is_finite()
                || !(0.0..=1.0).contains(&t.gain)
                || t.pan
                    .is_some_and(|p| !p.is_finite() || !(-1.0..=1.0).contains(&p))
                || t.cutoff.is_some_and(|v| !(40..=20000).contains(&v))
                || t.reverb
                    .is_some_and(|v| !v.is_finite() || !(0.0..=1.0).contains(&v))
                || t.delay
                    .is_some_and(|v| !v.is_finite() || !(0.0..=1.0).contains(&v))
                || t.notes.len() > MAX_NOTES
                || t.notes.iter().any(|n| {
                    n.pitch > 108
                        || n.length == 0
                        || !(1..=127).contains(&n.velocity)
                        || n.start.checked_add(n.length).is_none_or(|e| e > end)
                })
            {
                return None;
            }
            if let Some(eq) = &t.eq {
                for band in [eq.low, eq.mid, eq.high].into_iter().flatten() {
                    if !band.is_finite() || !(-18.0..=18.0).contains(&band) {
                        return None;
                    }
                }
                if eq.low_cut.is_some_and(|v| !(20..=1000).contains(&v)) {
                    return None;
                }
            }
            if let Some(c) = &t.compressor {
                if !c.threshold.is_finite()
                    || !(-60.0..=0.0).contains(&c.threshold)
                    || !c.ratio.is_finite()
                    || !(1.0..=20.0).contains(&c.ratio)
                    || c.attack
                        .is_some_and(|v| !v.is_finite() || !(0.001..=0.2).contains(&v))
                    || c.release
                        .is_some_and(|v| !v.is_finite() || !(0.02..=1.0).contains(&v))
                    || c.knee
                        .is_some_and(|v| !v.is_finite() || !(0.0..=40.0).contains(&v))
                    || c.makeup
                        .is_some_and(|v| !v.is_finite() || !(-12.0..=24.0).contains(&v))
                {
                    return None;
                }
            }
            if let Some(lanes) = &t.automation {
                if lanes.len() > 5 {
                    return None;
                }
                let mut seen = HashSet::new();
                for lane in lanes {
                    let (lo, hi) = automation_bounds(&lane.target)?;
                    if !seen.insert(lane.target.as_str())
                        || lane.points.is_empty()
                        || lane.points.len() > MAX_AUTOMATION_POINTS
                    {
                        return None;
                    }
                    let mut prev_tick: Option<u32> = None;
                    for p in &lane.points {
                        if p.tick > end
                            || prev_tick.is_some_and(|pt| p.tick < pt)
                            || !p.value.is_finite()
                            || !(lo..=hi).contains(&p.value)
                            || p.curve
                                .as_deref()
                                .is_some_and(|c| !matches!(c, "linear" | "exponential" | "step"))
                        {
                            return None;
                        }
                        prev_tick = Some(p.tick);
                    }
                }
            }
        }
        Some(bar_ticks)
    }

    fn format_track_chain(
        &self,
        t: &Track,
        bar_ticks: u32,
        end: u32,
        delay_time: &str,
        notes: String,
        voice: String,
        orbit: Option<usize>,
    ) -> String {
        let lane_of = |target: &str| -> Option<&AutomationLane> {
            t.automation
                .as_deref()?
                .iter()
                .find(|l| l.target == target && !l.points.is_empty())
        };
        let gain_lane = lane_of("gain");
        let pan_lane = lane_of("pan");
        let cutoff_lane = lane_of("cutoff");
        let reverb_lane = lane_of("reverb");
        let delay_lane = lane_of("delay");

        let pre_gain = if gain_lane.is_some() {
            String::new()
        } else {
            format!(".gain({})", t.gain)
        };
        let pre_pan = match t.pan {
            Some(p) if pan_lane.is_none() && p != 0.0 => {
                format!(".pan({})", fmt_num((p + 1.0) / 2.0, 12))
            }
            _ => String::new(),
        };
        let post_gain = gain_lane
            .map(|l| format!(".gain({})", auto_expr(l, bar_ticks, end, None)))
            .unwrap_or_default();
        let post_pan = pan_lane
            .map(|l| {
                format!(
                    ".pan({})",
                    auto_expr(l, bar_ticks, end, Some(|v| (v + 1.0) / 2.0))
                )
            })
            .unwrap_or_default();
        let cutoff = if let Some(l) = cutoff_lane {
            format!(".lpf({})", auto_expr(l, bar_ticks, end, None))
        } else if let Some(v) = t.cutoff {
            format!(".lpf({v})")
        } else {
            String::new()
        };
        let low_cut =
            t.eq.as_ref()
                .and_then(|e| e.low_cut)
                .map(|v| format!(".hpf({v})"))
                .unwrap_or_default();
        let reverb = if let Some(l) = reverb_lane {
            format!(".room({})", auto_expr(l, bar_ticks, end, None))
        } else if let Some(v) = t.reverb.filter(|&v| v > 0.0) {
            format!(".room({})", fmt_num(v, 6))
        } else {
            String::new()
        };
        let delay = if let Some(l) = delay_lane {
            format!(
                ".delay({}).delaytime({delay_time}).delayfeedback(0.38)",
                auto_expr(l, bar_ticks, end, None)
            )
        } else if let Some(v) = t.delay.filter(|&v| v > 0.0) {
            format!(
                ".delay({}).delaytime({delay_time}).delayfeedback(0.38)",
                fmt_num(v, 6)
            )
        } else {
            String::new()
        };
        let comp = match &t.compressor {
            Some(c) => {
                let mut s = format!(
                    ".compressor(\"{}:{}:{}:{}:{}\")",
                    fmt_num(c.threshold, 6),
                    fmt_num(c.ratio, 6),
                    fmt_num(c.knee.unwrap_or(6.0), 6),
                    fmt_num(c.attack.unwrap_or(0.01), 6),
                    fmt_num(c.release.unwrap_or(0.15), 6),
                );
                if let Some(m) = c.makeup.filter(|&v| v != 0.0) {
                    s.push_str(&format!(".postgain({})", fmt_num(10_f64.powf(m / 20.0), 4)));
                }
                s
            }
            None => String::new(),
        };
        let orbit_chain = orbit.map(|k| format!(".orbit({k})")).unwrap_or_default();
        format!(
            "  stack({notes}){voice}{pre_gain}{pre_pan}.slow({}){post_gain}{post_pan}{cutoff}{low_cut}{reverb}{delay}{comp}{orbit_chain}",
            self.bars
        )
    }

    /// Same Strudel text as score() in web/model.ts.
    #[cfg(test)]
    pub fn score(&self) -> Option<String> {
        let bar_ticks = self.validate_and_bar_ticks()?;
        let end = u32::from(self.bars) * bar_ticks;
        let cps_denom = (bar_ticks * 5) / 2;
        let delay_time = fmt_num((45.0 / f64::from(self.bpm)).min(1.9), 4);
        let solo = self.tracks.iter().any(|t| t.solo);
        let audible: Vec<&Track> = self
            .tracks
            .iter()
            .filter(|t| !t.mute && (!solo || t.solo) && !t.notes.is_empty())
            .collect();
        let has_auto = audible.iter().any(|t| {
            t.automation
                .as_deref()
                .is_some_and(|ls| ls.iter().any(|l| !l.points.is_empty()))
        });
        let mut lanes = Vec::with_capacity(audible.len());
        for t in audible {
            let drums = synth::is_drums(&t.instrument);
            let machine = t.instrument == "drum-machine";
            let notes = t
                .notes
                .iter()
                .map(|n| {
                    if drums {
                        format!(
                            "{}.velocity({}/127).compress({}/{end},{}/{end})",
                            strudel_drum(n.pitch, machine),
                            n.velocity,
                            n.start,
                            n.start + n.length
                        )
                    } else {
                        format!(
                            "note({}).velocity({}/127).compress({}/{end},{}/{end})",
                            n.pitch,
                            n.velocity,
                            n.start,
                            n.start + n.length
                        )
                    }
                })
                .collect::<Vec<_>>()
                .join(", ");
            let voice = if drums {
                String::new()
            } else {
                strudel_voice(&t.instrument)
                    .flatten()
                    .unwrap_or(r#".s("sine")"#)
                    .to_string()
            };
            lanes.push(self.format_track_chain(t, bar_ticks, end, &delay_time, notes, voice, None));
        }
        let body = if lanes.is_empty() {
            "silence".to_string()
        } else {
            format!("stack(\n{}\n)", lanes.join(",\n"))
        };
        Some(format!(
            "setcps({}/{cps_denom})\n{}{body}",
            self.bpm,
            if has_auto { AUTO_HELPER } else { "" }
        ))
    }

    /// Generates local offline samples matching `web/instruments.ts` and builds a native
    /// Rustel 0.1.13 score with full 20-instrument, drum kit, FX, automation, and stem EQ support.
    fn native_plan(&self, samples_dir: &Path) -> Result<NativePlan, ()> {
        let bar_ticks = self.validate_and_bar_ticks().ok_or(())?;
        let end = u32::from(self.bars) * bar_ticks;
        let cps_denom = (bar_ticks * 5) / 2;
        let delay_time = fmt_num((45.0 / f64::from(self.bpm)).min(1.9), 4);
        let solo = self.tracks.iter().any(|t| t.solo);
        let audible: Vec<&Track> = self
            .tracks
            .iter()
            .filter(|t| !t.mute && (!solo || t.solo) && !t.notes.is_empty())
            .collect();
        let has_auto = audible.iter().any(|t| {
            t.automation
                .as_deref()
                .is_some_and(|ls| ls.iter().any(|l| !l.points.is_empty()))
        });
        let track_eqs: Vec<Option<(f64, f64, f64)>> = audible
            .iter()
            .map(|t| {
                let eq = t.eq.as_ref()?;
                let low = eq.low.unwrap_or(0.0);
                let mid = eq.mid.unwrap_or(0.0);
                let high = eq.high.unwrap_or(0.0);
                if low != 0.0 || mid != 0.0 || high != 0.0 {
                    Some((low, mid, high))
                } else {
                    None
                }
            })
            .collect();
        let needs_stems = track_eqs.iter().any(|e| e.is_some());
        let mut written_banks = HashSet::new();
        let mut uses_local_samples = false;
        let mut needs_tail = false;
        let mut lanes = Vec::with_capacity(audible.len());

        for (orbit, t) in audible.iter().enumerate() {
            let is_sample = synth::has_sample_generator(&t.instrument);
            let drums = synth::is_drums(&t.instrument);
            if t.reverb.is_some_and(|v| v > 0.0)
                || t.delay.is_some_and(|v| v > 0.0)
                || t.automation.as_deref().is_some_and(|ls| {
                    ls.iter().any(|l| {
                        matches!(l.target.as_str(), "reverb" | "delay") && !l.points.is_empty()
                    })
                })
                || synth::release_seconds(&t.instrument) > 0.0
                || drums
            {
                needs_tail = true;
            }
            let notes = if is_sample {
                uses_local_samples = true;
                let mut parts = Vec::with_capacity(t.notes.len());
                for n in &t.notes {
                    let bank = local_bank_name(&t.instrument, n.pitch).ok_or(())?;
                    if written_banks.insert(bank.clone()) {
                        let bank_dir = samples_dir.join(&bank);
                        std::fs::create_dir_all(&bank_dir).map_err(|_| ())?;
                        let data = synth::render_sample(&t.instrument, n.pitch, synth::SAMPLE_RATE)
                            .ok_or(())?;
                        synth::write_mono_wav(&bank_dir.join("0.wav"), &data, synth::SAMPLE_RATE)
                            .map_err(|_| ())?;
                    }
                    parts.push(format!(
                        r#"s("{bank}").velocity({}/127).compress({}/{end},{}/{end})"#,
                        n.velocity,
                        n.start,
                        n.start + n.length
                    ));
                }
                parts.join(", ")
            } else {
                t.notes
                    .iter()
                    .map(|n| {
                        format!(
                            "note({}).velocity({}/127).compress({}/{end},{}/{end})",
                            n.pitch,
                            n.velocity,
                            n.start,
                            n.start + n.length
                        )
                    })
                    .collect::<Vec<_>>()
                    .join(", ")
            };

            let voice = if is_sample {
                if drums {
                    String::new()
                } else {
                    let rel = synth::release_seconds(&t.instrument);
                    format!(".clip(1).release({})", fmt_num(rel, 4))
                }
            } else {
                strudel_voice(&t.instrument)
                    .flatten()
                    .unwrap_or(r#".s("sine")"#)
                    .to_string()
            };

            lanes.push(self.format_track_chain(
                t,
                bar_ticks,
                end,
                &delay_time,
                notes,
                voice,
                needs_stems.then_some(orbit),
            ));
        }

        let body = if lanes.is_empty() {
            "silence".to_string()
        } else {
            format!("stack(\n{}\n)", lanes.join(",\n"))
        };
        let mut source = String::new();
        if uses_local_samples {
            source.push_str("samples(\"local:.\")\n");
        }
        source.push_str(&format!("setcps({}/{cps_denom})\n", self.bpm));
        if has_auto {
            source.push_str(AUTO_HELPER);
        }
        source.push_str(&body);
        Ok(NativePlan {
            source,
            uses_local_samples,
            needs_tail,
            needs_stems,
            track_eqs,
        })
    }
}

fn mix_stems_with_eq(stems_dir: &Path, track_eqs: &[Option<(f64, f64, f64)>]) -> Option<Vec<u8>> {
    let mut sample_rate = synth::SAMPLE_RATE;
    let mut left: Vec<f32> = Vec::new();
    let mut right: Vec<f32> = Vec::new();
    let mut mixed_any = false;

    for (orbit, eq) in track_eqs.iter().enumerate() {
        let stem_path = stems_dir.join(format!("{orbit}.wav"));
        let Ok(bytes) = std::fs::read(&stem_path) else {
            continue;
        };
        let mut wav = synth::read_wav_stereo(&bytes)?;
        sample_rate = wav.sample_rate;
        if let Some((low, mid, high)) = *eq {
            synth::apply_eq_3band(
                &mut wav.left,
                &mut wav.right,
                f64::from(wav.sample_rate),
                low,
                mid,
                high,
            );
        }
        if wav.left.len() > left.len() {
            left.resize(wav.left.len(), 0.0);
            right.resize(wav.right.len(), 0.0);
        }
        for i in 0..wav.left.len() {
            left[i] += wav.left[i];
            right[i] += wav.right[i];
        }
        mixed_any = true;
    }

    if !mixed_any {
        return std::fs::read(stems_dir.join("main.wav")).ok();
    }
    Some(synth::encode_stereo_wav(&left, &right, sample_rate))
}

type Failure = (StatusCode, &'static str);
pub async fn export(
    State(engine): State<Engine>,
    Json(song): Json<Song>,
) -> Result<impl IntoResponse, Failure> {
    let binary = engine
        .binary
        .ok_or((StatusCode::SERVICE_UNAVAILABLE, "Native rendering disabled"))?;
    let _permit = engine
        .slots
        .try_acquire()
        .map_err(|_| (StatusCode::TOO_MANY_REQUESTS, "Renderer busy"))?;
    if song.validate_and_bar_ticks().is_none() {
        return Err((StatusCode::BAD_REQUEST, "Invalid arrangement"));
    }
    let failed = (StatusCode::INTERNAL_SERVER_ERROR, "Native render failed");
    let dir = tempfile::tempdir().map_err(|_| failed)?;
    let samples_dir = dir.path().join("samples");
    let samples_dir_build = samples_dir.clone();
    let song_build = song.clone();
    let plan = tokio::task::spawn_blocking(move || song_build.native_plan(&samples_dir_build))
        .await
        .map_err(|_| failed)?
        .map_err(|_| failed)?;

    let source = dir.path().join("song.strudel");
    let output = dir.path().join("mix.wav");
    tokio::fs::write(&source, &plan.source)
        .await
        .map_err(|_| failed)?;

    let mut cmd = Command::new(binary);
    cmd.current_dir(dir.path())
        .kill_on_drop(true)
        .arg("export")
        .arg(&source)
        .arg("--cycles")
        .arg(song.bars.to_string())
        .arg("--strict-sample-origins");
    if plan.uses_local_samples {
        cmd.arg("--allow-local-samples").arg(&samples_dir);
    }
    if plan.needs_tail {
        cmd.arg("--until-silence")
            .arg("--silence-floor")
            .arg("-48")
            .arg("--silence-hold")
            .arg("0.5");
    }
    if plan.needs_stems {
        cmd.arg("--stems");
    }
    cmd.arg("-o")
        .arg(&output)
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());

    let status = tokio::time::timeout(Duration::from_secs(60), cmd.status())
        .await
        .map_err(|_| (StatusCode::REQUEST_TIMEOUT, "Render timed out"))?
        .map_err(|_| failed)?;
    if !status.success() {
        return Err(failed);
    }

    let bytes = if plan.needs_stems {
        let stems_dir = dir.path().join("mix stems");
        let track_eqs = plan.track_eqs;
        tokio::task::spawn_blocking(move || mix_stems_with_eq(&stems_dir, &track_eqs))
            .await
            .map_err(|_| failed)?
            .ok_or(failed)?
    } else {
        tokio::fs::read(&output).await.map_err(|_| failed)?
    };
    if !bytes.starts_with(b"RIFF") {
        return Err(failed);
    }
    Ok(([(header::CONTENT_TYPE, "audio/wav")], bytes))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn note(pitch: u8, start: u32, length: u32, velocity: u8) -> Note {
        Note {
            pitch,
            start,
            length,
            velocity,
        }
    }

    fn track(instrument: &str, gain: f64, notes: Vec<Note>) -> Track {
        Track {
            instrument: instrument.into(),
            gain,
            pan: None,
            cutoff: None,
            reverb: None,
            delay: None,
            eq: None,
            compressor: None,
            automation: None,
            mute: false,
            solo: false,
            notes,
        }
    }

    #[test]
    fn score_matches_browser_and_rejects_invalid_arrangements() {
        let mut lead = track(
            "sine",
            0.2,
            vec![note(60, 0, 48, 100), note(64, 96, 12, 127)],
        );
        lead.pan = Some(-0.5);
        lead.cutoff = Some(1800);
        let mut bass = track("square", 0.3, vec![note(40, 0, 24, 90)]);
        bass.mute = true;
        let mut song = Song {
            bpm: 90,
            bars: 2,
            meter: None,
            tracks: vec![lead, bass],
        };
        assert_eq!(
            song.score().as_deref(),
            Some(
                "setcps(90/240)\nstack(\n  stack(note(60).velocity(100/127).compress(0/192,48/192), note(64).velocity(127/127).compress(96/192,108/192)).s(\"sine\").gain(0.2).pan(0.25).slow(2).lpf(1800)\n)"
            )
        );
        song.tracks[0].mute = true;
        assert_eq!(song.score().as_deref(), Some("setcps(90/240)\nsilence"));
        song.tracks[0].notes.push(note(60, 190, 4, 100));
        assert!(song.score().is_none());
        song.tracks[0].notes.pop();
        song.tracks[0].instrument = "invalid".into();
        assert!(song.score().is_none());

        // Presets and drum kits both render in the score now.
        song.tracks[0].instrument = "piano".into();
        song.tracks[0].mute = false;
        song.tracks[1].instrument = "drums".into();
        song.tracks[1].mute = false;
        song.tracks[1].notes = vec![note(36, 0, 12, 110), note(38, 48, 12, 100)];
        let text = song.score().unwrap();
        assert!(text.contains(r#".s("piano").release(0.25)"#));
        assert!(text.contains(r#"s("bd").velocity(110/127)"#));
        assert!(text.contains(r#"s("sd").velocity(100/127)"#));
    }

    #[test]
    fn supports_meters_fx_and_automation_in_score_and_validation() {
        let mut t = track(
            "lead",
            0.35,
            vec![note(64, 0, 24, 100), note(67, 72, 24, 95)],
        );
        t.reverb = Some(0.25);
        t.delay = Some(0.2);
        t.eq = Some(TrackEq {
            low: Some(-3.0),
            mid: Some(2.0),
            high: Some(1.5),
            low_cut: Some(120),
        });
        t.compressor = Some(TrackCompressor {
            threshold: -18.0,
            ratio: 4.0,
            attack: Some(0.005),
            release: Some(0.12),
            knee: Some(6.0),
            makeup: Some(3.0),
        });
        t.automation = Some(vec![AutomationLane {
            target: "cutoff".into(),
            points: vec![
                AutomationPoint {
                    tick: 0,
                    value: 400.0,
                    curve: Some("exponential".into()),
                },
                AutomationPoint {
                    tick: 144,
                    value: 4000.0,
                    curve: None,
                },
            ],
        }]);
        let mut song = Song {
            bpm: 120,
            bars: 2,
            meter: Some("3/4".into()),
            tracks: vec![t],
        };
        let text = song.score().expect("valid 3/4 score");
        assert!(text.starts_with("setcps(120/180)\nconst auto="));
        assert!(text.contains(".lpf(auto([[0,400,1],[144,4000,0]],72,144))"));
        assert!(text.contains(".hpf(120)"));
        assert!(text.contains(".room(0.25)"));
        assert!(text.contains(".delay(0.2).delaytime(0.375).delayfeedback(0.38)"));
        assert!(text.contains(r#".compressor("-18:4:6:0.005:0.12").postgain(1.4125)"#));

        // Invalid meter rejected.
        song.meter = Some("5/3".into());
        assert!(song.score().is_none());
        song.meter = Some("3/4".into());

        // Automation past 3/4 song end (144 ticks) rejected.
        song.tracks[0].automation.as_mut().unwrap()[0].points[1].tick = 150;
        assert!(song.score().is_none());
    }

    #[test]
    fn native_plan_generates_local_samples_and_stems_for_eq() {
        let mut piano = track("piano", 0.5, vec![note(60, 0, 24, 100)]);
        piano.eq = Some(TrackEq {
            low: Some(4.0),
            mid: None,
            high: None,
            low_cut: None,
        });
        let drums = track("drum-machine", 0.7, vec![note(36, 0, 12, 120)]);
        let song = Song {
            bpm: 110,
            bars: 1,
            meter: Some("6/8".into()),
            tracks: vec![piano, drums],
        };
        let tmp = tempfile::tempdir().unwrap();
        let samples = tmp.path().join("samples");
        let plan = song.native_plan(&samples).expect("native plan");
        assert!(plan.uses_local_samples);
        assert!(plan.needs_tail);
        assert!(plan.needs_stems);
        assert!(
            plan.source
                .starts_with("samples(\"local:.\")\nsetcps(110/180)\n")
        );
        assert!(plan.source.contains(r#"s("dpiano60")"#));
        assert!(plan.source.contains(".clip(1).release(0.25)"));
        assert!(plan.source.contains(r#"s("ddm36")"#));
        assert!(plan.source.contains(".orbit(0)"));
        assert!(plan.source.contains(".orbit(1)"));
        assert!(samples.join("dpiano60").join("0.wav").exists());
        assert!(samples.join("ddm36").join("0.wav").exists());
    }
}
