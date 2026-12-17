import { eventLogSuite, storeSuite } from "@forecode/conformance";
import { MemoryEventLog, MemoryStore } from "./index";

storeSuite("memory", async () => ({ subject: new MemoryStore() }));
eventLogSuite("memory", async () => ({ subject: new MemoryEventLog() }));
