# Rustel integration baseline

Pin **v0.1.13**. Windows x64 tests used the official release archive after comparing its SHA-256 with the GitHub release asset digest. Engine binaries are not checked in or distributed. Self-hosters point DAISIC_RUSTEL at a verified `rustel.exe` (see [web.md](web.md#native-rendering-on-a-private-rust-host)). [Release](https://github.com/tzfm/rustel/releases/tag/v0.1.13) · [Pinned integration guide](https://github.com/tzfm/rustel/blob/v0.1.13/docs/integrations.md)

## Local probes

- `rustel --version` returned 0.1.13. `rustel check probe.strudel` passed with a numeric const used by a sine lead on orbit 4.
- `rustel export probe.strudel --cycles 1 -o take.wav` produced two seconds of 48 kHz stereo WAV. Substituting take.mp3 produced an 80,640-byte MP3. Adding --stems to the WAV command produced `take stems/main.wav` and `take stems/4.wav`, each 384,044 bytes.
- `rustel play probe.strudel --watch --ui-events --no-save-session` started WASAPI, emitted layout and onset batches, and installed a new generation with a changed source_revision after a file edit. Test score: `lead: note("c4 e4").s("sine").gain(slider(0.2,0,1)).orbit(4)`.
- `rustel lsp --stdio` answered JSON-RPC initialize with completion, hover, formatting and signature-help capabilities. LSP uses Content-Length framing. Individual editing operations and diagnostics were not exercised.

## Live IO

Read stdout as newline-delimited JSON. Dispatch by top-level key. Read stderr separately for device status, reloads and errors. Observed ui_layout v2 carried generation, source_revision, sliders and lanes. ui_events v2 carried onset batches. Sound and lane attribution are optional. Lane 0 was labelled lead even though the score routed it to orbit 4.

Write a JSON record plus newline to stdin. This exact lane command received an accepted ui_control_ack with the matching request:

```json
{"ui_control":{"version":1,"kind":"lane_mute","lane":0,"muted":false,"request":"lane1"}}
```

For a slider send ui_control version 1, kind slider, id, value, generation and source_revision from the active layout. The probe changed value 0.2 to 0.4 and observed the new value in the following layout. Treat IDs as opaque and refresh bindings after reload.

The pinned guide also describes lane_solo, lane_transpose, tempo and transport. Their audible effects, mute attenuation, stale-command rejection, direct orbit mixer control, multi-orbit stem summation, invalid-edit recovery, macOS and Linux behavior are unverified here. Routing and per-orbit export were verified independently of live lane control. The Rust host uses only `--version` and offline WAV export.
