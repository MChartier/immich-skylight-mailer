import { once } from "node:events";
import cron, { ScheduledTask } from "node-cron";
import { config } from "./config.js";
import { SyncService } from "./sync.js";
import { dashboard } from "./web.js";

if (config.schedule && !cron.validate(config.schedule)) throw new Error("Invalid CRON_EXPRESSION");
const service = new SyncService();
let task: ScheduledTask | undefined;

function schedule() {
  return cron.schedule(config.schedule, () => service.start("scheduled").done, { timezone: config.timezone });
}

if (config.web) {
  const server = dashboard(service, () => task?.getNextRun() ?? null);
  server.listen(config.web.port, "0.0.0.0");
  await once(server, "listening");
  if (config.schedule) task = schedule();
  console.log(`Dashboard listening on port ${config.web.port}`);
  service.start("startup");
} else {
  const run = await service.start("startup").done;
  if (run.status === "failed" || run.status === "partial") process.exitCode = 1;
  else if (config.schedule) task = schedule();
}
