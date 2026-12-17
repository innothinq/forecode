# @forecode/auth

How a service finds its caller.

- `identityAuthenticator({ issuer, app })`: personal tokens of AIs by introspection, access tokens of
  people by userinfo, cached briefly; gives a `Caller` with origin (person or AI), roles and scopes.
- `localAuthenticator({ ayse: { roles } })`: fixed people for tests and the local run.
- `callerOf(authenticator)` for `handler`, `mcp` and `route`.

Part of [forecode](https://github.com/innothinq/forecode): write the domain, forecode does the rest. Apache-2.0.
