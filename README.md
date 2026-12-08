# Daisic

Daisic is a local-first browser music studio by ssupti. Open Create to describe music with your own model API key, Song to adjust the arrangement, or Code to export Strudel. Play and export work independently of AI.

Develop with Node 24 using `npm ci` and `npm run dev`. Run `npm test` and `npm run build` to check and package it. The Rust production server runs with `cargo run --manifest-path server/Cargo.toml` after the web build. Open http://localhost:8080.

See [hosting, project format, engine and license notes](docs/web.md). The former Flutter desktop application has been removed.

## License

Copyright (C) 2026 ssupti.

Daisic is free software under the GNU Affero General Public License, version 3 only (AGPL-3.0-only). See [LICENSE](LICENSE). Anyone who runs a modified version as a network service must offer its users the corresponding source. The studio's Source & licenses link serves that archive. Third-party components keep their own licenses, listed in [docs/web.md](docs/web.md#rights-and-distribution).
