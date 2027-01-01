# 0010: AI agents connect by OAuth, with the address alone

**Status:** accepted, since 2.0.0-beta.2 (experimental)

## Context

An AI agent needed a personal token: made on one page, copied, pasted into another. People paste secrets into the wrong
place, and a token in the connector of a shared account lets everybody there act as one person.

## Decision

- An app of the identity names its MCP address (`apps.<app>.mcp.url`). Agents connect to it as the
  [MCP authorization](https://modelcontextprotocol.io/specification/2025-06-18/basic/authorization) describes: they find the
  identity, register themselves (RFC 7591) and use the authorization code with PKCE.
- Anyone can register, so **an agent is not an app**. Its client ID starts with `agent_`. The person always sees a page with
  its name, where it returns and each scope, and can allow fewer.
- Its access token is for the one MCP address (RFC 8707) for an hour. It is refused at userinfo and at the identity's own
  API, so it never passes for the person: to the app it is their AI, with the scopes allowed.
- A connection lasts 90 days at most (`mcp.days`). It is listed with the personal tokens and ended there, at once.
- Refresh tokens work once. One used twice ends the connection.
- Agents that nobody agreed to are deleted after a day; at most 300 register in an hour.

## Consequences

- The app answers 401 with `WWW-Authenticate: Bearer resource_metadata="…"` and serves that document; `identityAuthenticator`
  checks the tokens as it checks the others.
- Redirects are https, or http on the person's own computer. Agents that need a scheme of their own use a personal token.
- Personal tokens stay, for scripts and for agents without a browser.
