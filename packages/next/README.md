# @forecode/next

A forecode use case as a Next.js route handler.

`route({ input, actor, handle })` returns a handler on web `Request`/`Response`: validation, the
caller, and the domain's errors as status codes (400, 401, 403, 404, 409, 422).

Part of [forecode](https://github.com/innothinq/forecode): write the domain, forecode does the rest. Apache-2.0.
