// Inisialisasi Database IndexedDB agar file asli tersimpan permanen di browser
const DB_NAME = "CloudBucketStorageDB";
const DB_VERSION = 1;
let db = null;

// State aplikasi
let activeBucket = null;
let currentPath = ""; // "" = root bucket, "Data_Mahasiswa" = dalam folder
let searchQuery = "";
let currentPreviewUrl = null;
let renameTarget = null;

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

// Helper operasi database
function getAllBuckets() {
  return new Promise((resolve) => {
    const tx = db.transaction("buckets", "readonly");
    const req = tx.objectStore("buckets").getAll();
    req.onsuccess = () => resolve(req.result || []);
  });
}

function getAllItems() {
  return new Promise((resolve) => {
    const tx = db.transaction("items", "readonly");
    const req = tx.objectStore("items").getAll();
    req.onsuccess = () => resolve(req.result || []);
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

// Render ulang seluruh tampilan
async function renderApp() {
  const buckets = await getAllBuckets();
  const allItems = await getAllItems();

  // Hitung total ukuran terpakai di seluruh bucket
  const totalBytes = allItems.reduce((sum, item) => sum + (item.size || 0), 0);
  document.getElementById("storage-summary").textContent =
    `Total terpakai: ${formatBytes(totalBytes)} di ${buckets.length} bucket`;

  // Render daftar bucket di sidebar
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
      renderApp();
    };
    bucketListEl.appendChild(div);
  });

  renderBreadcrumb(allItems);
  renderContent(allItems);
}

// Render navigasi breadcrumb kapsul (Bucket / Folder / Jumlah item)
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
    renderApp();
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
        renderApp();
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

// Render daftar folder dan file
function renderContent(allItems) {
  const emptyBox = document.getElementById("empty-folder-box");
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
    emptyBox.textContent = searchQuery
      ? `Tidak ditemukan file atau folder dengan kata kunci "${searchQuery}".`
      : "Folder ini kosong. Unggah file atau buat folder baru.";
    listEl.classList.add("hidden");
    return;
  }

  emptyBox.classList.add("hidden");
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
        renderApp();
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

// Pratinjau File langsung di modal (Gambar, PDF, XLSX/XLS, DOCX)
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
    renderPreviewFallback(
      container,
      "Pembaca pratinjau Excel (SheetJS) belum termuat.",
      "Pastikan perangkat terhubung internet saat membuka halaman, atau klik tombol Unduh untuk membukanya di Microsoft Excel."
    );
    return;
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
  } catch (err) {
    renderPreviewFallback(
      container,
      "Gagal membaca isi file Excel.",
      "Silakan klik tombol Unduh untuk membukanya langsung di Microsoft Excel."
    );
  }
}

async function renderDocxPreview(blob, container) {
  if (typeof mammoth === "undefined") {
    renderPreviewFallback(
      container,
      "Pembaca pratinjau Word (Mammoth.js) belum termuat.",
      "Pastikan perangkat terhubung internet saat membuka halaman, atau klik tombol Unduh untuk membukanya di Microsoft Word."
    );
    return;
  }

  try {
    const buffer = await blob.arrayBuffer();
    const result = await mammoth.convertToHtml({ arrayBuffer: buffer });

    const docWrap = document.createElement("div");
    docWrap.className = "preview-docx";
    docWrap.innerHTML = result.value || "<p>Dokumen kosong.</p>";
    container.appendChild(docWrap);
  } catch (err) {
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

// Tambah Bucket Baru
function createBucket(name) {
  const cleanName = name.trim().toLowerCase().replace(/\s+/g, "-");
  if (!cleanName) return alert("Nama bucket tidak boleh kosong!");

  const tx = db.transaction("buckets", "readwrite");
  const store = tx.objectStore("buckets");
  const req = store.add({ name: cleanName, createdAt: new Date().toISOString() });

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

// Hapus Bucket Aktif beserta seluruh isinya
async function deleteActiveBucket() {
  if (!activeBucket) return;
  if (!confirm(`Yakin ingin menghapus "${activeBucket}" beserta seluruh isinya?`)) return;

  const allItems = await getAllItems();
  const tx = db.transaction(["buckets", "items"], "readwrite");
  tx.objectStore("buckets").delete(activeBucket);

  const itemStore = tx.objectStore("items");
  allItems
    .filter((i) => i.bucketName === activeBucket)
    .forEach((i) => itemStore.delete(i.id));

  tx.oncomplete = () => {
    activeBucket = null;
    currentPath = "";
    searchQuery = "";
    document.getElementById("search-input").value = "";
    renderApp();
  };
}

// Buat Folder Baru
function createFolder(folderName) {
  const cleanFolder = folderName.trim();
  if (!cleanFolder) return alert("Nama folder tidak boleh kosong!");
  if (cleanFolder.includes("/")) return alert("Nama folder tidak boleh mengandung karakter '/'.");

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

// Ganti Nama File atau Folder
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

  const allItems = await getAllItems();
  const isDuplicate = allItems.some(
    (i) =>
      i.id !== renameTarget.id &&
      i.bucketName === renameTarget.bucketName &&
      i.parentPath === renameTarget.parentPath &&
      i.name.toLowerCase() === newName.toLowerCase()
  );

  if (isDuplicate) {
    return alert(`Nama "${newName}" sudah digunakan di folder ini.`);
  }

  const targetCopy = { ...renameTarget };
  const tx = db.transaction("items", "readwrite");
  const store = tx.objectStore("items");
  store.put({ ...targetCopy, name: newName });

  if (targetCopy.type === "folder") {
    const oldPrefix = targetCopy.parentPath
      ? `${targetCopy.parentPath}/${targetCopy.name}`
      : targetCopy.name;
    const newPrefix = targetCopy.parentPath
      ? `${targetCopy.parentPath}/${newName}`
      : newName;

    allItems.forEach((item) => {
      if (item.bucketName !== targetCopy.bucketName) return;
      if (item.parentPath === oldPrefix) {
        store.put({ ...item, parentPath: newPrefix });
      } else if (item.parentPath.startsWith(`${oldPrefix}/`)) {
        store.put({
          ...item,
          parentPath: newPrefix + item.parentPath.slice(oldPrefix.length),
        });
      }
    });

    if (currentPath === oldPrefix) {
      currentPath = newPrefix;
    } else if (currentPath.startsWith(`${oldPrefix}/`)) {
      currentPath = newPrefix + currentPath.slice(oldPrefix.length);
    }
  }

  tx.oncomplete = () => {
    closeModal("modal-rename");
    renderApp();
  };
}

// Proses Upload File (mendukung tombol & drag-and-drop)
function uploadFiles(fileList) {
  if (!activeBucket || !fileList || fileList.length === 0) return;

  const allowedExt = ["pdf", "doc", "docx", "xls", "xlsx", "jpg", "jpeg", "png"];
  const tx = db.transaction("items", "readwrite");
  const store = tx.objectStore("items");

  Array.from(fileList).forEach((file) => {
    const ext = getFileExtension(file.name);
    if (!allowedExt.includes(ext)) {
      alert(`Format file "${file.name}" tidak didukung. Gunakan PDF, DOCX, XLSX, atau JPG.`);
      return;
    }

    store.add({
      bucketName: activeBucket,
      parentPath: currentPath,
      name: file.name,
      type: "file",
      size: file.size,
      mimeType: file.type,
      dataBlob: file,
      createdAt: new Date().toISOString(),
    });
  });

  tx.oncomplete = () => renderApp();
}

// Unduh File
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

// Hapus File atau Folder
async function deleteItem(id, type, name, parentPath = "") {
  if (!confirm(`Hapus ${type === "folder" ? "folder" : "file"} "${name}"?`)) return;

  const allItems = await getAllItems();
  const tx = db.transaction("items", "readwrite");
  const store = tx.objectStore("items");
  store.delete(id);

  if (type === "folder") {
    const targetPrefix = parentPath ? `${parentPath}/${name}` : name;
    allItems
      .filter(
        (i) =>
          i.bucketName === activeBucket &&
          (i.parentPath === targetPrefix || i.parentPath.startsWith(`${targetPrefix}/`))
      )
      .forEach((sub) => store.delete(sub.id));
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

// Event Listeners saat halaman dimuat
window.addEventListener("DOMContentLoaded", async () => {
  await initDB();
  await renderApp();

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

  // Upload via Tombol
  const fileInput = document.getElementById("file-input");
  document.getElementById("btn-upload-trigger").onclick = () => fileInput.click();
  fileInput.onchange = (e) => {
    uploadFiles(e.target.files);
    fileInput.value = "";
  };

  // Upload via Drag & Drop
  const dropzone = document.getElementById("dropzone");
  dropzone.onclick = () => fileInput.click();

  dropzone.addEventListener("dragover", (e) => {
    e.preventDefault();
    dropzone.classList.add("dragover");
  });

  dropzone.addEventListener("dragleave", () => {
    dropzone.classList.remove("dragover");
  });

  dropzone.addEventListener("drop", (e) => {
    e.preventDefault();
    dropzone.classList.remove("dragover");
    uploadFiles(e.dataTransfer.files);
  });

  // Fitur Pencarian Real-time
  document.getElementById("search-input").addEventListener("input", (e) => {
    searchQuery = e.target.value;
    renderApp();
  });
});
