import JSZip from "jszip";

const MAX_BYTES = 5 * 1024 * 1024;
const ACCEPTED = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/bmp",
  "image/webp",
]);
const QUALITY = 0.8;

type RowStatus = "pending" | "converting" | "done" | "error";

interface Row {
  id: string;
  file: File;
  status: RowStatus;
  message?: string;
  outputBlob?: Blob;
  outputName?: string;
  outputUrl?: string;
  originalSize: number;
  outputSize?: number;
  element: HTMLLIElement;
}

const rows: Row[] = [];

const dropzone = document.getElementById("dropzone") as HTMLDivElement | null;
const fileInput = document.getElementById("file-input") as HTMLInputElement | null;
const list = document.getElementById("file-list") as HTMLUListElement | null;
const actions = document.getElementById("bulk-actions") as HTMLDivElement | null;
const zipBtn = document.getElementById("download-zip") as HTMLButtonElement | null;
const clearBtn = document.getElementById("clear-list") as HTMLButtonElement | null;

if (!dropzone || !fileInput || !list || !actions || !zipBtn || !clearBtn) {
  throw new Error("Converter: required DOM nodes missing");
}

fileInput.addEventListener("change", () => {
  if (fileInput.files) handleFiles(fileInput.files);
  fileInput.value = "";
});

["dragenter", "dragover"].forEach((ev) =>
  dropzone.addEventListener(ev, (e) => {
    e.preventDefault();
    dropzone.classList.add("border-accent", "bg-card/70");
  }),
);
["dragleave", "drop"].forEach((ev) =>
  dropzone.addEventListener(ev, (e) => {
    e.preventDefault();
    dropzone.classList.remove("border-accent", "bg-card/70");
  }),
);
dropzone.addEventListener("drop", (e) => {
  const dt = (e as DragEvent).dataTransfer;
  if (dt?.files) handleFiles(dt.files);
});

zipBtn.addEventListener("click", downloadAllAsZip);
clearBtn.addEventListener("click", clearAll);

window.addEventListener("beforeunload", () => {
  rows.forEach((r) => {
    if (r.outputUrl) URL.revokeObjectURL(r.outputUrl);
  });
});

function handleFiles(files: FileList) {
  const fresh: Row[] = [];
  for (const file of Array.from(files)) {
    const row = createRow(file);
    rows.push(row);
    fresh.push(row);
    list!.appendChild(row.element);
  }
  updateBulkActions();
  fresh.forEach(processRow);
}

function createRow(file: File): Row {
  const id = crypto.randomUUID();
  const el = document.createElement("li");
  el.dataset.id = id;
  el.className =
    "flex flex-wrap items-center gap-3 rounded-md border border-border bg-card/30 px-4 py-3 text-sm";
  el.innerHTML = `
    <span class="flex-1 min-w-0 truncate font-medium" data-role="name"></span>
    <span class="tabular-nums opacity-70" data-role="size"></span>
    <span class="tabular-nums" data-role="savings"></span>
    <span class="text-right" data-role="action"></span>
  `;
  const row: Row = {
    id,
    file,
    status: "pending",
    originalSize: file.size,
    element: el,
  };
  setRowName(row, file.name);
  setRowSize(row, formatBytes(file.size));
  setRowAction(row, pendingBadge());
  return row;
}

async function processRow(row: Row) {
  if (!ACCEPTED.has(row.file.type)) {
    failRow(row, "Unsupported format");
    return;
  }
  if (row.file.size > MAX_BYTES) {
    failRow(
      row,
      `Too large (${formatBytes(row.file.size)} > 5 MB limit)`,
    );
    return;
  }

  row.status = "converting";
  setRowAction(row, spinnerBadge("Converting…"));

  try {
    const blob = await convertToWebP(row.file);
    if (!blob) throw new Error("Browser did not produce a WebP blob");

    row.outputBlob = blob;
    row.outputSize = blob.size;
    row.outputName = replaceExt(row.file.name, "webp");
    row.outputUrl = URL.createObjectURL(blob);
    row.status = "done";

    setRowSize(
      row,
      `${formatBytes(row.originalSize)} → ${formatBytes(blob.size)}`,
    );
    setRowSavings(row, savingPct(row.originalSize, blob.size));
    setRowAction(row, downloadLink(row));
    updateBulkActions();
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Conversion failed";
    failRow(row, msg);
  }
}

function convertToWebP(file: File): Promise<Blob | null> {
  return new Promise(async (resolve, reject) => {
    try {
      const bitmap = await createImageBitmap(file);
      const { width, height } = bitmap;

      if (typeof OffscreenCanvas !== "undefined") {
        const canvas = new OffscreenCanvas(width, height);
        const ctx = canvas.getContext("2d");
        if (!ctx) throw new Error("Could not get 2D context");
        ctx.drawImage(bitmap, 0, 0);
        bitmap.close?.();
        const blob = await canvas.convertToBlob({
          type: "image/webp",
          quality: QUALITY,
        });
        resolve(blob);
        return;
      }

      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("Could not get 2D context");
      ctx.drawImage(bitmap, 0, 0);
      bitmap.close?.();
      canvas.toBlob(
        (b) => resolve(b),
        "image/webp",
        QUALITY,
      );
    } catch (err) {
      reject(err);
    }
  });
}

function failRow(row: Row, message: string) {
  row.status = "error";
  row.message = message;
  row.element.classList.add("!border-red-500/60", "!bg-red-500/10");
  setRowSavings(row, "");
  setRowAction(row, errorBadge(message));
}

function setRowName(row: Row, name: string) {
  const el = row.element.querySelector('[data-role="name"]');
  if (el) el.textContent = name;
}
function setRowSize(row: Row, text: string) {
  const el = row.element.querySelector('[data-role="size"]');
  if (el) el.textContent = text;
}
function setRowSavings(row: Row, text: string) {
  const el = row.element.querySelector('[data-role="savings"]');
  if (el) {
    el.textContent = text;
    el.className = text.startsWith("−")
      ? 'tabular-nums text-green-600 dark:text-green-400'
      : 'tabular-nums';
  }
}
function setRowAction(row: Row, node: string | Node) {
  const el = row.element.querySelector('[data-role="action"]');
  if (!el) return;
  el.replaceChildren();
  if (typeof node === "string") el.innerHTML = node;
  else el.appendChild(node);
}

function pendingBadge() {
  return `<span class="opacity-60">Queued</span>`;
}
function spinnerBadge(label: string) {
  return `<span class="inline-flex items-center gap-2 opacity-80"><span class="inline-block h-3 w-3 animate-spin rounded-full border-2 border-accent border-t-transparent"></span>${label}</span>`;
}
function errorBadge(message: string) {
  const safe = message.replace(/</g, "&lt;");
  return `<span class="text-red-600 dark:text-red-400">${safe}</span>`;
}
function downloadLink(row: Row) {
  const a = document.createElement("a");
  a.href = row.outputUrl!;
  a.download = row.outputName!;
  a.className = "btn !py-1 !px-2 !text-xs";
  a.textContent = "Download";
  return a;
}

function savingPct(before: number, after: number) {
  if (before === 0) return "";
  const pct = Math.round((1 - after / before) * 100);
  if (pct > 0) return `−${pct}%`;
  return `+${Math.abs(pct)}%`;
}

function formatBytes(n: number) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

function replaceExt(name: string, newExt: string) {
  const dot = name.lastIndexOf(".");
  const stem = dot >= 0 ? name.slice(0, dot) : name;
  return `${stem}.${newExt}`;
}

function updateBulkActions() {
  const ready = rows.filter((r) => r.status === "done");
  if (rows.length === 0) {
    actions!.classList.add("hidden");
    return;
  }
  actions!.classList.remove("hidden");
  zipBtn!.disabled = ready.length < 2;
  zipBtn!.textContent =
    ready.length < 2
      ? "Download all (.zip)"
      : `Download all (.zip) · ${ready.length}`;
}

async function downloadAllAsZip() {
  const ready = rows.filter((r) => r.status === "done" && r.outputBlob);
  if (ready.length === 0) return;
  zipBtn!.disabled = true;
  const prevLabel = zipBtn!.textContent;
  zipBtn!.textContent = "Zipping…";
  try {
    const zip = new JSZip();
    ready.forEach((r) => zip.file(r.outputName!, r.outputBlob!));
    const out = await zip.generateAsync({ type: "blob" });
    const url = URL.createObjectURL(out);
    const a = document.createElement("a");
    a.href = url;
    a.download = "webp-converted.zip";
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } finally {
    zipBtn!.disabled = false;
    zipBtn!.textContent = prevLabel;
    updateBulkActions();
  }
}

function clearAll() {
  rows.forEach((r) => {
    if (r.outputUrl) URL.revokeObjectURL(r.outputUrl);
    r.element.remove();
  });
  rows.length = 0;
  updateBulkActions();
}
