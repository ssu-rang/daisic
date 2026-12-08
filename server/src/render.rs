use axum::{
    Json,
    extract::State,
    http::{StatusCode, header},
    response::IntoResponse,
};
use serde::Deserialize;
use std::{path::PathBuf, sync::Arc, time::Duration};
use tokio::{process::Command, sync::Semaphore};

#[derive(Clone)]
pub struct Engine {
    pub binary: Option<PathBuf>,
    pub slots: Arc<Semaphore>,
}
pub async fn capabilities(State(engine): State<Engine>) -> Json<bool> {
    Json(engine.binary.is_some())
}

/// Ticks per 4/4 bar; 24 per beat, as in web/model.js.
const BAR: u32 = 96;

#[derive(Deserialize)]
pub struct Song {
    bpm: u16,
    bars: u8,
    tracks: Vec<Track>,
}
#[derive(Deserialize)]
struct Track {
    instrument: String,
    gain: f64,
    pan: Option<f64>,
    cutoff: Option<u16>,
    #[serde(default)]
    mute: bool,
    #[serde(default)]
    solo: bool,
    notes: Vec<Note>,
}
#[derive(Deserialize)]
struct Note {
    pitch: u8,
    start: u32,
    length: u32,
    velocity: u8,
}
impl Song {
    /// Same Strudel text as score() in web/model.js.
    fn score(&self) -> Option<String> {
        if !(40..=240).contains(&self.bpm)
            || !(1..=16).contains(&self.bars)
            || !(1..=12).contains(&self.tracks.len())
        {
            return None;
        }
        let end = u32::from(self.bars) * BAR;
        for t in &self.tracks {
            if !matches!(
                t.instrument.as_str(),
                "sine" | "square" | "triangle" | "sawtooth"
            ) || !(0.0..=1.0).contains(&t.gain)
                || t.pan.is_some_and(|p| !(-1.0..=1.0).contains(&p))
                || t.notes.len() > 256
                || t.cutoff.is_some_and(|v| !(40..=20000).contains(&v))
                || t.notes.iter().any(|n| {
                    n.pitch > 108
                        || n.length == 0
                        || !(1..=127).contains(&n.velocity)
                        || n.start.checked_add(n.length).is_none_or(|e| e > end)
                })
            {
                return None;
            }
        }
        let solo = self.tracks.iter().any(|t| t.solo);
        let mut lanes = Vec::new();
        for t in &self.tracks {
            if t.mute || (solo && !t.solo) || t.notes.is_empty() {
                continue;
            }
            let notes = t
                .notes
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
                .join(", ");
            let pan = match t.pan {
                Some(p) if p != 0.0 => {
                    format!(".pan({})", (((p + 1.0) / 2.0) * 1e12).round() / 1e12)
                }
                _ => String::new(),
            };
            let filter = t.cutoff.map(|v| format!(".lpf({v})")).unwrap_or_default();
            lanes.push(format!(
                "  stack({notes}).s(\"{}\").gain({}){pan}.slow({}){filter}",
                t.instrument, t.gain, self.bars
            ));
        }
        let body = if lanes.is_empty() {
            "silence".to_string()
        } else {
            format!(
                "stack(
{}
)",
                lanes.join(
                    ",
"
                )
            )
        };
        Some(format!(
            "setcps({}/240)
{body}",
            self.bpm
        ))
    }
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
    let score = song
        .score()
        .ok_or((StatusCode::BAD_REQUEST, "Invalid arrangement"))?;
    let failed = (StatusCode::INTERNAL_SERVER_ERROR, "Native render failed");
    let dir = tempfile::tempdir().map_err(|_| failed)?;
    let source = dir.path().join("song.strudel");
    let output = dir.path().join("mix.wav");
    tokio::fs::write(&source, score).await.map_err(|_| failed)?;
    let mut cmd = Command::new(binary);
    cmd.current_dir(dir.path())
        .kill_on_drop(true)
        .arg("export")
        .arg(source)
        .arg("--cycles")
        .arg(song.bars.to_string())
        .arg("-o")
        .arg(&output)
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    let status = tokio::time::timeout(Duration::from_secs(40), cmd.status())
        .await
        .map_err(|_| (StatusCode::REQUEST_TIMEOUT, "Render timed out"))?
        .map_err(|_| failed)?;
    if !status.success() {
        return Err(failed);
    }
    let bytes = tokio::fs::read(output).await.map_err(|_| failed)?;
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
    #[test]
    fn score_matches_browser_and_rejects_invalid_arrangements() {
        let mut song = Song {
            bpm: 90,
            bars: 2,
            tracks: vec![
                Track {
                    instrument: "sine".into(),
                    gain: 0.2,
                    pan: Some(-0.5),
                    cutoff: Some(1800),
                    mute: false,
                    solo: false,
                    notes: vec![note(60, 0, 48, 100), note(64, 96, 12, 127)],
                },
                Track {
                    instrument: "square".into(),
                    gain: 0.3,
                    pan: None,
                    cutoff: None,
                    mute: true,
                    solo: false,
                    notes: vec![note(40, 0, 24, 90)],
                },
            ],
        };
        assert_eq!(
            song.score().as_deref(),
            Some(
                "setcps(90/240)
stack(
  stack(note(60).velocity(100/127).compress(0/192,48/192), note(64).velocity(127/127).compress(96/192,108/192)).s(\"sine\").gain(0.2).pan(0.25).slow(2).lpf(1800)
)"
            )
        );
        song.tracks[0].mute = true;
        assert_eq!(
            song.score().as_deref(),
            Some(
                "setcps(90/240)
silence"
            )
        );
        song.tracks[0].notes.push(note(60, 190, 4, 100));
        assert!(song.score().is_none());
        song.tracks[0].notes.pop();
        song.tracks[0].instrument = "invalid".into();
        assert!(song.score().is_none());
    }
}
