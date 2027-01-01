const byId = id => document.getElementById(id);
const sync = byId("sync");
const runs = byId("runs");
const more = byId("more");
const labels = { startup: "Startup", scheduled: "Scheduled", manual: "Manual" };
const outcomes = {
  sent: "Sent", previous: "Previously sent", failed: "Failed", simulated: "Would send",
  sending: "Sending", pending: "Not attempted", unknown: "Outcome unknown"
};
let settings;
let recent = [];
let visible = 10;
let timer;
let request = 0;
let starting = false;

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

async function api(path, method = "GET") {
  const response = await fetch("/api/" + path, { method, signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw new Error("Request failed");
  return response.json();
}

function plural(n, noun) {
  return `${n} ${noun}${n === 1 ? "" : "s"}`;
}

function formatTime(value, options) {
  return new Date(value).toLocaleString("en-US", { timeZone: settings.timezone, ...options });
}

function dateTime(value) {
  const day = formatTime(value, { month: "short", day: "numeric", year: "numeric" });
  const time = formatTime(value, { hour: "numeric", minute: "2-digit" });
  return `${day} · ${time}`;
}

function scheduleText(expression) {
  if (!expression) return "No scheduled syncs";
  const simple = expression.match(/^(\d+) (\d+) \* \* ([0-7]|\*)$/);
  if (!simple) return expression;
  const [, minutes, hour, day] = simple;
  const days = ["Sundays", "Mondays", "Tuesdays", "Wednesdays", "Thursdays", "Fridays", "Saturdays"];
  const when = day === "*" ? "Daily" : days[day % 7];
  return `${when} at ${hour % 12 || 12}:${minutes.padStart(2, "0")} ${hour >= 12 ? "PM" : "AM"}`;
}

function showSettings(data) {
  byId("album").textContent = data.album;
  document.title = data.album + " · Skylight Mailer";
  const rows = [
    ["Schedule", scheduleText(data.schedule) + "\n" + data.timezone],
    ["From", data.sender || "SMTP account"],
    ["Frames", data.recipients.join("\n")],
    ["Image processing", `Fit within ${data.width} × ${data.height}\nJPEG quality ${data.quality}`],
    ["Strip metadata setting", data.stripMetadata ? "On" : "Off"],
    ["Email limits", `${plural(data.maxAttachments, "photo")} · ${data.maxBytes / 1e6} MB per email`],
    ["Dry run", data.dryRun ? "On · No emails will be sent" : "Off"]
  ];
  byId("settings").replaceChildren(...rows.map(([name, value]) => {
    const group = element("div");
    group.append(element("dt", name), element("dd", value));
    return group;
  }));
}

function resultLabel(run) {
  if (run.status === "success") return run.dryRun ? "Dry run" : plural(run.sent, "photo") + " sent";
  return { running: "Syncing…", empty: "No new photos", partial: "Partial",
    failed: "Failed", interrupted: "Interrupted" }[run.status];
}

function photoTile(run, photo) {
  const tile = element("div");
  const link = element("a", null, "photo");
  link.href = settings.immich + "/photos/" + encodeURIComponent(photo.id);
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  link.title = "Open in Immich";
  const thumb = element("span", null, "thumb");
  const image = element("img");
  image.alt = "";
  image.loading = "lazy";
  image.addEventListener("error", () => thumb.replaceChildren("Preview unavailable"));
  image.src = `/api/runs/${run.id}/photos/${encodeURIComponent(photo.id)}/thumbnail`;
  thumb.append(image);
  link.append(thumb, element("span", photo.filename, "filename"));
  tile.append(link);
  const deliveries = Object.entries(photo.deliveries);
  if (deliveries.every(([, value]) => value === "sent")) {
    const n = deliveries.length;
    tile.append(element("div", n === 2 ? "Sent to both frames" : "Sent to " + plural(n, "frame"), "result good"));
  } else {
    for (const [to, value] of deliveries) {
      tile.append(element("div", `${to} · ${outcomes[value]}`, value === "sent" ? "result good" : "result"));
    }
  }
  return tile;
}

async function expand(row, id) {
  const detail = row.querySelector(".detail");
  detail.textContent = "Loading details…";
  try {
    const run = await api("runs/" + id);
    if (!row.open || !row.isConnected) return;
    detail.replaceChildren();
    if (run.error) detail.append(element("p", run.error, "error"));
    if (run.status === "empty") detail.append(element("p", "All frames were up to date. No emails were sent."));
    if (run.status === "running") detail.append(element("p", "Checking the album and processing new photos…"));
    if (run.dryRun) detail.append(element("p", "Dry run · No emails were sent."));
    if (!run.photos.length || run.status === "running") return;
    const gallery = element("div", null, "gallery");
    const totals = new Map();
    for (const photo of run.photos) {
      gallery.append(photoTile(run, photo));
      for (const [to, status] of Object.entries(photo.deliveries)) {
        const included = status === (run.dryRun ? "simulated" : "sent");
        totals.set(to, (totals.get(to) || 0) + Number(included));
      }
    }
    const receipt = element("div", null, "receipt");
    if (!run.dryRun) receipt.append(element("div", plural(run.emails, "email") + " accepted by the mail server"));
    for (const [to, count] of totals) {
      receipt.append(element("div", `${to} · ${plural(count, "photo")} ${run.dryRun ? "simulated" : "sent"}`));
    }
    detail.append(gallery, receipt);
  } catch {
    detail.textContent = "Details unavailable. Reopen this run to try again.";
  }
}

function renderRuns() {
  const existing = new Map(Array.from(runs.children, row => [row.dataset.id, row]));
  const shown = recent.slice(0, visible);
  for (const [index, run] of shown.entries()) {
    let row = existing.get(run.id);
    if (!row) {
      row = byId("row").content.firstElementChild.cloneNode(true);
      row.dataset.id = run.id;
      row.addEventListener("toggle", () => {
        if (row.open) expand(row, run.id);
        else row.querySelector(".detail").replaceChildren();
      });
      runs.insertBefore(row, runs.children[index] || null);
    }
    existing.delete(run.id);
    if (row.dataset.result === run.status) continue;
    row.dataset.result = run.status;
    const seconds = (Date.parse(run.finished) - Date.parse(run.started)) / 1000;
    const duration = run.finished ? " · " + (seconds < 1 ? "<1s" : Math.round(seconds) + "s") : "";
    row.querySelector("strong").textContent = dateTime(run.started);
    row.querySelector(".stamp span").textContent = labels[run.trigger] + duration + (run.dryRun ? " · Dry run" : "");
    row.querySelector(".badge").textContent = resultLabel(run);
    if (row.open) expand(row, run.id);
  }
  for (const row of existing.values()) row.remove();
  byId("empty").hidden = !!recent.length;
  byId("empty").textContent = "No syncs recorded yet.";
  more.hidden = recent.length <= visible;
}

function notice(text) {
  byId("notice").hidden = !text;
  byId("notice").textContent = text || "";
}

function status(text, state) {
  byId("status").textContent = text;
  byId("status").dataset.state = state;
}

async function refresh() {
  if (starting) return;
  const current = ++request;
  clearTimeout(timer);
  let delay = 5000;
  try {
    const data = await api("status");
    if (current !== request) return;
    if (JSON.stringify(settings) !== JSON.stringify(data.settings)) {
      settings = data.settings;
      showSettings(settings);
    }
    const zone = new Intl.DateTimeFormat("en-US", {
      timeZone: settings.timezone, timeZoneName: "longGeneric"
    }).formatToParts().find(part => part.type === "timeZoneName");
    byId("zone").textContent = zone?.value || settings.timezone;
    byId("next").textContent = data.nextRun ? `Next sync · ${dateTime(data.nextRun)}` : "No scheduled syncs";
    const list = await api("runs");
    if (current !== request) return;
    recent = list;
    renderRuns();
    const busy = !!data.active || recent[0]?.status === "running";
    sync.disabled = busy;
    sync.querySelector("span").textContent = busy ? "Syncing…" : "Sync now";
    status(busy ? "Syncing" : settings.dryRun ? "Dry run" : "Ready", busy ? "busy" : "ready");
    notice(data.warning);
    delay = busy ? 2000 : 30000;
  } catch {
    if (current !== request) return;
    status("Offline", "error");
    sync.disabled = true;
    notice("The mailer is unavailable. Retrying in a few seconds.");
  } finally {
    if (current === request) timer = setTimeout(refresh, delay);
  }
}

sync.addEventListener("click", async () => {
  starting = true;
  clearTimeout(timer);
  request++;
  sync.disabled = true;
  sync.querySelector("span").textContent = "Syncing…";
  status("Syncing", "busy");
  try {
    await api("sync", "POST");
  } catch {
    notice("Could not confirm the request. Check sync history before trying again.");
    status("Checking", "busy");
    starting = false;
    timer = setTimeout(refresh, 5000);
    return;
  }
  starting = false;
  refresh();
});
more.addEventListener("click", () => {
  const firstNew = runs.children.length;
  visible += 10;
  renderRuns();
  runs.children[firstNew]?.querySelector("summary").focus();
});
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) refresh();
});
refresh();
