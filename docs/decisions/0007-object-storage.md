# 0007: Objects are kept in any store that speaks S3

**Status:** accepted, since 2.0.0-beta.1

## Context

In the cluster `ports.storage` was in memory: every file was gone after a restart, without an error.

## Decision

- `@forecode/kubernetes` keeps objects over S3, path-style, which SeaweedFS, MinIO, AWS and others understand.
- `uses: { storage: true }` gives the service the secret `<service>-s3` as its environment: `S3_ENDPOINT`, `S3_BUCKET`,
  `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, and `S3_REGION` where the store wants one. The bucket exists already.
- Without these, storing and reading **fail**. With only some of them the service does not start.
- A key is a path: no empty part, no `.` or `..`. Memory, folder and S3 refuse the same keys.
- Requests are signed by `aws4fetch`, which has no dependencies, not by the AWS SDK.

## Consequences

- A service that stored files in the cluster without noticing that they were lost now gets an error.
- The manifests no longer assume an address of the store. A cluster can give one as `s3Endpoint`.
- An object is in memory as a whole while it is read or written. Large files need streams, which the port does not have yet.
