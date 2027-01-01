import { test, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import sharp from "sharp";
import { fixtures, newPort } from "./fixtures.mjs";

const fake = await fixtures();
const dir = mkdtempSync(join(tmpdir(), "skylight-test-"));
const home = "home@example.com", cabin = "cabin@example.com";
const sent = join(dir, "sent.json"), runs = join(dir, "runs.json");
const read = file => JSON.parse(readFileSync(file, "utf8"));
const save = (file, value) => writeFileSync(file, JSON.stringify(value));
const photo = id => ({ id, type: "IMAGE", originalFileName: "same.jpg" });
const origin = `http://127.0.0.1:${await newPort()}`;
Object.assign(process.env, fake.env, { STATE_DIR: dir, WEB_ORIGIN: origin });
const { SyncService } = await import("../dist/sync.js");
const { config } = await import("../dist/config.js");
const { dashboard } = await import("../dist/web.js");
const { toFrameJpeg } = await import("../dist/image.js");

after(() => {
  fake.close();
  rmSync(dir, { recursive: true, force: true });
});

beforeEach(() => {
  for (const file of [sent, runs]) rmSync(file, { force: true });
  Object.assign(fake, { assets: [photo("a"), photo("b"), photo("c"), { type: "VIDEO", id: "v" }],
    messages: [], requests: [], rejectMessage: 0, unavailable: false, beforeDownload: undefined });
  fake.images.clear();
  config.dryRun = false;
});

test("fresh history, pagination, equal filenames, recipient deduplication and restart", async () => {
  save(sent, { assetRecipients: { a: { [home]: "2026-01-01" }, b: { [home]: "2026-01-01" } } });
  const service = new SyncService();
  assert.deepEqual(service.history.runs, []);
  const run = await service.start("manual").done;
  assert.equal(run.status, "success");
  assert.equal(run.photos.length, 3);
  assert.equal(run.photos[0].deliveries[home], "previous");
  assert.deepEqual(fake.messages.map(m => [m.to, (m.body.match(/Content-Disposition: attachment/g) || []).length]),
    [[home, 1], [cabin, 3]]);
  assert.equal(read(sent).assetRecipients.a[home], "2026-01-01");
  const next = new SyncService();
  assert.equal((await next.start("startup").done).status, "empty");
  assert.equal(fake.messages.length, 2);
  assert.deepEqual(read(runs).map(r => r.status), ["empty", "success"]);
});

test("partial SMTP rejection checkpoints batch one and retries only the missing pairs", async () => {
  fake.rejectMessage = 2;
  const service = new SyncService();
  const run = await service.start("manual").done;
  assert.equal(run.status, "partial");
  assert.equal(run.emails, 1);
  assert.equal(run.photos[0].deliveries[cabin], "failed");
  assert.equal(read(sent).assetRecipients.c[cabin], undefined);
  assert.doesNotMatch(readFileSync(runs, "utf8"), /smtp-secret|test-key/);
  assert.equal((await new SyncService().start("scheduled").done).status, "success");
  assert.deepEqual(fake.messages.map(m => m.to), [home, cabin, cabin]);
});

test("a failed conversion holds the lock until unrelated downloads settle", async () => {
  fake.images.set("a", Buffer.from("invalid"));
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  fake.beforeDownload = id => id === "b" && gate;
  const service = new SyncService();
  const job = service.start("startup");
  await delay(100);
  const tick = service.start("scheduled");
  release();
  assert.equal(tick.started, false);
  assert.equal(job.run.id, tick.run.id);
  assert.equal((await job.done).status, "failed");
  assert.equal(fake.messages.length, 0);
  fake.images.clear();
  assert.equal((await service.start("manual").done).status, "success");
});

test("legacy records migrate, dry runs do not send, and history pruning leaves the ledger intact", async () => {
  save(sent, { sentAssetIds: { a: "2026-01-01" } });
  config.dryRun = true;
  const service = new SyncService();
  const dry = await service.start("manual").done;
  assert.equal(dry.photos[0].deliveries[home], "simulated");
  assert.equal(dry.photos.length, 2);
  assert.deepEqual(read(sent).assetRecipients, { a: { [home]: "2026-01-01", [cabin]: "2026-01-01" } });
  fake.assets = [photo("a")];
  for (let i = 0; i < 50; i++) await service.start("scheduled").done;
  assert.equal(fake.messages.length, 0);
  assert.equal(read(runs).length, 50);
  assert.ok(read(runs).every(r => r.status === "empty"));
  assert.ok(read(sent).assetRecipients.a[home]);
});

test("recover interrupted writes without inventing successful sends", async () => {
  const run = await new SyncService().start("manual").done;
  run.status = "running";
  delete run.finished;
  run.emails = 1;
  for (const p of run.photos) p.deliveries[cabin] = "sending";
  save(runs, [run]);
  const recovered = new SyncService().history.runs[0];
  assert.equal(recovered.status, "interrupted");
  assert.equal(recovered.emails, 2);
  assert.equal(recovered.photos[0].deliveries[cabin], "sent");
  save(runs, [run]);
  save(sent, { assetRecipients: {} });
  assert.equal(new SyncService().history.runs[0].photos[0].deliveries[cabin], "unknown");
});

test("damaged history is isolated and an invalid ledger blocks sending", async () => {
  save(runs, [{ malformed: true }]);
  save(sent, { unexpected: {} });
  const service = new SyncService();
  assert.ok(service.history.warning);
  assert.ok(readdirSync(dir).some(p => p.includes("damaged")));
  assert.equal((await service.start("manual").done).status, "failed");
  assert.deepEqual(read(sent), { unexpected: {} });
  assert.equal(fake.messages.length, 0);
});

test("API enforces host, origin, method, run membership and lazy image access", async t => {
  const service = new SyncService();
  const server = dashboard(service, () => null);
  t.after(() => { server.close(); server.closeAllConnections(); });
  server.listen(Number(new URL(origin).port), "127.0.0.1");
  await once(server, "listening");
  const base = origin;
  const api = (path, options) => fetch(base + path, options);
  assert.equal((await fetch(base.replace("127.0.0.1", "localhost"))).status, 403);
  for (const path of ["/", "/app.js", "/style.css"]) assert.ok((await api(path)).ok);
  assert.equal((await api("/api/sync")).status, 405);
  for (const headers of [{}, { origin: "https://elsewhere.example" }]) {
    assert.equal((await api("/api/sync", { method: "POST", headers })).status, 403);
  }
  assert.equal(fake.requests.length, 0);
  const post = { method: "POST", headers: { origin: base } };
  assert.equal((await api("/api/sync", { ...post, body: "override" })).status, 400);
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  fake.beforeDownload = () => gate;
  const first = await api("/api/sync", post);
  const second = await api("/api/sync", post);
  const tick = service.start("scheduled");
  release();
  assert.equal(first.status, 202);
  assert.equal(second.status, 200);
  const { id } = await first.json();
  assert.equal((await second.json()).id, id);
  assert.equal(tick.run.id, id);
  await tick.done;
  const detail = "/api/runs/" + id;
  for (const path of ["/api/status", "/api/runs", detail]) {
    const result = await api(path);
    assert.equal(result.headers.get("cache-control"), "no-store");
    assert.doesNotMatch(await result.text(), /test-key|test-login|smtp-secret|base64/);
  }
  assert.equal((await (await api("/api/runs")).json())[0].sent, 3);
  assert.equal((await api("/api/runs/unknown")).status, 404);
  assert.equal((await api(detail + "/photos/other/thumbnail")).status, 404);
  assert.ok(!fake.requests.some(r => r.includes("thumbnail")));
  const thumb = detail + "/photos/a/thumbnail";
  assert.equal((await api(thumb)).headers.get("content-type"), "image/jpeg");
  assert.ok(fake.requests.at(-1).endsWith("thumbnail?size=thumbnail"));
  fake.assets = [];
  assert.equal((await api(thumb)).status, 502);
  assert.equal((await (await api(detail)).json()).photos.length, 3);
});

test("tagged JPEG documents the current STRIP_METADATA behavior", async () => {
  const tagged = await sharp(await sharp({ create: {
    width: 8, height: 8, channels: 3, background: "#fff"
  }}).jpeg().toBuffer()).withExif({ IFD0: { Artist: "test artist" } }).jpeg().toBuffer();
  const metadata = await sharp(await toFrameJpeg(tagged)).metadata();
  assert.ok(metadata.exif?.includes(Buffer.from("test artist")));
});

async function waitFor(check) {
  for (let i = 0; i < 120; i++) {
    if (await check()) return;
    await delay(50);
  }
  assert.fail("Timed out waiting for mailer");
}

for (const web of [false, true]) {
  for (const scheduled of [false, true]) {
    test(`process lifecycle: web=${web} scheduled=${scheduled}`, async t => {
      const port = await newPort();
      const url = "http://127.0.0.1:" + port;
      fake.unavailable = web || !scheduled;
      fake.assets = [];
      const launch = () => spawn(process.execPath, ["dist/index.js"], {
        env: { ...process.env, ...fake.env, STATE_DIR: dir, WEB_PORT: String(port),
          WEB_ORIGIN: web ? url : "", CRON_EXPRESSION: scheduled ? "0 21 * * 0" : "" },
        stdio: ["ignore", "ignore", "inherit"]
      });
      const child = launch();
      t.after(async () => {
        if (child.exitCode === null && child.signalCode === null) {
          const exited = once(child, "exit");
          child.kill();
          await exited;
        }
      });
      if (!web && !scheduled) {
        assert.equal((await once(child, "exit"))[0], 1);
        fake.unavailable = false;
        assert.equal((await once(launch(), "exit"))[0], 0);
      } else if (web) {
        await waitFor(async () => {
          if (!existsSync(runs)) return false;
          const items = await (await fetch(url + "/api/runs")).json();
          return items[0]?.status === "failed";
        });
        const status = await (await fetch(url + "/api/status")).json();
        assert.equal(Boolean(status.nextRun), scheduled);
        if (scheduled) {
          const next = new Date(status.nextRun);
          const remaining = next.getTime() - Date.now();
          assert.ok(remaining > 0 && remaining <= 169 * 3600000);
          const time = next.toLocaleString("en-US", {
            weekday: "short", hour: "numeric", minute: "2-digit", timeZone: "America/Los_Angeles"
          });
          assert.match(time, /^Sun,? 9:00 PM$/);
        }
        fake.unavailable = false;
        const post = await fetch(url + "/api/sync", { method: "POST", headers: { origin: url } });
        assert.equal(post.status, 202);
        const { id } = await post.json();
        await waitFor(async () => {
          const run = await (await fetch(url + "/api/runs/" + id)).json();
          if (run.status === "running") return false;
          assert.equal(run.status, "empty", run.error);
          return true;
        });
      } else {
        await waitFor(() => fake.requests.includes("/api/search/metadata"));
        assert.equal(child.exitCode, null);
      }
      assert.equal(existsSync(runs), web);
    });
  }
}
