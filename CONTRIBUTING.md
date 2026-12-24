# Contributing to Keepsake

I built Keepsake for my own use first and I maintain it alone. I'm picky about how the code is structured, how it's styled and how features fit together. If you find a bug or want a change, please open an [issue](https://github.com/RealWhyKnot/Keepsake/issues/new) before sending a pull request. A clear description of what happened and how to reproduce it helps more than a surprise PR.

If you'd like to help maintain Keepsake or take on something larger, open an issue first so we can talk through the approach before you write code.

## Bug reports

Tell me which client you were using (Chrome, Edge, Windows or Android), how the server is hosted and the steps to reproduce the problem. Never paste passwords, Secret Keys, recovery sheets or vault exports into an issue.

[Report security problems privately](.github/SECURITY.md).

## Building from source

Install Rust (`rust-toolchain.toml` pins the toolchain), Node.js 22.18 or newer and `wasm-bindgen-cli`.

```sh
rustup target add wasm32-unknown-unknown
cargo install wasm-bindgen-cli --version 0.2.130 --locked
npm ci --ignore-scripts
```

- Server: `cargo build --release --locked -p keepsake-server` (or `scripts/build-linux.sh dist` on Linux for a static musl binary).
- Extension: `npm run build` writes the release bundle to `extension/dist/release`.
- Windows app: install the .NET 10 SDK on Windows x64 and run `npm run build:windows`.
- Android app: install JDK 17+ with Android SDK Platform 36 and Build Tools 36.0.0, set `KEEPSAKE_ANDROID_KEYSTORE` and `KEEPSAKE_ANDROID_PASSWORD`, and run `npm run build:android`.

## Pull requests

Run these checks before opening a PR we agreed on:

```sh
cargo fmt --all --check
cargo clippy --workspace --all-targets --locked -- -D warnings
npm run check
npx prettier --check .
```

On Windows, also run `dotnet build Keepsake.slnx -c Release` after `npm run build:client`.

Link the issue in the PR description and explain how you tested the change. Keep unrelated cleanups in a separate PR. Commit subjects look like `fix: keep unlock state across reloads`, with no build number at the end.
