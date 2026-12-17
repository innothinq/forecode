import { defineService } from "@forecode/deploy";

/** Everything the platform needs to run this service; nothing about it lives in `infrastructure`. */
export default defineService({
  name: "readings",
  hosts: ["readings.example.com"],
  uses: { database: true, bus: true },
  events: { publishes: ["readings.reading.published"], subscribes: ["library.corpus.released"] },
  schedules: [{ name: "reanchor", cron: "30 3 * * *", command: ["node", "dist/jobs/reanchor.js"] }],
});
