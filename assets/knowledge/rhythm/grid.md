---
id: rhythm/grid
title: Meter, subdivision and step patterns in Daisic
summary: Time signatures, ticks, grids, step patterns, triplets, half-time and double-time feels, how to write them
keywords: rhythm, meter, subdivision, tick, grid, step, sixteenth, eighth, triplet, half-time, double-time, time signature, waltz, compound, odd meter, 리듬, 박자, 분할, 셋잇단, 하프타임, 왈츠, 변박
related: rhythm/drums, rhythm/groove
applies: any
---
Daisic uses 24 ticks per quarter note and supports configurable time signatures via set_form.meter (default 4/4 = 96 ticks/bar; e.g. 3/4 = 72, 2/4 = 48, 6/8 = 72, 12/8 = 144, 5/4 = 120, 7/8 = 84, 9/8 = 108, up to 192 ticks/bar). Durations: w 96, h 48, q 24, e 12, s 6, t 3, dotted q. 36, e. 18, triplets q3 16, e3 8, s3 4.

Step patterns default to 16th-note steps (grid "16", 6 ticks/step: 16 steps/bar in 4/4, 12 in 3/4 or 6/8, 20 in 5/4, 14 in 7/8). Other grids: "8" (8ths, 12 ticks), "12" (8th triplets, 8 ticks — shuffle, jazz ride), "24" (16th triplets, 4 ticks — trap hat rolls), "32" (32nds, 3 ticks — rolls).

In 4/4 (16 steps): step 1 = beat 1, 5 = beat 2, 9 = beat 3, 13 = beat 4; steps 3, 7, 11, 15 are the "and"s. In 3/4 (12 steps): beats at 1, 5, 9. In 6/8 (12 steps or 6 eighth steps with grid "8"): main pulses at 1 and 7 (16ths) or 1 and 4 (8ths).

Feels at the same BPM (4/4):
- Half-time: snare on beat 3 only ("........x......."); heavy, used in trap, dubstep, rock breakdowns.
- Normal: snare on 2 and 4 ("....x.......x...").
- Double-time: snare on every beat or off 8ths; frantic, drum and bass at 170+ BPM writes two-step snare on 2 and 4 of a fast bar.

Compound and odd meters: set meter directly (e.g. "3/4" for waltz, "6/8" or "12/8" for ballad/jig/blues, "5/4" for 3+2 grooves, "7/8" for 2+2+3). Or keep 4/4 with grid "12" ("X..x..X..x..") for a shuffle inside 4/4.

Patterns longer than one bar: write 2 or 4 bars (use | between bars for readability). Patterns loop to fill the target.

Triplet melodies in phrase text: "C5:e3 D5 E5 F5:q" (three 8th-triplets then a quarter).
