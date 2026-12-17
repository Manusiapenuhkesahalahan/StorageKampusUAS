// Inisialisasi Database IndexedDB agar file asli tersimpan permanen di browser
const DB_NAME = "CloudBucketStorageDB";
const DB_VERSION = 1;
const ALLOWED_EXT = ["pdf", "doc", "docx", "xls", "xlsx", "jpg", "jpeg", "png"];

let db = null;

// Cache ringan (tanpa dataBlob agar pindah bucket & pencarian cepat)
let bucketsCache = [];
let itemsCache = [];

// State aplikasi
let activeBucket = null;
let currentPath = ""; // "" = root bucket, "Data_Mahasiswa" = dalam folder
let searchQuery = "";
let currentPreviewUrl = null;
let renameTarget = null;
let searchTimer = null;

// Lazy-loader script eksternal (Excel & Word hanya dimuat saat dibutuhkan)
const loadedScripts = {};
function loadExternalScript(src) {
  if (loadedScripts[src]) return loadedScripts[src];
  loadedScripts[src] = new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = src;
    s.async = true;
    s.onload = resolve;
    s.onerror = () => {
      delete loadedScripts[src];
      reject(new Error(`Gagal memuat ${src}`));
    };
    document.head.appendChild(s);
  });
  return loadedScripts[src];
}

// Ikon SVG inline (tetap tampil offline)
const BUCKET_ICON_SVG = `
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <ellipse cx="12" cy="5" rx="8" ry="3"></ellipse>
    <path d="M4 5v14c0 1.66 3.58 3 8 3s8-1.34 8-3V5"></path>
  </svg>
`;

const CHEVRON_ICON_SVG = `
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
    <polyline points="9 18 15 12 9 6"></polyline>
  </svg>
`;

const FOLDER_UPLOAD_ICON_SVG = `
  <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
    <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z"></path>
    <path d="M12 11v6"></path>
    <path d="m9.5 13.5 2.5-2.5 2.5 2.5"></path>
  </svg>
`;

const SEARCH_ICON_SVG = `
  <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
    <circle cx="11" cy="11" r="7"></circle>
    <line x1="20" y1="20" x2="16.2" y2="16.2"></line>
  </svg>
`;

// Notifikasi toast non-blocking
function showToast(message, variant = "success", duration = 3800) {
  const container = document.getElementById("toast-container");
  if (!container) return;

  const toast = document.createElement("div");
  toast.className = `toast ${variant === "warn" ? "toast-warn" : variant === "error" ? "toast-error" : ""}`;
  toast.textContent = message;
  container.appendChild(toast);

  setTimeout(() => {
    toast.classList.add("hide");
    setTimeout(() => toast.remove(), 260);
  }, duration);
}

// Buka koneksi IndexedDB
function initDB() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = (e) => {
      const database = e.target.result;
      if (!database.objectStoreNames.contains("buckets")) {
        database.createObjectStore("buckets", { keyPath: "name" });
      }
      if (!database.objectStoreNames.contains("items")) {
        const itemStore = database.createObjectStore("items", {
          keyPath: "id",
          autoIncrement: true,
        });
        itemStore.createIndex("bucketName", "bucketName", { unique: false });
      }
    };

    request.onsuccess = (e) => {
      db = e.target.result;
      resolve(db);
    };

    request.onerror = (e) => reject(e.target.error);
  });
}

// Muat ulang cache metadata (tanpa menyimpan dataBlob di RAM)
function refreshCache() {
  return new Promise((resolve) => {
    const tx = db.transaction(["buckets", "items"], "readonly");
    const bReq = tx.objectStore("buckets").getAll();
    const iReq = tx.objectStore("items").getAll();

    let buckets = [];
    let items = [];

    bReq.onsuccess = () => {
      buckets = bReq.result || [];
    };

    iReq.onsuccess = () => {
      items = (iReq.result || []).map(({ dataBlob, ...meta }) => meta);
    };

    tx.oncomplete = () => {
      bucketsCache = buckets;
      itemsCache = items;
      resolve();
    };
  });
}

function getItemById(id) {
  return new Promise((resolve) => {
    const tx = db.transaction("items", "readonly");
    const req = tx.objectStore("items").get(id);
    req.onsuccess = () => resolve(req.result || null);
  });
}

function formatBytes(bytes) {
  if (!bytes || bytes === 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  const i = Math.floor(Math.log(bytes) / Math.log(1024));
  return (bytes / Math.pow(1024, i)).toFixed(i === 0 ? 0 : 1) + " " + units[i];
}

function formatDate(isoString) {
  if (!isoString) return "";
  const d = new Date(isoString);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleDateString("id-ID", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
}

function getFileExtension(name) {
  const idx = name.lastIndexOf(".");
  if (idx <= 0 || idx === name.length - 1) return "";
  return name.slice(idx + 1).toLowerCase();
}

function sanitizeBucketName(raw) {
  return (
    raw
      .trim()
      .toLowerCase()
      .replace(/\s+/g, "-")
      .replace(/[^a-z0-9._-]/g, "") || "bucket-baru"
  );
}

function isIgnoredSystemFile(name) {
  const lower = name.toLowerCase();
  return (
    lower === ".ds_store" ||
    lower === "thumbs.db" ||
    lower === "desktop.ini" ||
    name.startsWith("~$")
  );
}

// Render cepat dari cache metadata
function renderFromCache() {
  const buckets = bucketsCache;
  const allItems = itemsCache;

  const totalBytes = allItems.reduce((sum, item) => sum + (item.size || 0), 0);
  document.getElementById("storage-summary").textContent =
    `Total terpakai: ${formatBytes(totalBytes)} di ${buckets.length} bucket`;

  const bucketListEl = document.getElementById("bucket-list");
  bucketListEl.innerHTML = "";

  if (buckets.length === 0) {
    activeBucket = null;
    document.getElementById("workspace").classList.add("hidden");
    document.getElementById("no-bucket-state").classList.remove("hidden");
    return;
  }

  document.getElementById("workspace").classList.remove("hidden");
  document.getElementById("no-bucket-state").classList.add("hidden");

  if (!activeBucket || !buckets.some((b) => b.name === activeBucket)) {
    activeBucket = buckets[0].name;
    currentPath = "";
  }

  buckets.forEach((b) => {
    const itemCount = allItems.filter((i) => i.bucketName === b.name).length;
    const div = document.createElement("div");
    div.className = `bucket-item ${b.name === activeBucket ? "active" : ""}`;

    const left = document.createElement("div");
    left.className = "bucket-item-left";

    const icon = document.createElement("span");
    icon.className = "bucket-item-icon";
    icon.innerHTML = BUCKET_ICON_SVG;

    const nameSpan = document.createElement("span");
    nameSpan.className = "bucket-name-text";
    nameSpan.title = b.name;
    nameSpan.textContent = b.name;

    left.appendChild(icon);
    left.appendChild(nameSpan);

    const countSpan = document.createElement("span");
    countSpan.className = "bucket-count";
    countSpan.textContent = itemCount;

    div.appendChild(left);
    div.appendChild(countSpan);

    div.onclick = () => {
      activeBucket = b.name;
      currentPath = "";
      searchQuery = "";
      document.getElementById("search-input").value = "";
      renderFromCache();
    };
    bucketListEl.appendChild(div);
  });

  renderBreadcrumb(allItems);
  renderContent(allItems);
}

async function renderApp() {
  await refreshCache();
  renderFromCache();
}

// Render navigasi breadcrumb kapsul
function renderBreadcrumb(allItems = []) {
  const bcEl = document.getElementById("breadcrumb");
  bcEl.innerHTML = "";

  const iconWrap = document.createElement("span");
  iconWrap.className = "breadcrumb-icon";
  iconWrap.innerHTML = BUCKET_ICON_SVG;
  bcEl.appendChild(iconWrap);

  const rootSpan = document.createElement("span");
  rootSpan.className = currentPath ? "crumb-link crumb-parent" : "crumb-link";
  rootSpan.textContent = activeBucket;
  rootSpan.onclick = () => {
    currentPath = "";
    renderFromCache();
  };
  bcEl.appendChild(rootSpan);

  if (currentPath) {
    const parts = currentPath.split("/");
    let accumulated = "";
    parts.forEach((part, index) => {
      accumulated = accumulated ? `${accumulated}/${part}` : part;
      const targetPath = accumulated;
      const isLast = index === parts.length - 1;

      const sep = document.createElement("span");
      sep.className = "crumb-sep";
      sep.innerHTML = CHEVRON_ICON_SVG;
      bcEl.appendChild(sep);

      const folderSpan = document.createElement("span");
      folderSpan.className = isLast
        ? "crumb-link crumb-current-folder"
        : "crumb-link crumb-parent";
      folderSpan.textContent = part;
      folderSpan.onclick = () => {
        currentPath = targetPath;
        renderFromCache();
      };
      bcEl.appendChild(folderSpan);
    });
  }

  const badgeCount = currentPath
    ? allItems.filter((i) => i.bucketName === activeBucket && i.parentPath === currentPath).length
    : allItems.filter((i) => i.bucketName === activeBucket).length;

  const countPill = document.createElement("span");
  countPill.className = "breadcrumb-count";
  countPill.textContent = `${badgeCount} item`;
  bcEl.appendChild(countPill);

  const displayTarget = currentPath ? `${activeBucket}/${currentPath}/` : `${activeBucket}/`;
  document.getElementById("dropzone-target").textContent = displayTarget;
}

// Render kotak kosong penuh (folder kosong / hasil pencarian kosong)
function renderEmptyFolderBox(emptyBox) {
  emptyBox.innerHTML = "";
  const isSearching = searchQuery.trim() !== "";
  emptyBox.classList.toggle("is-search-empty", isSearching);
  if (isSearching) emptyBox.classList.remove("dragover");

  const iconWrap = document.createElement("div");
  iconWrap.className = "empty-dropzone-icon";
  iconWrap.innerHTML = isSearching ? SEARCH_ICON_SVG : FOLDER_UPLOAD_ICON_SVG;
  emptyBox.appendChild(iconWrap);

  const title = document.createElement("p");
  title.className = "empty-folder-title";
  title.textContent = isSearching
    ? `Tidak ditemukan "${searchQuery}"`
    : "Folder ini kosong";
  emptyBox.appendChild(title);

  const desc = document.createElement("p");
  desc.className = "empty-folder-desc";

  if (isSearching) {
    desc.textContent = "Coba kata kunci lain atau hapus teks di kolom pencarian.";
    emptyBox.appendChild(desc);
    return;
  }

  const displayTarget = currentPath ? `${activeBucket}/${currentPath}/` : `${activeBucket}/`;
  desc.append("Seret file atau folder ke sini untuk mengunggah ke ");
  const strong = document.createElement("strong");
  strong.textContent = displayTarget;
  desc.appendChild(strong);

  const sep = document.createElement("span");
  sep.className = "dropzone-sep";
  sep.textContent = "·";
  desc.appendChild(sep);

  const pickBtn = document.createElement("button");
  pickBtn.type = "button";
  pickBtn.className = "dropzone-link";
  pickBtn.textContent = "Pilih folder";
  pickBtn.onclick = (e) => {
    e.stopPropagation();
    document.getElementById("folder-input-workspace").click();
  };
  desc.appendChild(pickBtn);

  emptyBox.appendChild(desc);
}

// Render daftar folder dan file
function renderContent(allItems) {
  const emptyBox = document.getElementById("empty-folder-box");
  const dropzoneEl = document.getElementById("dropzone");
  const listEl = document.getElementById("item-list");
  listEl.innerHTML = "";

  let filtered = allItems.filter((item) => item.bucketName === activeBucket);

  if (searchQuery.trim() !== "") {
    const q = searchQuery.toLowerCase();
    filtered = filtered.filter((item) => item.name.toLowerCase().includes(q));
  } else {
    filtered = filtered.filter((item) => item.parentPath === currentPath);
  }

  filtered.sort((a, b) => {
    if (a.type === b.type) return a.name.localeCompare(b.name);
    return a.type === "folder" ? -1 : 1;
  });

  if (filtered.length === 0) {
    emptyBox.classList.remove("hidden");
    dropzoneEl.classList.add("hidden");
    listEl.classList.add("hidden");
    renderEmptyFolderBox(emptyBox);
    return;
  }

  emptyBox.classList.add("hidden");
  dropzoneEl.classList.remove("hidden");
  listEl.classList.remove("hidden");

  filtered.forEach((item) => {
    const row = document.createElement("div");
    row.className = "item-row";

    const isFolder = item.type === "folder";
    const extLabel = isFolder ? "FOLDER" : (getFileExtension(item.name).toUpperCase() || "FILE");

    const info = document.createElement("div");
    info.className = "item-info";
    info.title = isFolder ? `Buka folder ${item.name}` : `Klik untuk membuka ${item.name}`;

    const badge = document.createElement("span");
    badge.className = `item-badge ${isFolder ? "badge-folder" : "badge-file"}`;
    badge.textContent = extLabel;

    const nameText = document.createElement("span");
    nameText.className = "item-name-text";
    nameText.textContent = item.name;

    info.appendChild(badge);
    info.appendChild(nameText);

    if (searchQuery && item.parentPath) {
      const pathTag = document.createElement("span");
      pathTag.className = "item-path-tag";
      pathTag.textContent = `/${item.parentPath}`;
      info.appendChild(pathTag);
    }

    info.onclick = () => {
      if (isFolder) {
        currentPath = item.parentPath ? `${item.parentPath}/${item.name}` : item.name;
        searchQuery = "";
        document.getElementById("search-input").value = "";
        renderFromCache();
      } else {
        previewFile(item.id);
      }
    };

    const meta = document.createElement("div");
    meta.className = "item-meta";

    const subinfo = document.createElement("span");
    subinfo.className = "item-subinfo";
    const dateText = formatDate(item.createdAt);
    subinfo.textContent = isFolder
      ? (dateText || "-")
      : dateText
        ? `${formatBytes(item.size)} · ${dateText}`
        : formatBytes(item.size);
    meta.appendChild(subinfo);

    if (!isFolder) {
      const btnOpen = document.createElement("button");
      btnOpen.className = "btn btn-soft btn-small";
      btnOpen.textContent = "Buka";
      btnOpen.onclick = (e) => {
        e.stopPropagation();
        previewFile(item.id);
      };
      meta.appendChild(btnOpen);
    }

    const btnRename = document.createElement("button");
    btnRename.className = "btn btn-outline btn-small";
    btnRename.textContent = "Ubah";
    btnRename.title = "Ganti nama";
    btnRename.onclick = (e) => {
      e.stopPropagation();
      openRenameModal(item);
    };
    meta.appendChild(btnRename);

    if (!isFolder) {
      const btnDownload = document.createElement("button");
      btnDownload.className = "btn btn-outline btn-small";
      btnDownload.textContent = "Unduh";
      btnDownload.onclick = (e) => {
        e.stopPropagation();
        downloadFile(item.id);
      };
      meta.appendChild(btnDownload);
    }

    const btnDelete = document.createElement("button");
    btnDelete.className = "btn btn-danger-outline btn-small";
    btnDelete.textContent = "Hapus";
    btnDelete.onclick = (e) => {
      e.stopPropagation();
      deleteItem(item.id, item.type, item.name, item.parentPath);
    };
    meta.appendChild(btnDelete);

    row.appendChild(info);
    row.appendChild(meta);
    listEl.appendChild(row);
  });
}

// ======================================================
// IMPOR REKURSIF FOLDER & FILE (Drag & Drop / Pilih Folder)
// ======================================================

function readAllDirectoryEntries(dirReader) {
  return new Promise((resolve, reject) => {
    const collected = [];
    function readNext() {
      dirReader.readEntries(
        (batch) => {
          if (!batch || batch.length === 0) {
            resolve(collected);
          } else {
            collected.push(...batch);
            readNext();
          }
        },
        (err) => reject(err)
      );
    }
    readNext();
  });
}

function getFileFromEntry(fileEntry) {
  return new Promise((resolve, reject) => {
    fileEntry.file(resolve, reject);
  });
}

async function importFromEntriesAndFiles(entries, fallbackFiles, mode) {
  // mode: "empty" (folder teratas jadi bucket) | "workspace" (masuk ke activeBucket/currentPath)
  if ((!entries || entries.length === 0) && (!fallbackFiles || fallbackFiles.length === 0)) {
    return;
  }

  const bucketsToCreate = new Set();
  const foldersToCreate = []; // { bucketName, parentPath, name }
  const filesToImport = [];   // { bucketName, parentPath, file }
  const skipped = { unsupported: 0, zip: 0 };

  function registerFile(file, targetBucket, parentPath) {
    if (isIgnoredSystemFile(file.name)) return;
    const ext = getFileExtension(file.name);
    if (ext === "zip") {
      skipped.zip++;
      return;
    }
    if (!ALLOWED_EXT.includes(ext)) {
      skipped.unsupported++;
      return;
    }
    filesToImport.push({ bucketName: targetBucket, parentPath, file });
  }

  async function walkEntry(entry, bucketName, parentPath) {
    if (entry.isDirectory) {
      const folderName = entry.name.trim();
      if (!bucketName) {
        // Folder teratas pada tampilan awal otomatis jadi bucket
        const bName = sanitizeBucketName(folderName);
        bucketsToCreate.add(bName);
        const children = await readAllDirectoryEntries(entry.createReader());
        for (const child of children) {
          await walkEntry(child, bName, "");
        }
        return;
      }

      foldersToCreate.push({ bucketName, parentPath, name: folderName });
      const nextPath = parentPath ? `${parentPath}/${folderName}` : folderName;
      const children = await readAllDirectoryEntries(entry.createReader());
      for (const child of children) {
        await walkEntry(child, bucketName, nextPath);
      }
      return;
    }

    if (entry.isFile) {
      if (isIgnoredSystemFile(entry.name)) return;
      const ext = getFileExtension(entry.name);
      if (ext === "zip") {
        skipped.zip++;
        return;
      }
      if (!ALLOWED_EXT.includes(ext)) {
        skipped.unsupported++;
        return;
      }
      const file = await getFileFromEntry(entry);
      let targetBucket = bucketName;
      if (!targetBucket) {
        targetBucket = "bucket-utama";
        bucketsToCreate.add(targetBucket);
      }
      filesToImport.push({ bucketName: targetBucket, parentPath, file });
    }
  }

  if (entries && entries.length > 0) {
    for (const entry of entries) {
      if (mode === "empty") {
        await walkEntry(entry, null, "");
      } else {
        await walkEntry(entry, activeBucket, currentPath);
      }
    }
  } else {
    // Fallback untuk input webkitdirectory atau browser tanpa webkitGetAsEntry
    for (const file of fallbackFiles) {
      const rel = file.webkitRelativePath || "";
      const parts = rel ? rel.split("/").filter(Boolean) : [];

      if (parts.length > 1) {
        if (mode === "empty") {
          const bName = sanitizeBucketName(parts[0]);
          bucketsToCreate.add(bName);
          let acc = "";
          for (let i = 1; i < parts.length - 1; i++) {
            const seg = parts[i].trim();
            foldersToCreate.push({ bucketName: bName, parentPath: acc, name: seg });
            acc = acc ? `${acc}/${seg}` : seg;
          }
          registerFile(file, bName, acc);
        } else {
          let acc = currentPath;
          for (let i = 0; i < parts.length - 1; i++) {
            const seg = parts[i].trim();
            foldersToCreate.push({ bucketName: activeBucket, parentPath: acc, name: seg });
            acc = acc ? `${acc}/${seg}` : seg;
          }
          registerFile(file, activeBucket, acc);
        }
      } else if (mode === "empty") {
        if (isIgnoredSystemFile(file.name)) continue;
        const ext = getFileExtension(file.name);
        if (ext === "zip") {
          skipped.zip++;
          continue;
        }
        if (!ALLOWED_EXT.includes(ext)) {
          skipped.unsupported++;
          continue;
        }
        const defaultBucket = "bucket-utama";
        bucketsToCreate.add(defaultBucket);
        filesToImport.push({ bucketName: defaultBucket, parentPath: "", file });
      } else {
        registerFile(file, activeBucket, currentPath);
      }
    }
  }

  // Simpan seluruh hasil ke IndexedDB dalam satu transaksi
  if (bucketsToCreate.size === 0 && foldersToCreate.length === 0 && filesToImport.length === 0) {
    if (skipped.zip > 0) {
      showToast(
        "File .zip belum bisa diimpor langsung. Ekstrak dulu lalu seret foldernya ke sini.",
        "warn",
        5000
      );
    } else if (skipped.unsupported > 0) {
      showToast(
        `Tidak ada file didukung yang diimpor (${skipped.unsupported} dilewati). Gunakan PDF, DOCX, XLSX, atau JPG.`,
        "warn",
        4500
      );
    }
    return;
  }

  const existingBuckets = new Set(bucketsCache.map((b) => b.name));
  const existingFolderKeys = new Set(
    itemsCache
      .filter((i) => i.type === "folder")
      .map((i) => `${i.bucketName}||${i.parentPath}||${i.name.toLowerCase()}`)
  );
  const existingFileMap = new Map(
    itemsCache
      .filter((i) => i.type === "file")
      .map((i) => [`${i.bucketName}||${i.parentPath}||${i.name.toLowerCase()}`, i.id])
  );

  let createdBuckets = 0;
  let createdFolders = 0;
  let savedFiles = 0;
  let firstNewBucket = null;

  await new Promise((resolve, reject) => {
    const tx = db.transaction(["buckets", "items"], "readwrite");
    const bucketStore = tx.objectStore("buckets");
    const itemStore = tx.objectStore("items");
    const nowIso = new Date().toISOString();

    bucketsToCreate.forEach((bName) => {
      if (!firstNewBucket) firstNewBucket = bName;
      if (!existingBuckets.has(bName)) {
        bucketStore.add({ name: bName, createdAt: nowIso });
        existingBuckets.add(bName);
        createdBuckets++;
      }
    });

    foldersToCreate.forEach((f) => {
      const key = `${f.bucketName}||${f.parentPath}||${f.name.toLowerCase()}`;
      if (!existingFolderKeys.has(key)) {
        itemStore.add({
          bucketName: f.bucketName,
          parentPath: f.parentPath,
          name: f.name,
          type: "folder",
          size: 0,
          createdAt: nowIso,
        });
        existingFolderKeys.add(key);
        createdFolders++;
      }
    });

    filesToImport.forEach(({ bucketName, parentPath, file }) => {
      const key = `${bucketName}||${parentPath}||${file.name.toLowerCase()}`;
      const record = {
        bucketName,
        parentPath,
        name: file.name,
        type: "file",
        size: file.size,
        mimeType: file.type,
        dataBlob: file,
        createdAt: nowIso,
      };
      if (existingFileMap.has(key)) {
        record.id = existingFileMap.get(key);
        itemStore.put(record);
      } else {
        itemStore.add(record);
      }
      savedFiles++;
    });

    tx.oncomplete = resolve;
    tx.onerror = (e) => reject(e.target.error);
  });

  if (mode === "empty" && firstNewBucket) {
    activeBucket = firstNewBucket;
    currentPath = "";
  }

  await renderApp();

  const summary = [];
  if (createdBuckets > 0) summary.push(`${createdBuckets} bucket`);
  if (createdFolders > 0) summary.push(`${createdFolders} folder`);
  if (savedFiles > 0) summary.push(`${savedFiles} file`);

  let msg = summary.length > 0
    ? `Berhasil mengimpor ${summary.join(", ")}.`
    : "Struktur sudah tersedia di penyimpanan.";

  if (skipped.zip > 0) msg += ` (${skipped.zip} file .zip dilewati — ekstrak dulu)`;
  else if (skipped.unsupported > 0) msg += ` (${skipped.unsupported} format lain dilewati)`;

  showToast(msg, skipped.zip > 0 || skipped.unsupported > 0 ? "warn" : "success", 4500);
}

// ======================================================
// PRATINJAU FILE (Gambar, PDF, XLSX/XLS, DOCX)
// ======================================================

async function previewFile(id) {
  const item = await getItemById(id);
  if (!item || !item.dataBlob) return;

  closePreviewModal();

  const ext = getFileExtension(item.name);
  const fullPath = item.parentPath
    ? `${item.bucketName}/${item.parentPath}`
    : item.bucketName;
  const dateText = formatDate(item.createdAt);

  document.getElementById("preview-badge").textContent = ext.toUpperCase() || "FILE";
  document.getElementById("preview-filename").textContent = item.name;
  document.getElementById("preview-meta").textContent = dateText
    ? `${fullPath} · ${formatBytes(item.size)} · Diunggah ${dateText}`
    : `${fullPath} · ${formatBytes(item.size)}`;

  const btnDownload = document.getElementById("btn-preview-download");
  btnDownload.onclick = () => downloadFile(item.id);

  const btnNewTab = document.getElementById("btn-preview-newtab");
  const body = document.getElementById("preview-body");
  body.innerHTML = "";

  document.getElementById("modal-preview").classList.remove("hidden");

  const mimeMap = {
    pdf: "application/pdf",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    png: "image/png",
  };

  if (["jpg", "jpeg", "png"].includes(ext)) {
    const blobForPreview =
      item.dataBlob.type === mimeMap[ext]
        ? item.dataBlob
        : new Blob([item.dataBlob], { type: mimeMap[ext] });
    currentPreviewUrl = URL.createObjectURL(blobForPreview);

    btnNewTab.classList.remove("hidden");
    btnNewTab.onclick = () => window.open(currentPreviewUrl, "_blank", "noopener");

    const wrap = document.createElement("div");
    wrap.className = "preview-image-wrap";
    const img = document.createElement("img");
    img.src = currentPreviewUrl;
    img.alt = item.name;
    img.className = "preview-image";
    wrap.appendChild(img);
    body.appendChild(wrap);
    return;
  }

  if (ext === "pdf") {
    const blobForPreview =
      item.dataBlob.type === mimeMap.pdf
        ? item.dataBlob
        : new Blob([item.dataBlob], { type: mimeMap.pdf });
    currentPreviewUrl = URL.createObjectURL(blobForPreview);

    btnNewTab.classList.remove("hidden");
    btnNewTab.onclick = () => window.open(currentPreviewUrl, "_blank", "noopener");

    const iframe = document.createElement("iframe");
    iframe.src = currentPreviewUrl;
    iframe.className = "preview-pdf";
    iframe.title = item.name;
    body.appendChild(iframe);
    return;
  }

  btnNewTab.classList.add("hidden");

  if (["xlsx", "xls"].includes(ext)) {
    await renderExcelPreview(item.dataBlob, body);
    return;
  }

  if (ext === "docx") {
    await renderDocxPreview(item.dataBlob, body);
    return;
  }

  renderPreviewFallback(
    body,
    `Pratinjau langsung belum tersedia untuk format .${ext.toUpperCase() || "FILE"}.`,
    "Silakan klik tombol Unduh di pojok kanan atas untuk membukanya dengan aplikasi di perangkat Anda."
  );
}

async function renderExcelPreview(blob, container) {
  if (typeof XLSX === "undefined") {
    renderPreviewFallback(container, "Memuat pembaca Excel...", "");
    try {
      await loadExternalScript("https://cdn.jsdelivr.net/npm/xlsx/dist/xlsx.full.min.js");
      container.innerHTML = "";
    } catch {
      container.innerHTML = "";
      renderPreviewFallback(
        container,
        "Pembaca pratinjau Excel (SheetJS) gagal dimuat.",
        "Periksa koneksi internet atau klik tombol Unduh untuk membukanya di Microsoft Excel."
      );
      return;
    }
  }

  try {
    const buffer = await blob.arrayBuffer();
    const workbook = XLSX.read(buffer, { type: "array" });

    if (!workbook.SheetNames || workbook.SheetNames.length === 0) {
      renderPreviewFallback(container, "File Excel tidak memiliki lembar kerja (sheet).", "");
      return;
    }

    const note = document.createElement("div");
    note.className = "preview-note";
    note.textContent =
      "Pratinjau cepat tabel Excel. Sel rumus yang belum pernah disimpan ulang di Microsoft Excel mungkin tampil kosong — klik Unduh untuk melihat hasil penuh.";
    container.appendChild(note);

    const tabsWrap = document.createElement("div");
    tabsWrap.className = "sheet-tabs";
    if (workbook.SheetNames.length > 1) {
      container.appendChild(tabsWrap);
    }

    const tableWrap = document.createElement("div");
    tableWrap.className = "preview-table-wrap";
    container.appendChild(tableWrap);

    const truncInfo = document.createElement("p");
    truncInfo.className = "preview-meta";
    truncInfo.style.marginTop = "8px";
    container.appendChild(truncInfo);

    const MAX_ROWS = 250;
    const MAX_COLS = 30;

    function drawSheet(sheetName) {
      tableWrap.innerHTML = "";
      truncInfo.textContent = "";

      const sheet = workbook.Sheets[sheetName];
      const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, raw: false, defval: "" });

      if (!rows.length) {
        renderPreviewFallback(tableWrap, `Sheet "${sheetName}" kosong.`, "");
        return;
      }

      const shownRows = rows.slice(0, MAX_ROWS);
      const colCount = Math.min(
        MAX_COLS,
        Math.max(...shownRows.map((r) => r.length), 1)
      );

      const table = document.createElement("table");
      table.className = "preview-table";

      const thead = document.createElement("thead");
      const headerTr = document.createElement("tr");
      for (let c = 0; c < colCount; c++) {
        const th = document.createElement("th");
        th.textContent = shownRows[0][c] ?? "";
        headerTr.appendChild(th);
      }
      thead.appendChild(headerTr);
      table.appendChild(thead);

      const tbody = document.createElement("tbody");
      for (let r = 1; r < shownRows.length; r++) {
        const tr = document.createElement("tr");
        for (let c = 0; c < colCount; c++) {
          const td = document.createElement("td");
          td.textContent = shownRows[r][c] ?? "";
          tr.appendChild(td);
        }
        tbody.appendChild(tr);
      }
      table.appendChild(tbody);
      tableWrap.appendChild(table);

      if (rows.length > MAX_ROWS) {
        truncInfo.textContent = `Menampilkan ${MAX_ROWS} dari ${rows.length} baris. Klik Unduh untuk melihat seluruh data.`;
      }
    }

    workbook.SheetNames.forEach((name, idx) => {
      const btn = document.createElement("button");
      btn.className = `sheet-tab ${idx === 0 ? "active" : ""}`;
      btn.textContent = name;
      btn.onclick = () => {
        tabsWrap.querySelectorAll(".sheet-tab").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        drawSheet(name);
      };
      tabsWrap.appendChild(btn);
    });

    drawSheet(workbook.SheetNames[0]);
  } catch {
    renderPreviewFallback(
      container,
      "Gagal membaca isi file Excel.",
      "Silakan klik tombol Unduh untuk membukanya langsung di Microsoft Excel."
    );
  }
}

async function renderDocxPreview(blob, container) {
  if (typeof mammoth === "undefined") {
    renderPreviewFallback(container, "Memuat pembaca dokumen Word...", "");
    try {
      await loadExternalScript("https://cdn.jsdelivr.net/npm/mammoth/mammoth.browser.min.js");
      container.innerHTML = "";
    } catch {
      container.innerHTML = "";
      renderPreviewFallback(
        container,
        "Pembaca pratinjau Word (Mammoth.js) gagal dimuat.",
        "Periksa koneksi internet atau klik tombol Unduh untuk membukanya di Microsoft Word."
      );
      return;
    }
  }

  try {
    const buffer = await blob.arrayBuffer();
    const result = await mammoth.convertToHtml({ arrayBuffer: buffer });

    const docWrap = document.createElement("div");
    docWrap.className = "preview-docx";
    docWrap.innerHTML = result.value || "<p>Dokumen kosong.</p>";
    container.appendChild(docWrap);
  } catch {
    renderPreviewFallback(
      container,
      "Gagal memuat pratinjau dokumen Word.",
      "Silakan klik tombol Unduh untuk membukanya langsung di Microsoft Word."
    );
  }
}

function renderPreviewFallback(container, titleText, detailText) {
  const box = document.createElement("div");
  box.className = "preview-fallback";
  const p1 = document.createElement("p");
  p1.style.fontWeight = "600";
  p1.textContent = titleText;
  box.appendChild(p1);
  if (detailText) {
    const p2 = document.createElement("p");
    p2.textContent = detailText;
    box.appendChild(p2);
  }
  container.appendChild(box);
}

function closePreviewModal() {
  document.getElementById("modal-preview").classList.add("hidden");
  document.getElementById("preview-body").innerHTML = "";
  if (currentPreviewUrl) {
    URL.revokeObjectURL(currentPreviewUrl);
    currentPreviewUrl = null;
  }
}

// ======================================================
// OPERASI BUCKET, FOLDER, RENAME, UNDUH, HAPUS
// ======================================================

function createBucket(name) {
  const cleanName = sanitizeBucketName(name);
  if (!name.trim()) return alert("Nama bucket tidak boleh kosong!");

  const tx = db.transaction("buckets", "readwrite");
  const req = tx.objectStore("buckets").add({ name: cleanName, createdAt: new Date().toISOString() });

  req.onsuccess = () => {
    activeBucket = cleanName;
    currentPath = "";
    searchQuery = "";
    document.getElementById("search-input").value = "";
    closeModal("modal-bucket");
    renderApp();
  };

  req.onerror = () => {
    alert("Nama bucket sudah ada! Gunakan nama lain.");
  };
}

async function deleteActiveBucket() {
  if (!activeBucket) return;
  if (!confirm(`Yakin ingin menghapus "${activeBucket}" beserta seluruh isinya?`)) return;

  const targetBucket = activeBucket;
  const tx = db.transaction(["buckets", "items"], "readwrite");
  tx.objectStore("buckets").delete(targetBucket);

  const itemStore = tx.objectStore("items");
  itemsCache
    .filter((i) => i.bucketName === targetBucket)
    .forEach((i) => itemStore.delete(i.id));

  tx.oncomplete = () => {
    activeBucket = null;
    currentPath = "";
    searchQuery = "";
    document.getElementById("search-input").value = "";
    renderApp();
  };
}

function createFolder(folderName) {
  const cleanFolder = folderName.trim();
  if (!cleanFolder) return alert("Nama folder tidak boleh kosong!");
  if (cleanFolder.includes("/")) return alert("Nama folder tidak boleh mengandung karakter '/'.");

  const isDuplicate = itemsCache.some(
    (i) =>
      i.bucketName === activeBucket &&
      i.parentPath === currentPath &&
      i.type === "folder" &&
      i.name.toLowerCase() === cleanFolder.toLowerCase()
  );
  if (isDuplicate) return alert(`Folder "${cleanFolder}" sudah ada di sini.`);

  const tx = db.transaction("items", "readwrite");
  tx.objectStore("items").add({
    bucketName: activeBucket,
    parentPath: currentPath,
    name: cleanFolder,
    type: "folder",
    size: 0,
    createdAt: new Date().toISOString(),
  });

  tx.oncomplete = () => {
    closeModal("modal-folder");
    renderApp();
  };
}

function openRenameModal(item) {
  renameTarget = item;
  const input = document.getElementById("input-rename");
  document.getElementById("modal-rename-title").textContent =
    item.type === "folder" ? "Ganti Nama Folder" : "Ganti Nama File";
  document.getElementById("modal-rename-hint").textContent =
    item.type === "folder"
      ? "Perubahan nama otomatis memperbarui lokasi isi folder di dalamnya."
      : "Jika ekstensi tidak ditulis, ekstensi asli file tetap dipertahankan.";
  document.getElementById("modal-rename").classList.remove("hidden");
  input.value = item.name;
  input.focus();
  input.select();
}

async function saveRename() {
  if (!renameTarget) return;
  const input = document.getElementById("input-rename");
  let newName = input.value.trim();

  if (!newName) return alert("Nama tidak boleh kosong!");
  if (newName.includes("/")) return alert("Nama tidak boleh mengandung karakter '/'.");

  if (renameTarget.type === "file") {
    const oldExt = getFileExtension(renameTarget.name);
    if (oldExt && !getFileExtension(newName)) {
      newName = `${newName}.${oldExt}`;
    }
  }

  if (newName === renameTarget.name) {
    closeModal("modal-rename");
    return;
  }

  const isDuplicate = itemsCache.some(
    (i) =>
      i.id !== renameTarget.id &&
      i.bucketName === renameTarget.bucketName &&
      i.parentPath === renameTarget.parentPath &&
      i.name.toLowerCase() === newName.toLowerCase()
  );

  if (isDuplicate) {
    return alert(`Nama "${newName}" sudah digunakan di folder ini.`);
  }

  // Ambil record penuh dari IndexedDB agar dataBlob asli tidak hilang
  const fullTarget = await getItemById(renameTarget.id);
  if (!fullTarget) return;

  const affectedMeta = [];
  if (fullTarget.type === "folder") {
    const oldPrefix = fullTarget.parentPath
      ? `${fullTarget.parentPath}/${fullTarget.name}`
      : fullTarget.name;
    const newPrefix = fullTarget.parentPath
      ? `${fullTarget.parentPath}/${newName}`
      : newName;

    itemsCache.forEach((item) => {
      if (item.bucketName !== fullTarget.bucketName) return;
      if (item.parentPath === oldPrefix) {
        affectedMeta.push({ id: item.id, newParentPath: newPrefix });
      } else if (item.parentPath.startsWith(`${oldPrefix}/`)) {
        affectedMeta.push({
          id: item.id,
          newParentPath: newPrefix + item.parentPath.slice(oldPrefix.length),
        });
      }
    });

    if (currentPath === oldPrefix) {
      currentPath = newPrefix;
    } else if (currentPath.startsWith(`${oldPrefix}/`)) {
      currentPath = newPrefix + currentPath.slice(oldPrefix.length);
    }
  }

  const tx = db.transaction("items", "readwrite");
  const store = tx.objectStore("items");
  store.put({ ...fullTarget, name: newName });

  affectedMeta.forEach(({ id, newParentPath }) => {
    const req = store.get(id);
    req.onsuccess = () => {
      if (req.result) store.put({ ...req.result, parentPath: newParentPath });
    };
  });

  tx.oncomplete = () => {
    closeModal("modal-rename");
    renderApp();
  };
}

async function downloadFile(id) {
  const item = await getItemById(id);
  if (!item || !item.dataBlob) return;
  const url = URL.createObjectURL(item.dataBlob);
  const a = document.createElement("a");
  a.href = url;
  a.download = item.name;
  a.click();
  URL.revokeObjectURL(url);
}

async function deleteItem(id, type, name, parentPath = "") {
  if (!confirm(`Hapus ${type === "folder" ? "folder" : "file"} "${name}"?`)) return;

  const tx = db.transaction("items", "readwrite");
  const store = tx.objectStore("items");
  store.delete(id);

  if (type === "folder") {
    const targetPrefix = parentPath ? `${parentPath}/${name}` : name;
    itemsCache
      .filter(
        (i) =>
          i.bucketName === activeBucket &&
          (i.parentPath === targetPrefix || i.parentPath.startsWith(`${targetPrefix}/`))
      )
      .forEach((sub) => store.delete(sub.id));

    if (currentPath === targetPrefix || currentPath.startsWith(`${targetPrefix}/`)) {
      currentPath = parentPath;
    }
  }

  tx.oncomplete = () => renderApp();
}

// Modal Controls
function openModal(id) {
  document.getElementById(id).classList.remove("hidden");
  const input = document.querySelector(`#${id} input`);
  if (input) {
    input.value = "";
    input.focus();
  }
}

function closeModal(id) {
  if (id === "modal-preview") {
    closePreviewModal();
    return;
  }
  document.getElementById(id).classList.add("hidden");
  if (id === "modal-rename") {
    renameTarget = null;
  }
}

// Ekstrak entries & files secara sinkron tepat saat event drop terjadi
function extractDroppedData(dataTransfer) {
  const entries = dataTransfer.items
    ? Array.from(dataTransfer.items)
        .filter((it) => it.kind === "file")
        .map((it) => (typeof it.webkitGetAsEntry === "function" ? it.webkitGetAsEntry() : null))
        .filter(Boolean)
    : [];
  const files = Array.from(dataTransfer.files || []);
  return { entries, files };
}

// Event Listeners saat halaman dimuat
window.addEventListener("DOMContentLoaded", async () => {
  await initDB();
  await renderApp();

  // Cegah browser membuka file di tab baru bila user menjatuhkan di luar area dropzone
  window.addEventListener("dragover", (e) => e.preventDefault());
  window.addEventListener("drop", (e) => e.preventDefault());

  // Modal Bucket
  const inputBucket = document.getElementById("input-bucket-name");
  document.getElementById("btn-open-bucket-modal").onclick = () => openModal("modal-bucket");
  document.getElementById("btn-save-bucket").onclick = () => createBucket(inputBucket.value);
  inputBucket.addEventListener("keydown", (e) => {
    if (e.key === "Enter") createBucket(inputBucket.value);
  });

  // Modal Folder
  const inputFolder = document.getElementById("input-folder-name");
  document.getElementById("btn-open-folder-modal").onclick = () => openModal("modal-folder");
  document.getElementById("btn-save-folder").onclick = () => createFolder(inputFolder.value);
  inputFolder.addEventListener("keydown", (e) => {
    if (e.key === "Enter") createFolder(inputFolder.value);
  });

  // Modal Rename
  const inputRename = document.getElementById("input-rename");
  document.getElementById("btn-save-rename").onclick = saveRename;
  inputRename.addEventListener("keydown", (e) => {
    if (e.key === "Enter") saveRename();
  });

  // Tutup modal saat klik area luar atau tekan Escape
  document.querySelectorAll(".modal").forEach((modal) => {
    modal.addEventListener("click", (e) => {
      if (e.target === modal) closeModal(modal.id);
    });
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      document.querySelectorAll(".modal:not(.hidden)").forEach((m) => closeModal(m.id));
    }
  });

  // Hapus Bucket
  document.getElementById("btn-delete-bucket").onclick = deleteActiveBucket;

  // === TAMPILAN AWAL (BELUM ADA BUCKET) — SERET & PILIH FOLDER ===
  const emptyScreen = document.getElementById("no-bucket-state");
  const emptyDropzone = document.getElementById("empty-dropzone");
  const folderInputEmpty = document.getElementById("folder-input-empty");

  document.getElementById("btn-empty-create-bucket").onclick = () => openModal("modal-bucket");
  document.getElementById("btn-empty-pick-folder").onclick = () => folderInputEmpty.click();

  folderInputEmpty.onchange = async (e) => {
    const files = Array.from(e.target.files || []);
    folderInputEmpty.value = "";
    await importFromEntriesAndFiles([], files, "empty");
  };

  emptyScreen.addEventListener("dragover", (e) => {
    e.preventDefault();
    emptyDropzone.classList.add("dragover");
  });

  emptyScreen.addEventListener("dragleave", (e) => {
    if (!emptyScreen.contains(e.relatedTarget)) {
      emptyDropzone.classList.remove("dragover");
    }
  });

  emptyScreen.addEventListener("drop", async (e) => {
    e.preventDefault();
    emptyDropzone.classList.remove("dragover");
    const { entries, files } = extractDroppedData(e.dataTransfer);
    await importFromEntriesAndFiles(entries, files, "empty");
  });

  // === WORKSPACE — UNGGAH FILE & FOLDER ===
  const fileInput = document.getElementById("file-input");
  const folderInputWorkspace = document.getElementById("folder-input-workspace");
  const dropzone = document.getElementById("dropzone");
  const emptyFolderBox = document.getElementById("empty-folder-box");

  document.getElementById("btn-upload-trigger").onclick = () => fileInput.click();
  fileInput.onchange = async (e) => {
    const files = Array.from(e.target.files || []);
    fileInput.value = "";
    await importFromEntriesAndFiles([], files, "workspace");
  };

  document.getElementById("btn-workspace-pick-folder").onclick = (e) => {
    e.stopPropagation();
    folderInputWorkspace.click();
  };
  folderInputWorkspace.onchange = async (e) => {
    const files = Array.from(e.target.files || []);
    folderInputWorkspace.value = "";
    await importFromEntriesAndFiles([], files, "workspace");
  };

  // Dropzone ringkas (saat folder sudah berisi item)
  dropzone.onclick = (e) => {
    if (e.target.closest("#btn-workspace-pick-folder")) return;
    fileInput.click();
  };

  dropzone.addEventListener("dragover", (e) => {
    e.preventDefault();
    dropzone.classList.add("dragover");
  });

  dropzone.addEventListener("dragleave", (e) => {
    if (!dropzone.contains(e.relatedTarget)) {
      dropzone.classList.remove("dragover");
    }
  });

  dropzone.addEventListener("drop", async (e) => {
    e.preventDefault();
    dropzone.classList.remove("dragover");
    const { entries, files } = extractDroppedData(e.dataTransfer);
    await importFromEntriesAndFiles(entries, files, "workspace");
  });

  // Kotak kosong penuh (saat folder belum ada isinya)
  emptyFolderBox.onclick = (e) => {
    if (e.target.closest(".dropzone-link")) return;
    if (searchQuery.trim() !== "") return;
    fileInput.click();
  };

  emptyFolderBox.addEventListener("dragover", (e) => {
    e.preventDefault();
    if (searchQuery.trim() !== "") return;
    emptyFolderBox.classList.add("dragover");
  });

  emptyFolderBox.addEventListener("dragleave", (e) => {
    if (!emptyFolderBox.contains(e.relatedTarget)) {
      emptyFolderBox.classList.remove("dragover");
    }
  });

  emptyFolderBox.addEventListener("drop", async (e) => {
    e.preventDefault();
    emptyFolderBox.classList.remove("dragover");
    if (searchQuery.trim() !== "") return;
    const { entries, files } = extractDroppedData(e.dataTransfer);
    await importFromEntriesAndFiles(entries, files, "workspace");
  });

  // Fitur Pencarian Real-time (Debounce + Cache)
  document.getElementById("search-input").addEventListener("input", (e) => {
    clearTimeout(searchTimer);
    const val = e.target.value;
    searchTimer = setTimeout(() => {
      searchQuery = val;
      renderFromCache();
    }, 150);
  });
});
