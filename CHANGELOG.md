# Changelog

## Unreleased

### Added

- Add Firefox extension build and release CI (4de4f34)
- Add Windows Hello unlock and auto-type (d042d9a)
- Add WebAuthn passkeys and KDBX interop (ef0564d)
- Add inline autofill and save login prompt (a3d17fc)
- Add KeePass WebDAV and Android SAF access (0cd23bc)
- Add encrypted shared vaults (430fcbb)
- Add chunked encrypted attachments (04d22e8)
- Add server password change and vault key rotation (9bcfb05)
- Add support link in settings dialog (232c0f6)

### Changed

- Split server sharing and webdav modules (eab531e)
- **deps-dev:** Bump the npm group with 2 updates (e478362)

### Fixed

- Cap bridge payloads and check auth routes (169857f)
- Require state tag and check formaction (bc9e954)
- Reject revoked sessions cleanly (bb17eb8)
- Expand shared suffix matching (66eb728)
- Use public suffix list for matching (8899275)

---

## [v2026.12.24.0](https://github.com/RealWhyKnot/Keepsake/releases/tag/v2026.12.24.0) - 2026-12-24

### Added

- Self-hosted encrypted vault sync server (`keepsake-server`) with OPAQUE sign-in, Ed25519 request signing, SQLite WAL storage, daily backups and a scratch container image.
- Chrome and Edge extension with click-to-fill, TOTP one-time codes, password and EFF passphrase generator, KeePass `.kdbx` import and export, offline edits and 20-version entry history.
- Windows x64 desktop app (WebView2, DPAPI account protection) and Android 11+ app (WebView, Android Keystore protection) sharing the vault UI and Rust WebAssembly core.
