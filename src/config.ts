const env = process.env;

function required(name: string) {
  const value = env[name];
  if (!value) throw new Error(`Missing ${name}`);
  return value;
}

function integer(name: string, fallback: number, max = Number.MAX_SAFE_INTEGER) {
  const value = Number(env[name] || fallback);
  if (!Number.isSafeInteger(value) || value < 1 || value > max) {
    throw new Error(`Invalid ${name}`);
  }
  return value;
}

function webOrigin(raw: string) {
  const url = new URL(raw);
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password ||
      url.pathname !== "/" || url.search || url.hash) {
    throw new Error("WEB_ORIGIN must be an HTTP(S) origin");
  }
  return url;
}

const recipients = [...new Set(required("TO_EMAILS").split(",").map(s => s.trim()).filter(Boolean))];
if (!recipients.length) throw new Error("Missing recipients");
const smtpUser = required("SMTP_USER");
const origin = env.WEB_ORIGIN ? webOrigin(env.WEB_ORIGIN) : undefined;

export const config = {
  stateDir: env.STATE_DIR || "/app/state",
  schedule: env.CRON_EXPRESSION || "",
  timezone: env.TZ || Intl.DateTimeFormat().resolvedOptions().timeZone,
  dryRun: env.DRY_RUN === "1",
  logLevel: env.LOG_LEVEL || "info",
  web: origin && { origin, port: integer("WEB_PORT", 8080, 65535) },
  immichUrl: required("IMMICH_BASE_URL"),
  apiKey: required("IMMICH_API_KEY"),
  album: required("IMMICH_ALBUM_NAME"),
  smtp: {
    host: required("SMTP_HOST"),
    port: integer("SMTP_PORT", 587, 65535),
    auth: { user: smtpUser, pass: required("SMTP_PASS") }
  },
  from: env.FROM_EMAIL || smtpUser,
  recipients,
  maxBytes: integer("MAX_EMAIL_TOTAL_BYTES", 24_000_000),
  maxAttachments: integer("MAX_ATTACHMENTS_PER_EMAIL", 20),
  width: integer("TARGET_WIDTH", 1280),
  height: integer("TARGET_HEIGHT", 800),
  quality: integer("JPEG_QUALITY", 85, 100),
  stripMetadata: env.STRIP_METADATA === "1"
};

// Never derive the browser response by omitting a few private keys from config.
export function deliverySettings() {
  const { album, schedule, timezone, dryRun, recipients, maxBytes, maxAttachments,
    width, height, quality, stripMetadata } = config;
  const url = new URL(env.IMMICH_WEB_URL || config.immichUrl);
  if (!["http:", "https:"].includes(url.protocol)) throw new Error("Invalid Immich web URL");
  const immich = url.origin + url.pathname.replace(/\/+$/, "").replace(/\/api$/, "");
  const sender = env.FROM_EMAIL || (/^[^\s@]+@[^\s@]+$/.test(smtpUser) ? smtpUser : null);
  return { album, immich, schedule, timezone, dryRun, sender, recipients, maxBytes,
    maxAttachments, width, height, quality, stripMetadata };
}
