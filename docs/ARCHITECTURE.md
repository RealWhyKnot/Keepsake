# Architecture

A vault is a set of encrypted items. Devices can edit different entries offline and sync them independently. Keepsake can also import and export KeePass databases.

## Clients

```
Chrome, Edge, Firefox    Windows WebView2          Android WebView
      |                         |                        |
      +--------------- shared vault UI ------------------+
                   |                    |
          short-lived key worker   vault background
                   |                    |
                   +--- keepsake-wasm --+
                              |
                        keepsake-core
```

The extension and both installed apps build the same UI from `extension/src/app`. A key worker handles sign-in, unlock, password changes, vault key rotation and KeePass files, then exits. The background code owns the open personal and shared vaults and syncs them. It runs in the extension service worker (or event page in Firefox) or a dedicated worker in each installed app. The Rust core handles encryption, merging, passkey signatures, chunked attachments and site matching.

The build selects adapters in `extension/src/platform`. Chrome, Edge and Firefox use extension storage, alarms, site permissions, click-to-fill, inline sign-in suggestions, a save/update login prompt and WebAuthn passkeys (`autofill.js`, `webauthn-main.js` and `webauthn-bridge.js`). Windows and Android ship the UI and WebAssembly in the app package. They pass requests to a native host for network access, account protection, clipboard operations, opening web links and saving files. Windows adds Windows Hello unlock and keyboard auto-type, and Android adds a Storage Access Framework provider so KeePassDX can open and update the local encrypted `.kdbx` file.

## Items and syncing

Each item is an entry, a group or a deletion marker. The server stores the latest version of each one with:

- `rev`, which goes up by one on every change to that item;
- `seq`, a counter for the whole vault, which tells a client what changed since it last asked.

To save, a client sends the item with the next `rev`. If another device got there first, the server refuses it. The client then downloads the newer version, merges and sends again.

Merging compares both versions with the last one both devices had:

- A field changed on one side keeps that change.
- A field changed on both sides takes the newer edit, and the other version goes into the entry's history.
- An edit beats a deletion.

Each entry keeps its last 20 versions.

## Offline copy

Each client saves encrypted items and pending edits locally. The extension uses `chrome.storage.local`. The installed apps use IndexedDB in their own WebView profiles. A sync page writes the changed items, cursor and vault state tag in one transaction. The installed apps keep the unlocked session in memory and start locked when reopened.

If the master password changes on another device, this one keeps the old vault header until the new password has worked once. A bad header from the server can't lock you out of your own copy.

## Server

- One program with SQLite in WAL mode. No other services.
- `GET /health` says only whether the database answers.
- `/api/v1/register` and `/api/v1/login` are open and limited per network.
- `/api/v1/vault`, `/api/v1/vault/items`, `/api/v1/vault/attachments`, `/api/v1/vault/rotate`, `/api/v1/vault/kdbx`, `/api/v1/shared-vaults`, `/api/v1/account/*` and `/api/v1/devices` need a signed request, and every query is checked against the signed-in account and shared vault role.
- `/webdav/vault.kdbx` serves the user's published encrypted `.kdbx` over WebDAV (`OPTIONS`, `PROPFIND`, `GET`, `HEAD`, `PUT`, `LOCK`, `UNLOCK`) for Strongbox and KeePassium.
- Attachment chunks and published `.kdbx` files live outside SQLite under `<data_dir>/attachments/` and `<data_dir>/keepass/`.
- Errors are RFC 9457 problem documents.
- A backup is saved every day in `backups`, and the last 14 are kept. They hold the same encrypted data as the database.

Limits: 1 MiB per item, 50,000 items and 512 MiB per vault, 50 MiB per attachment and 1 GiB of attachments per vault, 50 MiB per WebDAV `.kdbx` file, 50 devices per account.
