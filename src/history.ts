import { existsSync, readFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import { config } from "./config.js";
import { hasAssetBeenSent, isRecord, loadState, writeJson } from "./state.js";

export type Trigger = "startup" | "scheduled" | "manual";
export type Outcome = "previous" | "pending" | "sending" | "sent" | "simulated" | "failed" | "unknown";
export type Photo = { id: string; filename: string; deliveries: Record<string, Outcome> };
export type Run = {
  id: string;
  trigger: Trigger;
  started: string;
  finished?: string;
  status: "running" | "empty" | "success" | "failed" | "partial" | "interrupted";
  dryRun: boolean;
  emails: number;
  error?: string;
  photos: Photo[];
};

export function summary({ photos, ...run }: Run) {
  const count = (status: Outcome) =>
    photos.filter(photo => Object.values(photo.deliveries).includes(status)).length;
  return { ...run, candidates: photos.length, sent: count("sent"), simulated: count("simulated") };
}

const file = join(config.stateDir, "runs.json");
const limit = 50;

function validRun(value: unknown): value is Run {
  return isRecord(value) && typeof value.id === "string" && typeof value.trigger === "string" &&
    typeof value.started === "string" && Number.isFinite(Date.parse(value.started)) &&
    (value.finished === undefined || (typeof value.finished === "string" && Number.isFinite(Date.parse(value.finished)))) &&
    typeof value.status === "string" && typeof value.dryRun === "boolean" &&
    Number.isInteger(value.emails) && Array.isArray(value.photos) &&
    value.photos.every(p => isRecord(p) && typeof p.id === "string" && typeof p.filename === "string" &&
      isRecord(p.deliveries) && Object.values(p.deliveries).every(v => typeof v === "string"));
}

// Only one batch can be in flight. The ledger is committed before the history.
function interrupt(run: Run) {
  run.status = "interrupted";
  run.error = "The process stopped before this sync finished.";
  let state;
  try {
    state = loadState();
  } catch {
    // The startup run will report the ledger error. Keep the dashboard available.
    state = undefined;
  }
  let accepted = false;
  for (const photo of run.photos) {
    for (const [recipient, outcome] of Object.entries(photo.deliveries)) {
      if (outcome !== "sending") continue;
      if (state && hasAssetBeenSent(state, photo.id, recipient)) {
        photo.deliveries[recipient] = "sent";
        accepted = true;
      } else {
        photo.deliveries[recipient] = "unknown";
        run.error = "Delivery outcome unknown. Check sent mail before retrying.";
      }
    }
  }
  if (accepted) run.emails++;
}

export class History {
  runs: Run[] = [];
  warning?: string;

  constructor() {
    if (!config.web || !existsSync(file)) return;
    try {
      const history: unknown = JSON.parse(readFileSync(file, "utf8"));
      if (!Array.isArray(history) || !history.every(validRun)) throw new Error("Invalid runs");
      this.runs = history;
    } catch {
      renameSync(file, `${file}.damaged-${Date.now()}`);
      this.warning = "Damaged history was archived. Previous runs are unavailable.";
      console.error(this.warning);
      return;
    }
    if (this.runs[0]?.status === "running") {
      interrupt(this.runs[0]);
      this.save();
    }
  }

  save(active?: Run) {
    if (!config.web) return;
    if (active && this.runs[0] !== active) this.runs.unshift(active);
    this.runs.length = Math.min(this.runs.length, limit + (this.runs[0]?.status === "running" ? 1 : 0));
    try {
      writeJson(file, this.runs);
    } catch {
      // History is informational. A ledger write failure, by contrast, stops delivery.
      this.warning = "Sync history could not be saved. Check the state volume.";
      console.error(this.warning);
    }
  }
}
