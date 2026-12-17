import { eventLogSuite, storageSuite, storeSuite } from "@forecode/conformance";
import { MemoryEventLog, MemoryStorage, MemoryStore } from "./index.ts";

storeSuite("memory", async () => ({ subject: new MemoryStore() }));
eventLogSuite("memory", async () => ({ subject: new MemoryEventLog() }));
storageSuite("memory", async () => ({ subject: new MemoryStorage() }));
