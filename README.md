<p align="center">
  <img src=".github/assets/banner.png" alt="Keepsake" width="100%">
</p>

<p align="center">
  <a href="https://github.com/RealWhyKnot/Keepsake/releases"><img src=".github/assets/download.svg" alt="Download"></a>
  <a href="CHANGELOG.md"><img src=".github/assets/changelog.svg" alt="Changelog"></a>
  <a href="https://github.com/RealWhyKnot/Keepsake/issues/new"><img src=".github/assets/issues.svg" alt="Issues"></a>
</p>

<p align="center">
  <a href="docs/SECURITY.md">Security</a> ·
  <a href="docs/ARCHITECTURE.md">Architecture</a> ·
  <a href="docs/ROADMAP.md">Roadmap</a> ·
  <a href="LICENSE">License</a>
</p>

Keepsake is a self-hosted password manager for Windows, Android, Chrome and Edge. Your devices encrypt entries before sending them to your server, and after the first sync you can open your vault and edit entries offline.

## What it does

- Encrypts entries, groups, notes, tags and one-time code seeds on your device with XChaCha20-Poly1305 and Argon2id, using a 160-bit Secret Key that stays on your devices.
- Signs in with OPAQUE (RFC 9807) and signs every API request with a per-device Ed25519 key, so there are no bearer tokens in proxy logs.
- Shares the same vault interface across Windows (WebView2), Android (WebView) and the Chrome and Edge extension, with click-to-fill on matching sites in the browser.
- Merges offline edits field by field and keeps the last 20 versions of each entry.
- Generates random passwords and EFF word passphrases, displays TOTP codes with countdown timers, and imports or exports KeePass (`.kdbx`) vaults.
- Runs the sync server as a single Rust binary backed by SQLite in WAL mode, with daily automatic backups and a scratch container image.

## Install

Grab the latest builds from [Releases](https://github.com/RealWhyKnot/Keepsake/releases). Every archive comes with a `.sha256` file and an `.integrity.tsv` manifest.

| Target           | Release file                                 | How to start                                                                                                              |
| ---------------- | -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Windows x64      | `keepsake-<version>-win-x64.zip`             | Unzip and run `Keepsake.exe`. Keep the folder together. Uses the installed Microsoft Edge WebView2 Runtime.               |
| Chrome and Edge  | `keepsake-<version>-extension.zip`           | Unzip, open `chrome://extensions` or `edge://extensions`, turn on Developer mode and load the folder unpacked.            |
| Linux x64 server | `keepsake-server-<version>-linux-x64.tar.gz` | Extract the static musl binary and run it behind an HTTPS reverse proxy, or package it with the included `Containerfile`. |
| Android 11+      | `keepsake-<version>-android.apk`             | Install the APK on a phone with an up-to-date Android System WebView, or [build with your own signing key](#android).     |

## Run the server

Start the server on your host:

```sh
./keepsake-server
```

By default it listens on `127.0.0.1:8787` and stores its database and daily backups in `data`. Put an HTTPS reverse proxy in front of it for release clients, then run this once for each new account to create a 24-hour single-use invite code:

```sh
./keepsake-server invite
```

| Setting                     | What it does                                                                          |
| --------------------------- | ------------------------------------------------------------------------------------- |
| `KEEPSAKE_DATA_DIR`         | Folder for the SQLite database and daily backups (defaults to `data`)                 |
| `KEEPSAKE_LISTEN`           | Address and port to listen on (defaults to `127.0.0.1:8787`)                          |
| `KEEPSAKE_BEHIND_HTTPS`     | Set to `true` to bind beyond loopback once an HTTPS proxy is in front                 |
| `KEEPSAKE_CLIENT_IP_HEADER` | Header your proxy sets to the visitor's IP, such as `x-real-ip` or `cf-connecting-ip` |
| `KEEPSAKE_TRUSTED_PROXIES`  | Comma-separated proxy IP addresses allowed to supply `KEEPSAKE_CLIENT_IP_HEADER`      |

To revoke unused invites, run `keepsake-server revoke-invites`. To sign out every device on an account, run `keepsake-server sign-out <username>`.

## Open your vault

For a new account, choose **Create an account** and enter the invite code from your server. Save the recovery sheet somewhere private because it holds your Secret Key.

On another device, choose **Use recovery sheet** at sign-in, check the server address and username, then enter your server password and master password. You can save another copy any time from **Settings → Show Secret Key** on a signed-in device.

Search by name, username, site, group or tag. On Windows, press `Ctrl+F` to search, `F2` to edit and `Ctrl+Enter` to save. In Chrome or Edge, press `Ctrl+Shift+L` (`Command+Shift+L` on macOS) to open the popup and click to fill a login. On Android, tap a username, password or one-time code to copy it.

## Build from source

Install Rust (`rust-toolchain.toml` pins `1.100.0`), Node.js 22.18 or newer and the matching WebAssembly tools, then run from the repository root:

```sh
rustup target add wasm32-unknown-unknown
cargo install wasm-bindgen-cli --version 0.2.130 --locked
npm ci --ignore-scripts
```

For the server, run `cargo build --release --locked -p keepsake-server` (or `scripts/build-linux.sh dist` on Linux for a static `x86_64-unknown-linux-musl` binary ready for `Containerfile`).

For the Chrome and Edge extension, run `npm run build` and load `extension/dist/release` as an unpacked extension.

For the Windows app, install the .NET 10 SDK on Windows x64, run `npm run build:windows`, then open `dist/windows/Keepsake.exe`. Keep the output folder together if you move it to another PC.

### Android

Install JDK 17 or newer with Android SDK Platform 36 and Build Tools 36.0.0, and set `ANDROID_HOME` to the SDK folder. Set `KEEPSAKE_ANDROID_KEYSTORE` to a private signing keystore with a single key and `KEEPSAKE_ANDROID_PASSWORD` to the password for both the store and the key, then run:

```sh
npm run build:android
```

The signed APK is written to `dist/android/Keepsake.apk`. Keep the keystore outside the repository because future updates need the same signing key.

<details>
<summary>Local development builds against a loopback server</summary>

Use `npm run build:local` for an unpacked extension that can connect to `http://127.0.0.1` or `http://localhost`.

With an Android debug keystore, run `npm run build:client` followed by `node extension/tools/android.ts --local-server` to build a separate **Keepsake Local** APK (`dist/android/Keepsake-local.apk`). Use disposable accounts with local builds.

</details>

## Docs and contributing

- [Security model and threat model](docs/SECURITY.md)
- [Architecture](docs/ARCHITECTURE.md)
- [Roadmap](docs/ROADMAP.md)

Open an [issue](https://github.com/RealWhyKnot/Keepsake/issues/new) before sending a pull request. See [CONTRIBUTING.md](CONTRIBUTING.md) for local checks, and [report security problems privately](.github/SECURITY.md).

## License

GPL-3.0-or-later. See [LICENSE](LICENSE). Third-party attributions (EFF Large Wordlist and Lucide) are in [NOTICE.md](NOTICE.md).
