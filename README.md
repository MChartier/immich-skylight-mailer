# Immich Skylight Mailer

Automates pulling new photos from an Immich album and emailing them to a Skylight frame (or any email destination). Assets are fetched with the official `@immich/sdk`, converted to JPEG, batched under size limits, and sent via SMTP. A lightweight state file keeps track of which Immich assets have already been delivered.

## Highlights
- Uses Immich's TypeScript SDK for album lookup and asset downloads
- Converts images with `sharp` to frame-friendly JPEGs
- Sends emails through `nodemailer`, batching attachments under configurable caps
- Persists per-recipient delivery state in `state/sent.json` so new frames can opt-in without resending to others
- Supports one-shot runs or scheduled execution via cron expressions
- Offers an optional web dashboard for recent syncs, delivery settings, and **Sync now**

## Sync dashboard

Set `WEB_ORIGIN` to the exact address you use in your browser, including the scheme and any nonstandard port. For local development use `http://localhost:8080`. Leave it unset for headless operation.

**Use a private network.** The dashboard has no login. Anyone who can reach it can browse photo thumbnails, see frame addresses, and start a sync. Limit access to trusted clients at your firewall or reverse proxy. The server listens on all container interfaces when enabled.

[Desktop screenshot](docs/desktop.png) · [Mobile screenshot](docs/mobile.png) (sample data)

**Sync now** runs the usual check for photos each recipient still needs. It respects `DRY_RUN` and leaves the cron schedule alone. Startup, cron and manual checks share one active run. A second request while busy returns that run. Use a single process per state volume, including when running commands via Docker.

Expand a run to see each photo and the result for each frame. The mailer fetches visible thumbnails from Immich as needed. Select a photo to open it in Immich with your own account. Deleted or unavailable images keep their recorded details. A live thumbnail can reflect edits since delivery.

The dashboard keeps the last 50 finished runs in `runs.json` next to `sent.json` in `STATE_DIR` (default `/app/state`). History begins when the dashboard is enabled. It includes startup, scheduled, manual, empty, dry, failed and interrupted runs. Older delivery records still prevent repeats. Protect the state directory because it contains filenames and recipient addresses.

| Mode | With a schedule | Without a schedule |
| --- | --- | --- |
| Headless | Check on startup, then follow cron | Check once and exit |
| Dashboard | Check on startup, follow cron and accept manual syncs | Check on startup and stay available for manual syncs |

### Private Traefik example

Merge these settings into your existing Compose service. Replace the example host, private network ranges, entry point and Docker network with your own. Verify the source addresses Traefik sees from the LAN and VPN and confirm access is blocked from outside those networks. The proxy must preserve the Host header. No host port mapping is needed.

```yaml
services:
  skylight-mailer:
    environment:
      WEB_ORIGIN: https://skylight.example.com
    networks: [default, traefik]
    labels:
      - "traefik.enable=true"
      - "traefik.docker.network=traefik_network"
      - "traefik.http.routers.skylight.rule=Host(`skylight.example.com`)"
      - "traefik.http.routers.skylight.entrypoints=web-secure"
      - "traefik.http.routers.skylight.tls=true"
      - "traefik.http.routers.skylight.middlewares=skylight-private"
      - "traefik.http.middlewares.skylight-private.ipallowlist.sourcerange=192.168.1.0/24,10.8.0.0/24"
      - "traefik.http.services.skylight.loadbalancer.server.port=8080"
networks:
  traefik:
    external: true
    name: traefik_network
```

## Requirements
- Node.js 20+ (for local development) or Docker
- Access to an Immich instance and an API key with at least `album.read`, `albumAsset.read`, `asset.read`, and `asset.download` permissions
- SMTP credentials (Skylight frames accept email attachments)

## Configuration
Supply the following environment variables (via `.env`, Docker secrets, or your process manager):

- `IMMICH_BASE_URL`: Immich base URL (with or without trailing `/api`)
- `IMMICH_API_KEY`: Immich API key
- `IMMICH_ALBUM_NAME`: Album display name to monitor
- `SMTP_HOST`, `SMTP_PORT`: SMTP server host/port
- `SMTP_USER`, `SMTP_PASS`: SMTP credentials (Skylight requires an app password when using Gmail)
- `FROM_EMAIL`: Message sender
- `TO_EMAILS`: Comma-delimited list of recipients (Skylight addresses)
- `TARGET_WIDTH`, `TARGET_HEIGHT`, `JPEG_QUALITY`, `STRIP_METADATA`: Image conversion options consumed by `src/image.ts`. The dashboard reports the configured flag. In the existing converter, `STRIP_METADATA=1` calls Sharp's `withMetadata()`, which can retain EXIF data. Leave the flag unset for Sharp's default metadata removal.
- `MAX_EMAIL_TOTAL_BYTES`, `MAX_ATTACHMENTS_PER_EMAIL`: Batching thresholds
- `CRON_EXPRESSION`: Optional cron schedule (`node-cron` syntax)
- `TZ`: Timezone for cron-based runs (defaults to container/system timezone)
- `DRY_RUN`: Set to `1` to skip email delivery while testing
- `LOG_LEVEL`: `error`, `info`, or `debug`
- `WEB_ORIGIN`: Optional browser origin to enable the dashboard. Use an HTTP(S) origin without a path. Grant the Immich API key `asset.view` for previews.
- `WEB_PORT`: Internal dashboard port (default `8080`)
- `IMMICH_WEB_URL`: Optional browser address for photo links when `IMMICH_BASE_URL` uses an internal hostname. Defaults to the Immich base URL without the trailing `/api`.

State is stored under `state/sent.json`. Mount or back up this directory if you want continuity between runs.

## Local Development
```bash
npm install
npm run build
IMMICH_BASE_URL=https://immich.example.com \
IMMICH_API_KEY=your-key \
IMMICH_ALBUM_NAME="Skylight Outbox" \
SMTP_HOST=smtp.example.com \
SMTP_PORT=587 \
SMTP_USER=user@example.com \
SMTP_PASS=app-password \
FROM_EMAIL=user@example.com \
TO_EMAILS=frame@example.com \
node dist/index.js
```

For iterative work, run `npm run dev` (uses `ts-node` with `--watch`).

Run `npm run build` and then `npm test`. Tests use temporary state, a local Immich fixture and a local SMTP sink. No personal credentials or external deliveries are needed.

## Docker Compose Example
Place secrets in a `.env` file alongside the compose file:

```env
IMMICH_BASE_URL=https://immich.example.com
IMMICH_API_KEY=replace-me
IMMICH_ALBUM_NAME=Skylight Outbox
SMTP_HOST=smtp.gmail.com
SMTP_PORT=587
SMTP_USER=you@gmail.com
SMTP_PASS=app-password
FROM_EMAIL=you@gmail.com
TO_EMAILS=frame1@ourskylight.com,frame2@ourskylight.com
DRY_RUN=0
LOG_LEVEL=info
CRON_EXPRESSION=0 20 * * * # 8pm every day
TZ=America/Los_Angeles
TARGET_WIDTH=1280
TARGET_HEIGHT=800
JPEG_QUALITY=85
STRIP_METADATA=1
MAX_EMAIL_TOTAL_BYTES=24000000
MAX_ATTACHMENTS_PER_EMAIL=20
```

Then use the compose definition below (adjust volumes and restart policy as needed):

```yaml
services:
  skylight-mailer:
    build: .
    restart: unless-stopped
    env_file: .env
    environment:
      # Override or add inline values here if needed
      DRY_RUN: ${DRY_RUN:-0}
    volumes:
      - ./state:/app/state
      - /etc/localtime:/etc/localtime:ro
      - /etc/timezone:/etc/timezone:ro
```

Start the service with `docker compose up --build`. The first run executes immediately; subsequent runs follow the cron schedule. Logs include asset counts, batching summaries, and failures.

## Operational Notes
- Each accepted email batch is recorded in `sent.json` before sending the next one. A successful send means SMTP accepted the message. Display on a frame cannot be confirmed.
- If the process stops between SMTP acceptance and saving delivery records, the batch may be sent again. For an unknown outcome, check sent mail against the ledger before retrying. Keep the latest valid ledger when rolling back an image.
- If you rotate SMTP or Immich credentials, restart the service so it picks up the new environment values.
- A `DRY_RUN=1` launch will download and process assets without sending email—useful for validating your Immich API permissions.
- To resend a photo for a specific frame, remove that frame's email entry under the corresponding asset ID in `state/sent.json`.
