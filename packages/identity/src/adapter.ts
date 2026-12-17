import type { Adapter, AdapterPayload } from "oidc-provider";
import { defineCollection, type Clock, type Store } from "@forecode/core";

/** oidc-provider's storage (sessions, grants, codes, tokens) on the forecode `Store`. */

interface Row {
  model: string;
  id: string;
  payload: AdapterPayload;
  /** Epoch seconds. */
  expiresAt?: number;
}

export const oidcRows = defineCollection<Row>({
  name: "identity_oidc",
  key: (r) => ({ pk: `${r.model}#${r.id}` }),
  indexes: {
    byUid: (r) => (r.payload.uid ? { pk: `uid#${r.model}#${r.payload.uid}` } : undefined),
    byUserCode: (r) => (r.payload.userCode ? { pk: `code#${r.model}#${r.payload.userCode}` } : undefined),
    byGrant: (r) => (r.payload.grantId ? { pk: `grant#${r.payload.grantId}`, sk: `${r.model}#${r.id}` } : undefined),
  },
});

export function storeAdapter(store: Store, clock: Clock) {
  const rows = store.collection(oidcRows);
  const seconds = () => Math.floor(clock.now().getTime() / 1000);
  const live = (row: Row | undefined) => (row && (!row.expiresAt || row.expiresAt > seconds()) ? row.payload : undefined);

  return class StoreAdapter implements Adapter {
    constructor(readonly name: string) {}

    async upsert(id: string, payload: AdapterPayload, expiresIn: number): Promise<void> {
      await rows.put({ model: this.name, id, payload, expiresAt: expiresIn ? seconds() + expiresIn : undefined });
    }

    async find(id: string): Promise<AdapterPayload | undefined> {
      return live((await rows.get({ pk: `${this.name}#${id}` }))?.value);
    }

    async findByUid(uid: string): Promise<AdapterPayload | undefined> {
      return live((await rows.query({ index: "byUid", pk: `uid#${this.name}#${uid}`, limit: 1 })).items[0]?.value);
    }

    async findByUserCode(userCode: string): Promise<AdapterPayload | undefined> {
      return live((await rows.query({ index: "byUserCode", pk: `code#${this.name}#${userCode}`, limit: 1 })).items[0]?.value);
    }

    async consume(id: string): Promise<void> {
      const row = await rows.get({ pk: `${this.name}#${id}` });
      if (row) await rows.put({ ...row.value, payload: { ...row.value.payload, consumed: seconds() } });
    }

    async destroy(id: string): Promise<void> {
      await rows.delete({ pk: `${this.name}#${id}` });
    }

    async revokeByGrantId(grantId: string): Promise<void> {
      let after: string | undefined;
      do {
        const page = await rows.query({ index: "byGrant", pk: `grant#${grantId}`, after, limit: 100 });
        for (const item of page.items) await rows.delete({ pk: `${item.value.model}#${item.value.id}` });
        after = page.next;
      } while (after);
    }
  };
}
