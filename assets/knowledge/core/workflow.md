---
id: core/workflow
title: Building a complete piece in Daisic
summary: Step-by-step recipe for composing a new song with the tools, with a worked example
keywords: make, create, compose, write a song, new song, full song, song, track, beat, 만들어, 작곡, 노래, 곡, 음악, 만들어줘, 비트
related: arrangement/structure, composition/melody
applies: new
---
Plan before writing. Decide, in this order:
1. Purpose and mood → tempo, key/mode, groove feel (straight, swung, half-time).
2. Form: sections with bar counts that are multiples of 4 (Intro 4–8, Verse 8–16, Pre 4, Chorus 8, Bridge 8, Outro 4–8). Total 32–64 bars for a song, 8–16 for a loop.
3. Energy per section (0–1), e.g. Intro 0.3, Verse 0.5, Pre 0.65, Chorus 0.9, Bridge 0.4, Final chorus 1.0.
4. Harmony per section. Verses and choruses should differ (different first chord, rhythm of changes or mode mixture). Give the chorus the strongest progression.
5. A 1–2 bar motif that the hook and verse melody grow from.
6. Track roles: drums, bass, harmony (chords or pad), melody, plus at most two colour parts (counter-melody, arp, bell).

Then call tools in few rounds:
- Round 1: set_form (all sections with chords and energy) and mix to remove the starter tracks.
- Round 2: one write_parts with every accompaniment part: chords, line (bass), drums with fills, arp/pad. Target sections so layers enter and leave.
- Round 3: write_parts with the melody per section as notes (verse lower and sparser, chorus higher and more rhythmic, final chorus may rise by octave or add a counter-line), then mix (gains, pans, sends, cutoffs).
- Round 4: analyze, fix warnings that are not deliberate, finish.

Worked example (A minor, 88 BPM, sad but hopeful):
set_form sections: Intro 4 "Am | F | C | G" 0.25; Verse 8 "Am | F | C | G" 0.45; Chorus 8 "F | G | Am | Am/G | F | G | C | E7" 0.85; Outro 4 "Am | F | C | Am" 0.2.
write_parts: Keys piano chords rhythm sustain octave 4 all sections; Bass bass line style root octave 1 in Verse and Chorus, pattern "1-----1-5-----8-" in Chorus; Drums drums Verse pattern {kick:"x.......x.x.....", snare:"....x.......x...", hat:"x.x.x.x.x.x.x.x."} with fill {snare:"........x.x.xxXX"} fillEvery 8, Chorus adds open-hat "......x.......x." and crash "x..............." on the first bar via a separate one-bar part.
Melody verse: "r:e E4 A4 B4 C5:q B4:e A4 | G4:h r:h | r:e E4 A4 B4 C5:q D5:e E5 | D5:h. r:q". Chorus answers it a third higher with longer notes.

Quality checklist before finish: every section sounds different; the chorus is the peak; melody rests between phrases; bass hits roots at chord changes; drums have fills into new sections; levels follow the mix guide.
