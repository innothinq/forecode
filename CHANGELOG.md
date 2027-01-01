# Changelog

What changes for someone who uses forecode. [Versions and what they promise](docs/decisions/0008-stability.md).

## 2.0.0-beta.3

### Changed

- No service has a Dockerfile any more. `forecode deploy` builds a Next.js app or a program in `src/main.ts` into an image
  that runs without root; a `Dockerfile` in the repository is not read. To run an image you build yourself, use `--no-build`.
- `@forecode/identity` has no Dockerfile either: forecode.dev builds it the same way.

## 2.0.0-beta.2

### New

- **Identity:** AI agents connect to an app by OAuth, with nothing but its MCP address: `apps.<app>.mcp` (experimental).
  The person sees what the agent asks for and chooses. [Decision](docs/decisions/0010-agents-by-oauth.md).
- `identityAuthenticator` also accepts the access tokens of these agents, as the person's AI.

## 2.0.0-beta.1

### Breaking

- **Files:** in the cluster `ports.storage` needs an S3 store (`S3_ENDPOINT`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`,
  `S3_SECRET_ACCESS_KEY` in the secret `<service>-s3`). Without one it fails; before, files were lost at the next restart.
- **Files:** every adapter refuses a key with an empty part, `.` or `..`.
- **Manifests:** `S3_ENDPOINT` is no longer set to an address in the reference cluster. It comes from the secret or from
  `s3Endpoint`.
- **Language:** messages and sign-in pages are English unless the browser asks for German. An identity whose admins
  want German mails sets `language: "de"`.
- **Identity:** `defaultTexts` holds the texts per language (`defaultTexts.de`).

### New

- `versionedLog` reads events of an earlier form in the newest one (experimental).
- `toResponse(error, request)` answers in the language of the request.
- Every export has a level: stable, adapter or experimental (`docs/api.json`).
- [Backup and restore](docs/backup.md), [security policy](SECURITY.md).

### Fixed

- The shared workflow `service.yml` checks services without a lockfile, which new ones are since 2.0.0-alpha.11.

## 2.0.0-alpha.11 to alpha.14

- Apps name major versions in `stack`; each build takes the newest minor ones. New: `forecode install`, `audit`, `upgrade`.
- `forecode deploy` builds the image and refuses known critical or high vulnerabilities.
- Pre-releases are npm's `latest`, so no command needs `@next`.
