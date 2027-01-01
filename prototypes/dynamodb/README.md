# Prototype: the ports on DynamoDB

Not published, and no promise. It answers one question before the API is fixed: do `Store` and `EventLog` hold on a database
that is not SQL?

**They do.** It passes the same conformance suites as PostgreSQL, and the example service runs on it without a change.

```sh
docker run -p 8000:8000 amazon/dynamodb-local
FORECODE_TEST_DYNAMODB_URL=http://localhost:8000 npx vitest run prototypes
```

It ran against DynamoDB Local, not against AWS: nothing here says how fast it is or what it costs.

## What it showed

| Finding | What it means |
| --- | --- |
| A find must see the put before it. Global secondary indexes follow later, so they cannot be used. | The prototype writes an item once per way it is found, in one transaction. The contract stays; each index costs a write. |
| Every append moves one counter, so that positions have no gaps and no reader skips an event. | All appends of a service wait for each other, as they do on PostgreSQL. |
| A transaction has at most 100 items. | At most 32 events in one append. A limit in the port would be better than one in an adapter. |
| `scan` gives all items in the order of the key. | One partition per collection, which limits writes. `scan` is for inspection only; its order could be dropped. |
| An item is at most 400 KB, a sort key 1 KB. | Large values belong in the object storage. |

## Before it can become `@forecode/aws`

Object storage works already over S3. Missing are the bus, mail, secrets, the deployment itself, and a test on AWS.
