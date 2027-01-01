# 0009: forecode speaks English, and German to who asks for it

**Status:** accepted, since 2.0.0-beta.1

## Context

The documentation is in English, but messages such as "Bitte anmelden." and the sign-in pages were German for everyone.

## Decision

- forecode's own messages and the sign-in pages are in the language of the request (`Accept-Language`), German or English;
  English when it names neither. The sign-in mail is in the language of the page it was asked for on.
- `language` in the identity's configuration sets the one for everybody else, and for the mails to the admins.
  `texts` still replaces single texts, in every language.
- Errors of the identity's administration are in English.
- Programs go by the `error` code, never by the message.

## Consequences

- People with a German browser see what they saw before. Callers without `Accept-Language`, such as most AIs, get English.
- An identity whose admins want their mails in German sets `language: "de"`.
