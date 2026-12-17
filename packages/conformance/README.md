# @forecode/conformance

The contract of every port, as test suites.

`storeSuite`, `eventLogSuite`, `storageSuite`: an adapter passes them unchanged.

```ts
storeSuite("my adapter", async () => ({ subject: new MyStore(), close: async () => {} }));
```

Part of [forecode](https://github.com/innothinq/forecode): write the domain, forecode does the rest. Apache-2.0.
