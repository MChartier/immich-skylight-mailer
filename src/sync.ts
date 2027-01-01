import { randomUUID } from "node:crypto";
import dayjs from "dayjs";
import pLimit from "p-limit";
import { config } from "./config.js";
import { History, Outcome, Photo, Run, Trigger } from "./history.js";
import { downloadOriginal, findAlbumIdByName, ImmichAsset, listAlbumAssets } from "./immich.js";
import { toFrameJpeg } from "./image.js";
import { packBatches, sendBatch } from "./mail.js";
import { hasAssetBeenSent, loadState, markAssetSent, saveState } from "./state.js";
import { safeBaseName } from "./util.js";

async function prepare(asset: ImmichAsset, photo: Photo) {
  const content = await toFrameJpeg(await downloadOriginal(asset.id));
  const date = asset.exifInfo?.dateTimeOriginal;
  const base = safeBaseName(photo.filename);
  const name = date ? `${dayjs(date).format("YYYYMMDD_HHmmss")}_${base}` : base;
  const filename = name.endsWith(".jpg") || name.endsWith(".jpeg") ? name : `${name}.jpg`;
  return { photo, filename, content, contentType: "image/jpeg" };
}

async function sync(run: Run, history: History) {
  let problem = "Unable to read delivery records. Check sent.json.";
  try {
    const state = loadState();
    problem = "Unable to read the Immich album. Check the album name and access.";
    const albumId = await findAlbumIdByName(config.album);
    const assets = await listAlbumAssets(albumId);
    const limit = pLimit(4);
    const work = [];
    for (const asset of assets) {
      if (asset.type !== "IMAGE") continue;
      const photo: Photo = {
        id: asset.id,
        filename: asset.originalFileName || `${asset.id}.jpg`,
        deliveries: {}
      };
      for (const to of config.recipients) {
        photo.deliveries[to] = hasAssetBeenSent(state, asset.id, to) ? "previous" : "pending";
      }
      if (!Object.values(photo.deliveries).includes("pending")) continue;
      run.photos.push(photo);
      work.push(limit(() => prepare(asset, photo)));
    }
    if (!work.length) {
      run.status = "empty";
      return;
    }

    problem = "A photo could not be downloaded or converted. No email was sent.";
    // Keep the coordinator busy until the whole pool settles, even on failure.
    const results = await Promise.allSettled(work);
    const prepared = results.map(result => {
      if (result.status === "rejected") throw result.reason;
      return result.value;
    });

    for (const to of config.recipients) {
      const batches = packBatches(prepared.filter(item => item.photo.deliveries[to] === "pending"));
      for (const [i, batch] of batches.entries()) {
        const setOutcome = (value: Outcome) => {
          for (const { photo } of batch) photo.deliveries[to] = value;
        };
        if (!run.dryRun) {
          setOutcome("sending");
          history.save();
        }
        try {
          await sendBatch(to, batch, i, batches.length);
        } catch (error) {
          // A lost connection during DATA may leave the SMTP result ambiguous.
          if (error instanceof Error && "responseCode" in error) {
            problem = "The mail server rejected a batch. Check SMTP settings and the recipient.";
            setOutcome("failed");
          } else {
            problem = "Delivery outcome unknown. Check sent mail before retrying.";
            setOutcome("unknown");
          }
          throw error;
        }
        if (run.dryRun) {
          setOutcome("simulated");
          continue;
        }
        problem = "Email accepted but delivery records could not be saved. Check sent mail before retrying.";
        setOutcome("unknown");
        const now = new Date().toISOString();
        for (const { photo } of batch) markAssetSent(state, photo.id, to, now);
        saveState(state);
        setOutcome("sent");
        run.emails++;
        history.save();
      }
    }
    run.status = "success";
  } catch (error) {
    run.status = run.emails > 0 ? "partial" : "failed";
    run.error = problem;
    console.error(`[${run.trigger}] ${problem}`, error instanceof Error ? error.message : "");
  }
}

export class SyncService {
  readonly history = new History();
  private current?: { run: Run; done: Promise<Run> };

  get active() {
    return this.current?.run;
  }

  start(trigger: Trigger) {
    if (this.current) return { ...this.current, started: false };
    const run: Run = {
      id: randomUUID(), trigger, started: new Date().toISOString(), status: "running",
      dryRun: config.dryRun, emails: 0, photos: []
    };
    // Reserve the slot synchronously, before the first external call.
    const done = Promise.resolve().then(async () => {
      this.history.save(run);
      await sync(run, this.history);
      run.finished = new Date().toISOString();
      this.history.save();
      this.current = undefined;
      if (config.logLevel !== "error") {
        console.log(`[${run.finished}] ${trigger} sync: ${run.status}, ${run.photos.length} candidates, ${run.emails} emails`);
      }
      return run;
    });
    this.current = { run, done };
    return { ...this.current, started: true };
  }
}
