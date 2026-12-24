# Security policy

Keepsake stores and syncs encrypted passwords across Windows, Android, Chrome, Edge and your own server. Read [docs/SECURITY.md](../docs/SECURITY.md) for the cryptographic design and threat model.

## Reporting

Please don't open a public issue for a security problem. Use [a private security advisory](https://github.com/RealWhyKnot/Keepsake/security/advisories/new) so we can work out a fix and a disclosure date before anything is published.

I try to reply within 7 days and share an initial assessment within 14. There's no bug bounty.

## In scope

- Vault encryption, key derivation, OPAQUE sign-in, Ed25519 request signing, nonce replay checks or header and item authentication.
- Sync rollbacks, forged headers, cross-account access or anything that lets the server read encrypted vault fields.
- The browser extension filling into the wrong origin, an HTTP downgrade, an invisible input or an iframe, or leaking vault keys from session storage.
- Windows DPAPI or Android Keystore account protection, native bridge origin checks or cleartext requests in release builds.
- Release archives or checksums that don't match what was published.

## Out of scope

- Malware or a keylogger already running inside your signed-in session, or someone with admin access to your PC or root on your phone.
- Losing your master password or losing your Secret Key and every signed-in device.
- Bugs in Chrome, Edge, WebView2, Android System WebView or your reverse proxy themselves.
- Crashes, layout glitches or sync issues without a security impact. Open a normal issue for those.

## Disclosure

I'd rather fix it first and publish after. I'll agree a timeline with you, and you're credited in the advisory unless you ask not to be.
