---
id: core/editing
title: Revising an existing project
summary: How to handle change requests with minimal, targeted edits (genre change, instrument swap, re-arrangement, mix fixes)
keywords: change, edit, modify, fix, improve, make it, more, less, replace, swap, instead, 바꿔, 수정, 고쳐, 더, 덜, 개선, 교체, 변경
related: arrangement/energy, sound/mixing
applies: edit
---
Principle: the user's existing music is valuable. Touch only what the request names, keep everything else bit-identical.

Map requests to the smallest tool:
- Tempo, key, length → set_form (bpm, key, sections). Transposition → edit_notes track "*" transpose n (moves key and chord symbols too).
- "Louder/quieter/wider/wetter/darker" → mix (gain, pan, reverb, delay, cutoff). Darker = lower cutoff (pads 1500–3000 Hz), brighter = remove cutoff.
- Instrument swap ("piano instead of synth") → mix instrument, keep notes. Re-voice only if the new instrument's range differs.
- "More groove / human" → edit_notes humanize 0.3–0.5, swing 0.2–0.5 on drums and bass, velocity accents.
- "Busier/sparser" → edit_notes thin (offbeats/weak/half) or write_parts on that track only.
- Change one section ("make the chorus bigger") → read that section, then write_parts targeting only it: add layers, raise register, denser drums, higher energy. Do not rewrite verses.
- Add a section ("add a bridge before the last chorus") → set_form with the full new section list using from to keep existing material, then write_parts only into the new section.
- Genre change → keep melody and chords where they fit, rewrite drums and bass to the new genre's idiom, adjust tempo, swap instruments, then re-mix. Consult the target genre guide.
- "Improve the arrangement/mix" → analyze first, fix the concrete findings, then add contrast between sections.

Always read before rewriting notes you have not seen. After edits, analyze if notes changed, then finish with a summary that names what changed and what was kept.
