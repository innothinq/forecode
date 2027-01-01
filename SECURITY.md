# Security

## Report a vulnerability

Please report it privately: on GitHub, **Security → Report a vulnerability** in
[this repository](https://github.com/innothinq/forecode/security/advisories/new). Do not open an issue or a pull request for it.

Say which package and version it is about, what an attacker can do, and how to reproduce it. We answer there, work on the
fix with you in private, and name you in the advisory if you like.

## What gets fixes

The newest version. Until 2.0.0 that is the newest pre-release.

A vulnerability in a package your service uses, such as Next.js, needs no version of forecode: `forecode deploy` takes the
newest minor versions and refuses known critical or high vulnerabilities. `forecode audit` shows them.
