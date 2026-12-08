# Daisic contributor guide

The production studio uses React in web/ and a Rust host in server/. Read PROJECT.md and docs/web.md before changing the browser project schema, provider requests, engine adapters or hosting. Keep the existing studio design defined by the tokens in web/style.css. Read docs/rustel.md before modifying native engine IO.

Validate all imported projects and model tool arguments before changing state. Keep credentials in browser tab memory. Runtime score generation accepts structured musical data. Test native rendering separately from browser audio and distinguish test provider responses from actual inference.

Run npm ci, npm test, npm run build, and cargo build --locked --manifest-path server/Cargo.toml. Run node web/browser-check.mjs with Edge installed, or set BROWSER_CHANNEL to chrome. Set DAISIC_RUSTEL to the verified 0.1.13 executable to include native WAV verification.
