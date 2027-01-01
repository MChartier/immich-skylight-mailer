import { createServer } from "node:http";
import { createServer as tcpServer } from "node:net";
import { once } from "node:events";
import { createInterface } from "node:readline";
import sharp from "sharp";

export async function listen(server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return server.address().port;
}

export async function newPort() {
  const socket = tcpServer();
  const port = await listen(socket);
  await new Promise(resolve => socket.close(resolve));
  return port;
}

export async function fixtures() {
  const jpeg = await sharp({ create: {
    width: 16, height: 16, channels: 3, background: "#19705a"
  }}).jpeg().toBuffer();
  const fake = {
    assets: [], images: new Map(), requests: [], messages: [],
    rejectMessage: 0, unavailable: false, beforeDownload: undefined
  };
  const immich = createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost");
    fake.requests.push(req.url);
    if (req.headers["x-api-key"] !== "test-key") return res.writeHead(403).end();
    if (fake.unavailable) return res.writeHead(503).end("test-key smtp-secret");
    res.setHeader("Content-Type", "application/json");
    if (url.pathname === "/api/albums") {
      return res.end(JSON.stringify([{ albumName: "Skylight Outbox", id: "album" }]));
    }
    if (url.pathname === "/api/search/metadata") {
      let body = "";
      for await (const chunk of req) body += chunk;
      const { page } = JSON.parse(body);
      const items = fake.assets.slice((page - 1) * 2, page * 2);
      const nextPage = page * 2 < fake.assets.length ? String(page + 1) : null;
      return res.end(JSON.stringify({ assets: { items, nextPage } }));
    }
    const asset = url.pathname.match(/^\/api\/assets\/([^/]+)\/(original|thumbnail)$/);
    if (!asset || !fake.assets.some(a => a.id === asset[1])) return res.writeHead(404).end("test-key");
    if (asset[2] === "original") await fake.beforeDownload?.(asset[1]);
    res.writeHead(200, { "Content-Type": "image/jpeg" });
    res.end(fake.images.get(asset[1]) ?? jpeg);
  });
  // Small SMTP sink so tests exercise real Nodemailer envelope and MIME handling.
  const smtp = tcpServer(socket => {
    let to, data;
    const reply = text => socket.write(text + "\r\n");
    reply("220 localhost");
    createInterface({ input: socket, crlfDelay: Infinity }).on("line", line => {
      if (data) {
        if (line !== ".") return data.push(line);
        fake.messages.push({ to, body: data.join("\n") });
        data = null;
        return reply(fake.messages.length === fake.rejectMessage ? "550 smtp-secret" : "250 OK");
      }
      if (line.startsWith("EHLO")) return reply("250-localhost\r\n250 AUTH PLAIN");
      if (line.startsWith("AUTH")) return reply("235 OK");
      if (line.startsWith("RCPT TO:")) to = line.match(/<([^>]+)>/)[1];
      if (line === "DATA") {
        data = [];
        return reply("354 Go");
      }
      if (line === "QUIT") return socket.end("221 Bye\r\n");
      reply("250 OK");
    });
  });
  const port = await listen(immich);
  const smtpPort = await listen(smtp);
  fake.env = {
    IMMICH_BASE_URL: `http://127.0.0.1:${port}`, IMMICH_API_KEY: "test-key",
    IMMICH_WEB_URL: "https://immich.example.com", IMMICH_ALBUM_NAME: "Skylight Outbox",
    SMTP_HOST: "127.0.0.1", SMTP_PORT: String(smtpPort), SMTP_USER: "test-login", SMTP_PASS: "smtp-secret",
    FROM_EMAIL: "photos@example.com", TO_EMAILS: "home@example.com,cabin@example.com", DRY_RUN: "0",
    TZ: "America/Los_Angeles", CRON_EXPRESSION: "", WEB_ORIGIN: "", LOG_LEVEL: "error",
    MAX_ATTACHMENTS_PER_EMAIL: "20", MAX_EMAIL_TOTAL_BYTES: "24000000",
    TARGET_WIDTH: "1280", TARGET_HEIGHT: "800", JPEG_QUALITY: "85", STRIP_METADATA: "1"
  };
  fake.close = () => {
    immich.close();
    immich.closeAllConnections();
    smtp.close();
  };
  return fake;
}
