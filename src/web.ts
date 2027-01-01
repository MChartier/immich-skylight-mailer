import { readFileSync } from "node:fs";
import { createServer, IncomingMessage, ServerResponse } from "node:http";
import { config, deliverySettings } from "./config.js";
import { summary } from "./history.js";
import { thumbnail } from "./immich.js";
import { SyncService } from "./sync.js";

function json(res: ServerResponse, code: number, body: unknown) {
  res.writeHead(code, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(body));
}

export function dashboard(service: SyncService, nextRun: () => Date | null) {
  const { origin } = config.web!;
  const settings = deliverySettings();
  const assets = new Map([
    ["/", { type: "text/html", file: "index.html" }],
    ["/app.js", { type: "text/javascript", file: "app.js" }],
    ["/style.css", { type: "text/css", file: "style.css" }]
  ]);
  const files = new Map([...assets].map(([path, { type, file }]) =>
    [path, { type, data: readFileSync(new URL(`../public/${file}`, import.meta.url)) }]));

  async function handle(req: IncomingMessage, res: ServerResponse) {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Content-Security-Policy", "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'; form-action 'none'");
    res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    if (req.headers.host?.toLowerCase() !== origin.host) return json(res, 403, { error: "Invalid host" });

    const path = req.url || "/";
    if (path === "/api/sync" && req.method === "POST") {
      if (req.headers.origin !== origin.origin) return json(res, 403, { error: "Invalid origin" });
      if (req.headers["transfer-encoding"] || Number(req.headers["content-length"] || 0)) {
        return json(res, 400, { error: "Sync takes no parameters" });
      }
      const { started, run } = service.start("manual");
      return json(res, started ? 202 : 200, { id: run.id });
    }
    if (req.method !== "GET" || path === "/api/sync") return json(res, 405, { error: "Method not allowed" });

    const asset = files.get(path);
    if (asset) {
      res.writeHead(200, { "Content-Type": asset.type + "; charset=utf-8" });
      return res.end(asset.data);
    }
    const { runs, warning } = service.history;
    if (path === "/api/status") {
      return json(res, 200, { settings, nextRun: nextRun(), warning,
        active: service.active ? summary(service.active) : null,
        latest: runs[0]?.id ?? null });
    }
    if (path === "/api/runs") return json(res, 200, runs.map(summary));

    const match = path.match(/^\/api\/runs\/([\w-]+)(?:\/photos\/([\w-]+)\/thumbnail)?$/);
    const run = match && runs.find(item => item.id === match[1]);
    if (!match || !run) return json(res, 404, { error: "Run not found" });
    const id = match[2];
    if (!id) return json(res, 200, run);
    if (!run.photos.some(photo => photo.id === id)) return json(res, 404, { error: "Photo not found" });

    try {
      const image = await thumbnail(id);
      if (!/^image\/(webp|jpeg|png|avif)$/.test(image.type)) throw new Error("Unexpected preview type");
      const bytes = Buffer.from(await image.arrayBuffer());
      res.writeHead(200, { "Content-Type": image.type });
      res.end(bytes);
    } catch {
      json(res, 502, { error: "Preview unavailable" });
    }
  }

  return createServer((req, res) => {
    handle(req, res).catch(() => {
      if (!res.headersSent) json(res, 500, { error: "Request failed" });
      else res.destroy();
    });
  });
}
