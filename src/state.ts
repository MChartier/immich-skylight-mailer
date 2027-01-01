import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { config } from "./config.js";

const ledger = join(config.stateDir, "sent.json");

export type SentState = {
  assetRecipients: Record<string, Record<string, string>>;
};

export function writeJson(path: string, data: unknown) {
  mkdirSync(config.stateDir, { recursive: true });
  const temp = `${path}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temp, JSON.stringify(data), { mode: 0o600 });
    renameSync(temp, path);
  } finally {
    rmSync(temp, { force: true });
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function timestamps(value: unknown): value is Record<string, string> {
  return isRecord(value) && Object.values(value).every(t => typeof t === "string" && t.length > 0);
}

export function loadState(): SentState {
  if (!existsSync(ledger)) {
    const state = { assetRecipients: {} };
    saveState(state);
    return state;
  }

  const raw: unknown = JSON.parse(readFileSync(ledger, "utf8"));
  if (isRecord(raw)) {
    const records = raw.assetRecipients;
    if (isRecord(records) && Object.values(records).every(timestamps)) {
      return { assetRecipients: records as SentState["assetRecipients"] };
    }
    if (!("assetRecipients" in raw) && timestamps(raw.sentAssetIds)) {
      const state: SentState = { assetRecipients: {} };
      for (const [id, timestamp] of Object.entries(raw.sentAssetIds)) {
        state.assetRecipients[id] = Object.fromEntries(config.recipients.map(to => [to, timestamp]));
      }
      saveState(state);
      return state;
    }
  }
  // An empty fallback here would resend the entire album.
  throw new Error("Invalid delivery records in sent.json");
}

export function saveState(state: SentState) {
  writeJson(ledger, state);
}

export function hasAssetBeenSent(state: SentState, assetId: string, recipient: string) {
  return Object.hasOwn(state.assetRecipients, assetId) &&
    Object.hasOwn(state.assetRecipients[assetId], recipient);
}

export function markAssetSent(state: SentState, assetId: string, recipient: string, timestamp: string) {
  if (!Object.hasOwn(state.assetRecipients, assetId)) state.assetRecipients[assetId] = {};
  state.assetRecipients[assetId][recipient] = timestamp;
}
