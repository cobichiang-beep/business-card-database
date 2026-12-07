const DB_NAME = "business-card-manager";
const DB_VERSION = 1;
const STORE_NAME = "contacts";
const SHEET_CONFIG_KEY = "business-card-manager-sheet-endpoint";

const fields = Object.fromEntries(
  ["id", "name", "title", "company", "phone", "email", "website", "address", "tags", "notes", "rawText"].map((key) => [key, document.querySelector(`#${key === "id" ? "contactId" : key}`)])
);

const state = { db: null, contacts: [], search: "", company: "", tag: "", sort: "updatedDesc", sheetEndpoint: "" };

const el = {
  table: document.querySelector("#contactsTableBody"),
  empty: document.querySelector("#emptyState"),
  form: document.querySelector("#contactForm"),
  dialog: document.querySelector("#contactDialog"),
  dialogTitle: document.querySelector("#dialogTitle"),
  formMessage: document.querySelector("#formMessage"),
  search: document.querySelector("#searchInput"),
  companyFilter: document.querySelector("#companyFilter"),
  tagFilter: document.querySelector("#tagFilter"),
  sort: document.querySelector("#sortSelect"),
  status: document.querySelector("#sheetStatus"),
  endpoint: document.querySelector("#sheetEndpoint"),
};

function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE_NAME)) {
        const store = request.result.createObjectStore(STORE_NAME, { keyPath: "id" });
        store.createIndex("updatedAt", "updatedAt");
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function store(mode = "readonly") {
  return state.db.transaction(STORE_NAME, mode).objectStore(STORE_NAME);
}

function getAllContacts() {
  return new Promise((resolve, reject) => {
    const request = store().getAll();
    request.onsuccess = () => resolve(request.result || []);
    request.onerror = () => reject(request.error);
  });
}

function saveContact(contact) {
  return new Promise((resolve, reject) => {
    const request = store("readwrite").put(contact);
    request.onsuccess = () => resolve(contact);
    request.onerror = () => reject(request.error);
  });
}

function deleteContact(id) {
  return new Promise((resolve, reject) => {
    const request = store("readwrite").delete(id);
    request.onsuccess = resolve;
    request.onerror = () => reject(request.error);
  });
}

function clearContacts() {
  return new Promise((resolve, reject) => {
    const request = store("readwrite").clear();
    request.onsuccess = resolve;
    request.onerror = () => reject(request.error);
  });
}

function switchView(id) {
  document.querySelectorAll(".view").forEach((view) => view.classList.toggle("active-view", view.id === id));
  document.querySelectorAll(".nav-item").forEach((button) => button.classList.toggle("active", button.dataset.view === id));
  document.querySelector("#viewTitle").textContent = id === "settingsView" ? "資料同步" : "聯絡人";
}

function updateSheetStatus(message) {
  const connected = Boolean(state.sheetEndpoint);
  el.status.textContent = message || (connected ? "已設定" : "尚未連線");
  el.status.classList.toggle("connected", connected);
  document.querySelector("#syncSummary").textContent = connected ? "Google Sheet 已設定" : "資料保存在這台裝置";
}

function loadSheetConfig() {
  state.sheetEndpoint = localStorage.getItem(SHEET_CONFIG_KEY) || "";
  el.endpoint.value = state.sheetEndpoint;
  updateSheetStatus();
}

function postToSheet(action, payload) {
  if (!state.sheetEndpoint) return;
  const iframeName = "sheetSyncFrame";
  let iframe = document.querySelector(`iframe[name="${iframeName}"]`);
  if (!iframe) {
    iframe = document.createElement("iframe");
    iframe.name = iframeName;
    iframe.hidden = true;
    document.body.appendChild(iframe);
  }
  const form = document.createElement("form");
  form.method = "POST";
  form.action = state.sheetEndpoint;
  form.target = iframeName;
  form.hidden = true;
  for (const [name, value] of [["action", action], ["payload", JSON.stringify(payload)]]) {
    const input = document.createElement("input");
    input.name = name;
    input.value = value;
    form.appendChild(input);
  }
  document.body.appendChild(form);
  form.submit();
  form.remove();
  updateSheetStatus("同步中");
  window.setTimeout(() => updateSheetStatus("已同步"), 1600);
}

function loadSheetContacts() {
  return new Promise((resolve, reject) => {
    if (!state.sheetEndpoint) return reject(new Error("請先設定 Google Sheet 網址"));
    const callbackName = `sheetCallback_${Date.now()}_${Math.random().toString(36).slice(2)}`;
    const script = document.createElement("script");
    const separator = state.sheetEndpoint.includes("?") ? "&" : "?";
    script.src = `${state.sheetEndpoint}${separator}action=list&callback=${callbackName}`;
    const timer = window.setTimeout(() => {
      cleanup();
      reject(new Error("讀取 Google Sheet 逾時"));
    }, 15000);
    function cleanup() {
      window.clearTimeout(timer);
      delete window[callbackName];
      script.remove();
    }
    window[callbackName] = (response) => {
      cleanup();
      response?.ok ? resolve(response.contacts || []) : reject(new Error(response?.error || "讀取失敗"));
    };
    script.onerror = () => {
      cleanup();
      reject(new Error("無法連到 Google Sheet"));
    };
    document.body.appendChild(script);
  });
}

function sheetContact(contact) {
  const { imageDataUrl, ...rest } = contact;
  return rest;
}

async function mergeSheetContacts(contacts) {
  const localById = new Map(state.contacts.map((contact) => [contact.id, contact]));
  for (const incoming of contacts) {
    if (!incoming.id) continue;
    const local = localById.get(incoming.id);
    const merged = !local || (incoming.updatedAt || "").localeCompare(local.updatedAt || "") >= 0
      ? { ...local, ...incoming, imageDataUrl: local?.imageDataUrl || "" }
      : local;
    await saveContact(merged);
  }
  await refreshContacts();
}

function splitTags(value = "") {
  return [...new Set(value.split(/[,，、;；]/).map((tag) => tag.trim()).filter(Boolean))];
}

function filteredContacts() {
  const query = state.search.trim().toLocaleLowerCase();
  return state.contacts.filter((contact) => {
    const searchable = [contact.name, contact.title, contact.company, contact.phone, contact.email, contact.website, contact.address, contact.tags, contact.notes]
      .join(" ").toLocaleLowerCase();
    return (!query || searchable.includes(query))
      && (!state.company || contact.company === state.company)
      && (!state.tag || splitTags(contact.tags).includes(state.tag));
  }).sort((a, b) => {
    if (state.sort === "nameAsc") return (a.name || "").localeCompare(b.name || "", "zh-Hant");
    if (state.sort === "companyAsc") return (a.company || "").localeCompare(b.company || "", "zh-Hant");
    return (b.updatedAt || "").localeCompare(a.updatedAt || "");
  });
}

function appendOption(select, value, label) {
  const option = document.createElement("option");
  option.value = value;
  option.textContent = label;
  select.appendChild(option);
}

function refreshFilters() {
  const companies = [...new Set(state.contacts.map((contact) => contact.company?.trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b, "zh-Hant"));
  const tags = [...new Set(state.contacts.flatMap((contact) => splitTags(contact.tags)))].sort((a, b) => a.localeCompare(b, "zh-Hant"));
  const previousCompany = state.company;
  const previousTag = state.tag;
  el.companyFilter.replaceChildren();
  el.tagFilter.replaceChildren();
  appendOption(el.companyFilter, "", "所有公司");
  appendOption(el.tagFilter, "", "所有分類");
  companies.forEach((value) => appendOption(el.companyFilter, value, value));
  tags.forEach((value) => appendOption(el.tagFilter, value, value));
  state.company = companies.includes(previousCompany) ? previousCompany : "";
  state.tag = tags.includes(previousTag) ? previousTag : "";
  el.companyFilter.value = state.company;
  el.tagFilter.value = state.tag;
  document.querySelector("#companyCount").textContent = companies.length;
  document.querySelector("#tagCount").textContent = tags.length;
}

function formatDate(value) {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.valueOf()) ? "—" : new Intl.DateTimeFormat("zh-TW", { year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
}

function addTextCell(row, text, className = "") {
  const cell = document.createElement("td");
  if (className) cell.className = className;
  cell.textContent = text || "—";
  row.appendChild(cell);
  return cell;
}

function renderContacts() {
  const contacts = filteredContacts();
  el.table.replaceChildren();
  for (const contact of contacts) {
    const row = document.createElement("tr");
    const person = document.createElement("td");
    person.className = "person-cell";
    const name = document.createElement("strong");
    name.textContent = contact.name || "未命名聯絡人";
    const title = document.createElement("span");
    title.textContent = contact.title || "未填寫職稱";
    person.append(name, title);
    row.appendChild(person);
    addTextCell(row, contact.company, "company-cell");

    const methods = document.createElement("td");
    methods.className = "methods-cell";
    if (contact.phone) {
      const phone = document.createElement("a");
      phone.href = `tel:${contact.phone.replace(/[^+\d,;]/g, "")}`;
      phone.textContent = contact.phone;
      methods.appendChild(phone);
    }
    if (contact.email) {
      const email = document.createElement("a");
      email.href = `mailto:${contact.email}`;
      email.textContent = contact.email;
      methods.appendChild(email);
    }
    if (!methods.childElementCount) methods.textContent = "—";
    row.appendChild(methods);

    const tagsCell = document.createElement("td");
    tagsCell.className = "tags-cell";
    splitTags(contact.tags).forEach((tag) => {
      const chip = document.createElement("button");
      chip.className = "tag-chip";
      chip.type = "button";
      chip.textContent = tag;
      chip.title = `篩選「${tag}」`;
      chip.addEventListener("click", () => {
        state.tag = tag;
        el.tagFilter.value = tag;
        renderContacts();
      });
      tagsCell.appendChild(chip);
    });
    if (!tagsCell.childElementCount) tagsCell.textContent = "—";
    row.appendChild(tagsCell);
    addTextCell(row, formatDate(contact.updatedAt), "date-cell");

    const actions = document.createElement("td");
    actions.className = "row-actions";
    const edit = document.createElement("button");
    edit.type = "button";
    edit.className = "row-action";
    edit.textContent = "編輯";
    edit.addEventListener("click", () => openContactDialog(contact));
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "row-action delete-action";
    remove.textContent = "刪除";
    remove.addEventListener("click", async () => {
      if (!confirm(`確定刪除「${contact.name || contact.company || "這筆聯絡人"}」？`)) return;
      await deleteContact(contact.id);
      postToSheet("delete", { id: contact.id });
      await refreshContacts();
    });
    actions.append(edit, remove);
    row.appendChild(actions);
    el.table.appendChild(row);
  }

  const hasAny = state.contacts.length > 0;
  el.empty.classList.toggle("visible", !contacts.length);
  el.empty.querySelector("strong").textContent = hasAny ? "找不到符合的聯絡人" : "還沒有聯絡人資料";
  el.empty.querySelector("p").textContent = hasAny ? "試試其他關鍵字，或清除部分篩選條件。" : "新增聯絡人，開始整理你的客戶名單。";
  document.querySelector("#emptyAddBtn").hidden = hasAny;
  document.querySelector("#totalCount").textContent = state.contacts.length;
  document.querySelector("#visibleCount").textContent = contacts.length;
  document.querySelector("#contactCount").textContent = state.contacts.length;
  document.querySelector("#tableSummary").textContent = `顯示 ${contacts.length} 筆，共 ${state.contacts.length} 筆`;
  document.querySelector("#activeFilters").classList.toggle("visible", Boolean(state.search || state.company || state.tag));
  document.querySelector("#activeFilters").textContent = [state.company, state.tag, state.search && `搜尋：${state.search}`].filter(Boolean).join("　·　");
}

async function refreshContacts() {
  state.contacts = await getAllContacts();
  refreshFilters();
  renderContacts();
}

function openContactDialog(contact = null) {
  el.form.reset();
  fields.id.value = contact?.id || "";
  for (const key of ["name", "title", "company", "phone", "email", "website", "address", "tags", "notes", "rawText"]) {
    fields[key].value = contact?.[key] || "";
  }
  el.dialogTitle.textContent = contact ? "編輯聯絡人" : "新增聯絡人";
  document.querySelector("#saveBtn").textContent = contact ? "儲存變更" : "儲存聯絡人";
  el.formMessage.textContent = "";
  el.dialog.showModal();
  fields.name.focus();
}

function readForm() {
  const now = new Date().toISOString();
  const id = fields.id.value || crypto.randomUUID();
  const existing = state.contacts.find((contact) => contact.id === id);
  return {
    id,
    ...Object.fromEntries(["name", "title", "company", "phone", "email", "website", "address", "tags", "notes", "rawText"].map((key) => [key, fields[key].value.trim()])),
    imageDataUrl: existing?.imageDataUrl || "",
    createdAt: existing?.createdAt || now,
    updatedAt: now,
  };
}

function csvEscape(value) {
  return `"${String(value || "").replace(/"/g, '""')}"`;
}

function exportCsv() {
  const headers = ["姓名", "職稱", "公司", "電話", "Email", "網站", "地址", "標籤", "備註", "建立時間", "更新時間"];
  const rows = state.contacts.map((contact) => [contact.name, contact.title, contact.company, contact.phone, contact.email, contact.website, contact.address, contact.tags, contact.notes, contact.createdAt, contact.updatedAt]);
  const csv = [headers, ...rows].map((row) => row.map(csvEscape).join(",")).join("\n");
  const url = URL.createObjectURL(new Blob([`\uFEFF${csv}`], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = `名片資料庫-${new Date().toISOString().slice(0, 10)}.csv`;
  link.click();
  URL.revokeObjectURL(url);
}

function resetFilters() {
  state.search = "";
  state.company = "";
  state.tag = "";
  el.search.value = "";
  el.companyFilter.value = "";
  el.tagFilter.value = "";
  renderContacts();
}

function bindEvents() {
  document.querySelectorAll(".nav-item").forEach((button) => button.addEventListener("click", () => switchView(button.dataset.view)));
  document.querySelector("#newContactBtn").addEventListener("click", () => openContactDialog());
  document.querySelector("#emptyAddBtn").addEventListener("click", () => openContactDialog());
  document.querySelector("#closeDialogBtn").addEventListener("click", () => el.dialog.close());
  document.querySelector("#cancelDialogBtn").addEventListener("click", () => el.dialog.close());
  el.dialog.addEventListener("click", (event) => { if (event.target === el.dialog) el.dialog.close(); });

  el.form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const contact = readForm();
    if (![contact.name, contact.company, contact.phone, contact.email].some(Boolean)) {
      el.formMessage.textContent = "請至少填寫姓名、公司、電話或 Email。";
      return;
    }
    await saveContact(contact);
    postToSheet("upsert", sheetContact(contact));
    await refreshContacts();
    el.dialog.close();
  });

  el.search.addEventListener("input", () => { state.search = el.search.value; renderContacts(); });
  el.companyFilter.addEventListener("change", () => { state.company = el.companyFilter.value; renderContacts(); });
  el.tagFilter.addEventListener("change", () => { state.tag = el.tagFilter.value; renderContacts(); });
  el.sort.addEventListener("change", () => { state.sort = el.sort.value; renderContacts(); });
  document.querySelector("#resetFiltersBtn").addEventListener("click", resetFilters);
  document.querySelector("#exportBtn").addEventListener("click", () => state.contacts.length ? exportCsv() : alert("目前沒有資料可以匯出。"));
  document.querySelector("#clearAllBtn").addEventListener("click", async () => {
    if (!state.contacts.length || !confirm("確定清空所有聯絡人？這個動作無法復原。")) return;
    await clearContacts();
    postToSheet("clear", {});
    resetFilters();
    await refreshContacts();
  });
  document.addEventListener("keydown", (event) => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
      event.preventDefault();
      switchView("contactsView");
      el.search.focus();
    }
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "n") {
      event.preventDefault();
      openContactDialog();
    }
  });

  document.querySelector("#saveSheetConfigBtn").addEventListener("click", () => {
    state.sheetEndpoint = el.endpoint.value.trim();
    localStorage.setItem(SHEET_CONFIG_KEY, state.sheetEndpoint);
    updateSheetStatus(state.sheetEndpoint ? "設定已儲存" : "尚未連線");
  });
  document.querySelector("#pullSheetBtn").addEventListener("click", async () => {
    try {
      updateSheetStatus("讀取中");
      const contacts = await loadSheetContacts();
      await mergeSheetContacts(contacts);
      updateSheetStatus(`已載入 ${contacts.length} 筆`);
    } catch (error) {
      updateSheetStatus("載入失敗");
      alert(error.message);
    }
  });
  document.querySelector("#pushSheetBtn").addEventListener("click", () => {
    if (!state.contacts.length) return alert("目前沒有資料可以同步。");
    postToSheet("bulkUpsert", state.contacts.map(sheetContact));
  });
}

async function init() {
  state.db = await openDatabase();
  loadSheetConfig();
  bindEvents();
  await refreshContacts();
  if (state.sheetEndpoint) {
    try {
      const contacts = await loadSheetContacts();
      await mergeSheetContacts(contacts);
      updateSheetStatus("已連線");
    } catch (error) {
      console.warn(error);
      updateSheetStatus("待同步");
    }
  }
}

init().catch((error) => {
  console.error(error);
  document.querySelector("#emptyState").classList.add("visible");
  document.querySelector("#emptyState strong").textContent = "資料庫無法開啟";
  document.querySelector("#emptyState p").textContent = "請重新整理頁面後再試。";
});
