# Security

## What the server can see

The server sees your account username, device names, sign-in times and item counts. It also sees when each item changes and its size rounded up to 1 KiB. Entry titles, login names, passwords, sites, notes, groups, tags and one-time code seeds stay encrypted.

## The three secrets

| Secret          | Where it goes                                                    | What it does                               |
| --------------- | ---------------------------------------------------------------- | ------------------------------------------ |
| Master password | Never leaves the device and is never saved                       | Unlocks the vault                          |
| Secret Key      | Made on the first device, saved on each device, never sent       | Mixed into both the unlock and the sign-in |
| Server password | Never leaves the device; the server gets a proof, not a password | Lets a device download the encrypted vault |

The Secret Key is 160 random bits. Someone who steals the server's database can't test password guesses without it, however weak the master password is. Someone who learns the server password can't sign in without it either.

## Keys

```
master password + Secret Key + 32-byte salt
  -> Argon2id, 256 MiB, 3 passes (the Secret Key is Argon2's secret input)
  -> HKDF-SHA256 (bound to vault id and header rev)
  -> wrapping key
       wraps the random 256-bit vault key (with HMAC-SHA256 header authentication)
         HKDF-SHA256 derives separate subkeys for items, device sign-in, headers and local state
           wraps a new random 256-bit key for every version of every item
             encrypts the item with XChaCha20-Poly1305
```

- Changing the master password rewraps the vault key under a new salt and increments the header revision. The vault key itself stays the same.
- Replacing the vault key after a device is lost or stolen generates a fresh vault id, a new 256-bit vault key and a new Secret Key, re-encrypts every item at revision 1, updates the server password with OPAQUE, and revokes all other sessions in one database transaction.
- Changing the server password proves the current server password through OPAQUE (bound to the active session id) before replacing the stored registration record, and can optionally revoke other devices.
- Each vault header carries an HMAC-SHA256 tag derived from the vault key. Synced devices check that tag before accepting a header update, so a compromised server can't inject a fake header, roll back a password change or push an Argon2 DoS header.
- Clients refuse key settings below 64 MiB or 3 passes, or above 512 MiB, 10 passes or 4 lanes, so a server can't ask for a weaker or abusive unlock.
- Each item is bound by separate AAD contexts to its format, vault, id and revision. An item the server moves, swaps, edits, duplicates or relabels fails to open, and sync pages apply atomically so a bad item leaves no partial changes behind.
- A client tracks each item's revision, the sync cursor and the header revision, and refuses anything older.
- Signing in on a returning device refuses to create a blank vault if the server claims no vault exists.

## Signing in

Sign-in uses OPAQUE (RFC 9807) over Ristretto255 with Argon2id stretching. Neither the server nor a proxy in front of it learns the password. The server also has to prove itself, so a fake server can't complete a sign-in. A wrong username, a wrong password and a wrong Secret Key all look the same.

Each device makes its own Ed25519 key while signing in, and the server rejects weak or small-order public keys. The OPAQUE exchange covers that key and device name, so a proxy can't swap in its own. Pending sign-ins are bound to the starting network and rate-limited on both start and finish.

After sign-in, the device signs each request: the session id, method, path and query, body hash, time and a one-use nonce. There is no session token to steal from a proxy log, and the server's database holds only public keys. Seen nonces are saved in SQLite so captured requests can't be replayed even across a server restart, and requests more than two minutes off are refused.

The device's signing key is encrypted under a separate subkey derived from the vault key and bound to the vault id and username, so a locked device can't talk to the server.

New accounts need a single-use invite code generated on the server. Codes expire after 24 hours and unused codes can be revoked at any time.

## Shared vaults, attachments, passkeys and KeePass access

Each account has its own X25519 key and Ed25519 signing key, encrypted under its personal vault key. When a vault is shared, your device generates a random 256-bit key for it, wraps that key for each member with ECDH, HKDF-SHA256 and XChaCha20-Poly1305, and signs the invite. That stops the server from substituting someone else's key or changing a member's role. Members can read out each person's 24-character safety fingerprint to check it in person. Shared entries use the same per-item key format as a personal vault. When someone is removed, Keepsake rotates the shared vault key and bumps the epoch.

Attachments are split into 64 KiB pieces and encrypted with XChaCha20-Poly1305 under a random 256-bit key per file. The AAD binds the format, attachment id, piece index and end flag, so the server can't reorder chunks, cut off the end or mix pieces between files. The ciphertext lives in `<data_dir>/attachments/` (`0700`/`0600`) outside `keepsake.db`, limited to 50 MiB per file and 1 GiB per vault.

Passkeys are ECDSA P-256 keys kept inside your encrypted entries. Before creating or using one, Keepsake makes sure the page is HTTPS (or loopback in local builds) and checks the relying party against the public suffix list. Every passkey request waits for a click inside a closed Shadow DOM prompt.

Publishing a `.kdbx` vault for Strongbox or KeePassium puts the encrypted file under `<data_dir>/keepass/` instead of inside SQLite. WebDAV login uses a separate random password stored with Argon2id (rate-limited, with a dummy hash for unknown usernames). Uploads require a matching `If-Match` ETag, a valid KDBX header and a size under 50 MiB. On Android, KeePassDX reads and updates the local encrypted `.kdbx` through a Storage Access Framework `DocumentsProvider`, keeping plaintext off disk.

## The extension

- Release builds can only request HTTPS origins (`connect-src 'self' https:`). Signing out revokes the server host permission.
- Content scripts run only in the top frame (`all_frames: false`) and talk to the background over a narrow message channel that can't reach privileged vault requests. Inline autofill suggestions, the save/update login banner and passkey approval cards render inside closed Shadow DOM hosts so page scripts can't inspect or click them.
- Autofill and inline suggestions only fill when you pick an entry, only in the top frame, only on visible inputs whose form `action` and submitter `formaction` don't downgrade from HTTPS to HTTP or use non-HTTP schemes, and only where the saved site matches (excluding shared public suffixes like `co.uk`, `github.io` or regional AWS endpoints). Pending login captures stay in memory per tab for 90 seconds and are wiped immediately on tab close or lock. An `https` entry never fills on an `http` page.
- Master password, server password, Secret Key and entry password fields disable browser autocomplete so the browser's built-in password manager won't offer to save them.
- Local extension metadata (`server`, `username`, `headerRev`, `cursor`) carries an HMAC-SHA256 tag derived from the vault key, so tampering with or deleting local metadata while locked stops unlock cleanly.
- It locks after 10 idle minutes (checked both by alarms and on background access), when Windows locks, on browser startup and when the browser closes. While unlocked, the vault key stays in `chrome.storage.session` restricted to `TRUSTED_CONTEXTS`.
- The key-stretching work runs in a worker that is terminated afterwards, and temporary key buffers are zeroed after use.
- Copied passwords are cleared from the clipboard after 30 seconds, and right away if you lock the vault first. Windows clipboard history can still keep a copy if it's turned on.

## Windows and Android

Both apps store encrypted entries in a local WebView profile. The saved account includes the Secret Key. Windows protects that record with DPAPI for the current user. Android encrypts it with an AES-GCM key held in Android Keystore. The recovery sheet is plain text. Keep it private and remove extra copies from Downloads.

If Windows Hello is turned on, Keepsake seals the vault key with DPAPI using its own entropy (`keepsake/v1/windows-hello`) and hands it back to the background worker only after `UserConsentVerifier` returns `Verified`. Signing out, changing the master password or replacing the vault key removes that file. Auto-type (`Ctrl+Alt+A` or the Auto-type button) sends Unicode keystrokes through `SendInput`, checking before every character that the target window is still focused and `Escape` isn't held, and stops right away if focus moves.

The apps load the packaged interface from a local origin. The native host limits server requests to the vault API, caps non-save bridge messages at 12 MiB and requires HTTPS in release builds. Site links open in the system browser. Test builds can also use a loopback server.

Windows locks the vault when the session locks, disconnects or suspends. Android closes the vault when the activity stops, except while its file picker is open. The picker times out after five minutes. Save edits before switching apps.

Windows requests that copied values stay out of clipboard history and cloud sync. Android marks copies as sensitive. Both apps try to clear their own copy after 30 seconds. If Android denies clipboard access in the background, Keepsake checks again when it regains focus. Other apps may already have read a copy.

## Container deployment

The container runs a static musl binary inside `FROM scratch` (no shell, libc or package manager) as unprivileged UID `11017`, with a read-only root filesystem, all Linux capabilities dropped, `no-new-privileges`, a 64-PID cap, core dumps disabled, and `0700`/`0600` permissions on `/var/lib/keepsake` with SQLite WAL `synchronous=FULL` and `secure_delete=ON`.

Put an HTTPS reverse proxy in front of the container. Keep `/health` private, enforce per-route body limits and rate limits, and forward the client IP header only from addresses listed in `KEEPSAKE_TRUSTED_PROXIES`. Firewall port `8787` so only the reverse proxy can reach it, and block outbound internet and DNS traffic from the container.

## What this doesn't protect against

- Malware on an unlocked device or a keylogger recording your master password.
- A stolen device's disk with a weak master password: the Secret Key is saved in the browser profile, so offline protection on that PC relies on Argon2id (256 MiB, 3 passes) and a strong master password.
- A compromised server that lies to a brand-new device by omitting items it never mentions. A device that has synced before catches rollbacks and tampering, and a returning sign-in refuses a forged empty-vault reset.
- Losing the Secret Key and every signed-in device. Nobody can recover the vault then, so keep the recovery sheet.
- Forgetting the master password. There is no reset.

The design uses published algorithms and existing libraries (`opaque-ke`, `argon2`, `chacha20poly1305`, `ed25519-dalek`, `x25519-dalek`, `p256`, `hkdf`, `hmac`), but nobody outside the project has reviewed how they fit together.
