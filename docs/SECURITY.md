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

## The extension

- Release builds can only request HTTPS origins (`connect-src 'self' https:`). Page access lasts for the tab you open it on, and signing out revokes the server host permission.
- It fills only when you click, only in the top frame (`frameIds: [0]`), only on visible in-viewport inputs whose form action doesn't downgrade from HTTPS to HTTP, and only where the saved site matches (excluding shared public suffixes like `co.uk` or `github.io`). An `https` entry never fills on an `http` page.
- Master password, server password, Secret Key and entry password fields disable browser autocomplete so Chrome's built-in password manager won't offer to save them.
- Local extension metadata (`server`, `username`, `headerRev`, `cursor`) carries an HMAC-SHA256 tag derived from the vault key, so tampering with Chrome storage while locked stops unlock cleanly.
- It locks after 10 idle minutes (checked both by alarms and on background access), when Windows locks, on browser startup and when the browser closes. While unlocked, the vault key stays in `chrome.storage.session` restricted to `TRUSTED_CONTEXTS`.
- The key-stretching work runs in a worker that is terminated afterwards, and temporary key buffers are zeroed after use.
- Copied passwords are cleared from the clipboard after 30 seconds, and right away if you lock the vault first. Windows clipboard history can still keep a copy if it's turned on.

## Windows and Android

Both apps store encrypted entries in a local WebView profile. The saved account includes the Secret Key. Windows protects that record with DPAPI for the current user. Android encrypts it with an AES-GCM key held in Android Keystore. The recovery sheet is plain text. Keep it private and remove extra copies from Downloads.

The apps load the packaged interface from a local origin. The native host limits server requests to the vault API and requires HTTPS in release builds. Site links open in the system browser. Test builds can also use a loopback server.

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

The design uses published algorithms and existing libraries (`opaque-ke`, `argon2`, `chacha20poly1305`, `ed25519-dalek`, `hkdf`, `hmac`), but nobody outside the project has reviewed how they fit together.
