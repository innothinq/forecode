import type { Adapter, AdapterPayload } from "oidc-provider";
import { defineCollection, type Clock, type Store } from "@forecode/core";

/** oidc-provider's storage (sessions, grants, codes, tokens) on the forecode `Store`. */

interface Row {
  model: string;
  id: string;
  payload: AdapterPayload;
  /** Epoch seconds. */
  expiresAt?: number;
  /** From the payload, to be found by (`<model>#<value>`, as an interaction's uid is unique only per model). */
  uid?: string;
  userCode?: string;
  grantId?: string;
}

export const oidcRows = defineCollection<Row>({
  name: "identity_oidc",
  key: ["model", "id"],
  indexes: { uid: {}, userCode: {}, grantId: {} },
  types: { expiresAt: "number" },
});

/** `clients`: the apps registered at runtime, which oidc-provider asks the adapter for (model `Client`). */
export function storeAdapter(store: Store, clock: Clock, clients?: (id: string) => Promise<AdapterPayload | undefined>) {
  const rows = store.collection(oidcRows);
  const seconds = () => Math.floor(clock.now().getTime() / 1000);
  const live = (row: Row | undefined) => (row && (!row.expiresAt || row.expiresAt > seconds()) ? row.payload : undefined);

  return class StoreAdapter implements Adapter {
    constructor(readonly name: string) {}

    async upsert(id: string, payload: AdapterPayload, expiresIn: number): Promise<void> {
      const scoped = (value: unknown) => (typeof value === "string" ? `${this.name}#${value}` : undefined);
      await rows.put({
        model: this.name,
        id,
        payload,
        expiresAt: expiresIn ? seconds() + expiresIn : undefined,
        uid: scoped(payload.uid),
        userCode: scoped(payload.userCode),
        grantId: typeof payload.grantId === "string" ? payload.grantId : undefined,
      });
    }

    async find(id: string): Promise<AdapterPayload | undefined> {
      if (this.name === "Client") return clients?.(id);
      return live((await rows.get({ model: this.name, id }))?.value);
    }

    async findByUid(uid: string): Promise<AdapterPayload | undefined> {
      return live((await rows.find({ uid: `${this.name}#${uid}` }, { limit: 1 })).items[0]?.value);
    }

    async findByUserCode(userCode: string): Promise<AdapterPayload | undefined> {
      return live((await rows.find({ userCode: `${this.name}#${userCode}` }, { limit: 1 })).items[0]?.value);
    }

    async consume(id: string): Promise<void> {
      const row = await rows.get({ model: this.name, id });
      if (row) await rows.put({ ...row.value, payload: { ...row.value.payload, consumed: seconds() } });
    }

    async destroy(id: string): Promise<void> {
      await rows.delete({ model: this.name, id });
    }

    async revokeByGrantId(grantId: string): Promise<void> {
      let after: string | undefined;
      do {
        const page = await rows.find({ grantId }, { after, limit: 100 });
        for (const item of page.items) await rows.delete({ model: item.value.model, id: item.value.id });
        after = page.next;
      } while (after);
    }
  };
}
