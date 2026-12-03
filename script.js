"use strict";

const items = document.querySelector("#items");
const template = document.querySelector("#item-template");
const addButton = document.querySelector("#add-item");
const totalOutput = document.querySelector("#total");
const totalInWords = document.querySelector("#total-in-words");
const discountInput = document.querySelector("#discount");
const vatInput = document.querySelector("#vat");
const currencySelect = document.querySelector("#currency");
const statusInput = document.querySelector("#estimate-status");
const paidInput = document.querySelector("#paid-amount");
const estimateStatuses = ["Черновик", "Отправлена", "Согласована", "Частично оплачена", "Оплачена", "Отклонена"];
let lastPayment = null;
const printButton = document.querySelector("#save-pdf");
const estimate = document.querySelector(".estimate");
const draftKey = "smeta-5-minutes-draft-v1";
const catalogKey = "smeta-5-minutes-catalog-v1";
const historyKey = "smeta-5-minutes-history-v1";
const settingsKey = "smeta-5-minutes-settings-v1";
const importRecoveryKey = "smeta-5-minutes-import-recovery-v1";
const importDialog = document.querySelector("#import-dialog");
const importFile = document.querySelector("#import-file");
let pendingBackup = null;
let importSequence = 0;
const statisticsFrom = document.querySelector("#statistics-from");
const statisticsTo = document.querySelector("#statistics-to");
const statisticsCurrency = document.querySelector("#statistics-currency");
const historyDialog = document.querySelector("#history-dialog");
const historySearch = document.querySelector("#history-search");
const historyList = document.querySelector("#history-list");
const unsavedDialog = document.querySelector("#unsaved-dialog");
let estimateHistory = [];
let activeHistoryId = null;
let pendingReplacement = null;
const catalogDialog = document.querySelector("#catalog-dialog");
const catalogSearch = document.querySelector("#catalog-search");
const catalogList = document.querySelector("#catalog-list");
const catalogEditor = document.querySelector("#catalog-editor");
let catalog = [];
let editingCatalogId = null;
const savedFields = {
  sender: document.querySelector('[name="sender"]'),
  recipient: document.querySelector('[name="recipient"]'),
  number: document.querySelector('[name="estimate-number"]'),
  date: document.querySelector("#estimate-date"),
  discount: discountInput,
  vat: vatInput,
  currency: currencySelect,
  comment: document.querySelector("#comment"),
  status: statusInput,
  paid: paidInput,
};
let draftReady = false;
let copyTimer;
let copyRequest = 0;
const moneyFormatter = new Intl.NumberFormat("ru-RU", {
  maximumFractionDigits: 0,
});
let nextItemId = 0;

function parseNumber(value) {
  const normalized = value.trim().replace(/[\s\u00a0\u202f]/g, "").replace(",", ".");
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(normalized)) return 0;
  const number = Number(normalized);
  return Number.isFinite(number) ? number : 0;
}

function formatMoney(value, currency = currencySelect.value) {
  const safeValue = roundAmount(value);
  return `${moneyFormatter.format(safeValue).replace(/[\u00a0\u202f]/g, " ")} ${currency}`;
}

function roundAmount(value) {
  const rounded = Number.isFinite(value) ? Math.round(value) : 0;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function amountInWords(value, currency = currencySelect.value) {
  const amount = roundAmount(value);
  if (currency !== "₸" || amount <= 0 || amount > 999999999) return "";

  const units = ["", "один", "два", "три", "четыре", "пять", "шесть", "семь", "восемь", "девять"];
  const teens = ["десять", "одиннадцать", "двенадцать", "тринадцать", "четырнадцать", "пятнадцать", "шестнадцать", "семнадцать", "восемнадцать", "девятнадцать"];
  const tens = ["", "", "двадцать", "тридцать", "сорок", "пятьдесят", "шестьдесят", "семьдесят", "восемьдесят", "девяносто"];
  const hundreds = ["", "сто", "двести", "триста", "четыреста", "пятьсот", "шестьсот", "семьсот", "восемьсот", "девятьсот"];
  const groups = [
    { divisor: 1000000, forms: ["миллион", "миллиона", "миллионов"] },
    { divisor: 1000, forms: ["тысяча", "тысячи", "тысяч"], feminine: true },
    { divisor: 1 },
  ];
  const words = [];
  for (const { divisor, forms, feminine } of groups) {
    const group = Math.floor(amount / divisor) % 1000;
    if (group === 0) continue;
    const lastTwo = group % 100;
    const last = group % 10;
    words.push(hundreds[Math.floor(group / 100)]);
    if (lastTwo >= 10 && lastTwo <= 19) {
      words.push(teens[lastTwo - 10]);
    } else {
      words.push(tens[Math.floor(lastTwo / 10)]);
      words.push(feminine && last === 1 ? "одна" : feminine && last === 2 ? "две" : units[last]);
    }
    if (forms) {
      const form = lastTwo >= 11 && lastTwo <= 14 ? 2 : last === 1 ? 0 : last >= 2 && last <= 4 ? 1 : 2;
      words.push(forms[form]);
    }
  }
  const text = words.filter(Boolean).join(" ") + " тенге";
  return text[0].toUpperCase() + text.slice(1);
}

function updateSummaryRow(rowId, outputId, amount) {
  document.querySelector(rowId).hidden = amount === 0;
  document.querySelector(outputId).textContent = formatMoney(amount);
}

function calculateAdjustments(amount, discountRate, vatRate) {
  const subtotal = roundAmount(amount);
  const discount = roundAmount(subtotal * (parseNumber(discountRate) / 100));
  const discounted = roundAmount(subtotal - discount);
  const vat = roundAmount(discounted * (parseNumber(vatRate) / 100));
  return { subtotal, discount, discounted, vat, total: roundAmount(discounted + vat) };
}

function snapshotTotal(snapshot) {
  const subtotal = snapshot.items.reduce((sum, row) =>
    sum + roundAmount(parseNumber(row.quantity) * parseNumber(row.price)), 0);
  return calculateAdjustments(subtotal, snapshot.fields.discount, snapshot.fields.vat).total;
}

function paymentAmounts(total, rawPaid) {
  const due = Math.max(0, roundAmount(total));
  const paid = Math.min(due, Math.max(0, roundAmount(parseNumber(rawPaid))));
  const percent = due > 0 ? (paid === due ? 100 : Math.min(99.99, Math.round(paid / due * 10000) / 100)) : 0;
  return { paid, remaining: roundAmount(due - paid), percent };
}

function statusFromPayment(total, paid, status) {
  if (total > 0 && paid >= total) return "Оплачена";
  if (paid > 0) return "Частично оплачена";
  return ["Оплачена", "Частично оплачена"].includes(status) ? "Черновик" : status;
}

function updatePayment(total) {
  // При восстановлении сначала загружаем все позиции, затем ограничиваем оплату.
  if (!draftReady) return;
  const { paid, remaining, percent } = paymentAmounts(total, paidInput.value);
  const rawPaid = parseNumber(paidInput.value);
  if (rawPaid !== paid || !paidInput.value.trim()) paidInput.value = String(paid);
  if (lastPayment && (lastPayment.total !== total || lastPayment.paid !== paid)) {
    statusInput.value = statusFromPayment(total, paid, statusInput.value);
  }
  lastPayment = { total, paid };
  document.querySelector("#remaining").textContent = formatMoney(remaining);
  document.querySelector("#payment-percent").textContent = `${new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 2 }).format(percent)} %`;
  document.querySelector("#print-status").textContent = statusInput.value;
  document.querySelector("#print-paid").textContent = formatMoney(paid);
}

function migrateSnapshot(snapshot) {
  const normalized = { ...snapshot, fields: { status: "Черновик", paid: "0", ...snapshot.fields } };
  const total = snapshotTotal(normalized);
  const { paid } = paymentAmounts(total, normalized.fields.paid);
  if (parseNumber(normalized.fields.paid) !== paid) {
    normalized.fields.status = statusFromPayment(total, paid, normalized.fields.status);
  }
  normalized.fields.paid = String(paid);
  return normalized;
}

function recalculate() {
  let total = 0;
  for (const row of items.rows) {
    const quantity = parseNumber(row.querySelector('[data-field="quantity"]').value);
    const price = parseNumber(row.querySelector('[data-field="price"]').value);
    // Считаем целыми денежными единицами, чтобы итог совпадал с суммой строк.
    const amount = roundAmount(quantity * price);
    row.querySelector('[data-field="sum"]').textContent = formatMoney(amount);
    total += amount;
  }
  const { subtotal, discount, discounted, vat } = calculateAdjustments(total, discountInput.value, vatInput.value);
  document.querySelector("#subtotal").textContent = formatMoney(subtotal);
  updateSummaryRow("#discount-row", "#discount-amount", discount);
  updateSummaryRow("#discounted-row", "#discounted-amount", discounted);
  updateSummaryRow("#vat-row", "#vat-amount", vat);
  totalOutput.textContent = formatMoney(discounted + vat);
  const words = amountInWords(discounted + vat);
  totalInWords.textContent = words ? `Сумма прописью: ${words}` : "";
  totalInWords.hidden = !words;
  updatePayment(roundAmount(discounted + vat));
  for (const symbol of document.querySelectorAll("[data-currency]")) {
    symbol.textContent = currencySelect.value;
  }
}

function addItem(focusName = true, values = null) {
  const row = template.content.firstElementChild.cloneNode(true);
  const itemId = ++nextItemId;
  row.setAttribute("aria-label", `Позиция ${itemId}`);
  for (const field of row.querySelectorAll("input, select")) {
    field.id = `item-${itemId}-${field.dataset.field}`;
    row.querySelector(`[data-label="${field.dataset.field}"]`).htmlFor = field.id;
    if (values) field.value = values[field.dataset.field];
  }
  const sumLabel = row.querySelector("[data-sum-label]");
  sumLabel.id = `item-${itemId}-sum-label`;
  row.querySelector('[data-field="sum"]').setAttribute("aria-labelledby", sumLabel.id);
  row.querySelector(".delete-button").setAttribute("aria-label", `Удалить позицию ${itemId}`);
  row.querySelector(".save-to-catalog").setAttribute("aria-label", `Сохранить в каталог позицию ${itemId}`);
  items.append(row);
  recalculate();
  saveDraft();
  if (focusName) row.querySelector('[data-field="name"]').focus();
}

function estimateHeading() {
  const number = savedFields.number.value.trim();
  const date = savedFields.date.value;
  return `Смета № ${number || "—"} от ${date ? date.split("-").reverse().join(".") : "—"}`;
}

function preparePrint() {
  recalculate();
  const date = savedFields.date.value;
  const formattedDate = date ? date.split("-").reverse().join(".") : "—";
  document.querySelector("#print-title").textContent = estimateHeading();
  // Текстовые копии не обрезают длинные значения, как поля ввода при печати.
  for (const field of document.querySelectorAll(".details-grid input, #items input, #items select")) {
    let text = field.nextElementSibling;
    if (!text || !text.classList.contains("print-value")) {
      text = document.createElement("span");
      text.className = "print-value";
      text.setAttribute("aria-hidden", "true");
      field.after(text);
    }
    if (field.dataset.field === "price") {
      text.textContent = formatMoney(parseNumber(field.value));
    } else if (field.dataset.field === "quantity") {
      text.textContent = String(parseNumber(field.value)).replace(".", ",");
    } else {
      text.textContent = field.type === "date" ? (date ? formattedDate : "") : field.value;
    }
  }
  document.querySelector("#print-comment").textContent = document.querySelector("#comment").value;
}

function storageError() {
  const status = document.querySelector("#storage-status");
  status.textContent = "Браузер не разрешил сохранение черновика. Данные доступны до закрытия или обновления страницы.";
  status.hidden = false;
}

function readSnapshot() {
  return {
    version: 1,
    fields: Object.fromEntries(Object.entries(savedFields).map(([key, field]) => [key, field.value])),
    items: Array.from(items.rows, (row) => Object.fromEntries(
      Array.from(row.querySelectorAll("input, select"), (field) => [field.dataset.field, field.value])
    )),
  };
}

function validSnapshot(draft) {
  return draft && draft.version === 1 && draft.fields && Array.isArray(draft.items) &&
    Object.keys(savedFields).every((key) => typeof draft.fields[key] === "string" ||
      (["status", "paid"].includes(key) && draft.fields[key] === undefined)) &&
    (draft.fields.status === undefined || estimateStatuses.includes(draft.fields.status)) &&
    ["₸", "₽", "$", "€"].includes(draft.fields.currency) &&
    draft.items.every((row) => row && ["name", "quantity", "unit", "price"].every((key) => typeof row[key] === "string") &&
      ["шт", "час", "услуга"].includes(row.unit));
}

function saveDraft() {
  if (!draftReady) return;
  const draft = { ...readSnapshot(), historyId: activeHistoryId };
  try {
    window.localStorage.setItem(draftKey, JSON.stringify(draft));
    document.querySelector("#storage-status").hidden = true;
  } catch {
    storageError();
  }
}

function restoreDraft() {
  let raw;
  try {
    raw = window.localStorage.getItem(draftKey);
  } catch {
    storageError();
    return false;
  }
  if (!raw) return false;
  try {
    const rawDraft = JSON.parse(raw);
    if (!validSnapshot(rawDraft)) return false;
    const draft = migrateSnapshot(rawDraft);
    lastPayment = null;
    activeHistoryId = typeof draft.historyId === "string" ? draft.historyId : null;
    for (const [key, field] of Object.entries(savedFields)) field.value = draft.fields[key];
    for (const row of draft.items) addItem(false, row);
    recalculate();
    return true;
  } catch {
    return false;
  }
}

function todayValue() {
  const today = new Date();
  return [today.getFullYear(), String(today.getMonth() + 1).padStart(2, "0"), String(today.getDate()).padStart(2, "0")].join("-");
}

function resetCopy() {
  copyRequest++;
  window.clearTimeout(copyTimer);
  document.querySelector("#copy-status").textContent = "";
  document.querySelector("#manual-copy").hidden = true;
  document.querySelector("#copy-text").value = "";
}

function newEstimate() {
  if (!window.confirm("Создать новую смету? Текущий черновик будет очищен.")) return;
  const current = savedFields.number.value.trim();
  const nextNumber = nextUniqueNumber(current);
  draftReady = false;
  activeHistoryId = null;
  for (const field of Object.values(savedFields)) field.value = "";
  savedFields.number.value = nextNumber;
  savedFields.date.value = todayValue();
  discountInput.value = "0";
  vatInput.value = "0";
  currencySelect.value = "₸";
  statusInput.value = "Черновик";
  paidInput.value = "0";
  lastPayment = null;
  items.replaceChildren();
  nextItemId = 0;
  resetCopy();
  addItem();
  draftReady = true;
  recalculate();
  saveDraft();
}

function buildMessage() {
  recalculate();
  const lines = [estimateHeading()];
  if (savedFields.sender.value.trim()) lines.push(`От кого: ${savedFields.sender.value.trim()}`);
  if (savedFields.recipient.value.trim()) lines.push(`Для кого: ${savedFields.recipient.value.trim()}`);
  lines.push("");
  for (const row of items.rows) {
    const name = row.querySelector('[data-field="name"]').value.trim();
    const quantity = row.querySelector('[data-field="quantity"]').value;
    const price = row.querySelector('[data-field="price"]').value;
    const unit = row.querySelector('[data-field="unit"]').value;
    if (!name && !quantity.trim() && !price.trim()) continue;
    lines.push(`• ${name || "Без названия"} — ${String(parseNumber(quantity)).replace(".", ",")} ${unit} × ${formatMoney(parseNumber(price))} = ${row.querySelector('[data-field="sum"]').textContent}`);
  }
  lines.push("", `Сумма: ${document.querySelector("#subtotal").textContent}`);
  if (!document.querySelector("#discount-row").hidden) {
    lines.push(`Скидка (${parseNumber(discountInput.value)} %): ${document.querySelector("#discount-amount").textContent}`);
    lines.push(`Сумма со скидкой: ${document.querySelector("#discounted-amount").textContent}`);
  }
  if (!document.querySelector("#vat-row").hidden) {
    lines.push(`НДС (${parseNumber(vatInput.value)} %): ${document.querySelector("#vat-amount").textContent}`);
  }
  lines.push(`Итого к оплате: ${totalOutput.textContent}`);
  if (!totalInWords.hidden) lines.push(totalInWords.textContent);
  if (savedFields.comment.value.trim()) lines.push("", savedFields.comment.value.trim());
  return lines.join("\n");
}

async function copyEstimate() {
  resetCopy();
  const request = copyRequest;
  const text = buildMessage();
  try {
    await navigator.clipboard.writeText(text);
    if (request !== copyRequest) return;
    document.querySelector("#copy-status").textContent = "Скопировано ✓";
    copyTimer = window.setTimeout(() => {
      document.querySelector("#copy-status").textContent = "";
    }, 2000);
  } catch {
    if (request !== copyRequest) return;
    document.querySelector("#manual-copy").hidden = false;
    const field = document.querySelector("#copy-text");
    field.value = text;
    field.focus();
    field.select();
  }
}

function backupNotice(message) {
  document.querySelector("#backup-status").textContent = message;
  document.querySelector("#import-status").textContent = message;
}

function validDate(value) {
  if (value === "") return true;
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function readSettings() {
  return { version: 1, statistics: { currency: statisticsCurrency.value, from: statisticsFrom.value, to: statisticsTo.value } };
}

function validSettings(settings) {
  return settings && settings.version === 1 && settings.statistics &&
    ["₸", "₽", "$", "€"].includes(settings.statistics.currency) &&
    validDate(settings.statistics.from) && validDate(settings.statistics.to);
}

function applySettings(settings) {
  statisticsCurrency.value = settings.statistics.currency;
  statisticsFrom.value = settings.statistics.from;
  statisticsTo.value = settings.statistics.to;
}

function loadSettings() {
  try {
    const raw = window.localStorage.getItem(settingsKey);
    if (!raw) return;
    const settings = JSON.parse(raw);
    if (validSettings(settings)) applySettings(settings);
    else backupNotice("Не удалось прочитать настройки. Данные смет и каталога не изменены.");
  } catch {
    backupNotice("Не удалось прочитать настройки из хранилища браузера.");
  }
}

function saveSettings() {
  try {
    window.localStorage.setItem(settingsKey, JSON.stringify(readSettings()));
  } catch {
    backupNotice("Браузер не разрешил сохранить настройки. Их можно включить в экспорт данных.");
  }
}

function cleanBackupSnapshot(snapshot) {
  if (!validSnapshot(snapshot) || !validDate(snapshot.fields.date)) throw new Error("Некорректные данные сметы в файле.");
  const normalized = migrateSnapshot(snapshot);
  return {
    version: 1,
    fields: Object.fromEntries(Object.keys(savedFields).map((key) => [key, normalized.fields[key]])),
    items: normalized.items.map((row) => ({ name: row.name, quantity: row.quantity, unit: row.unit, price: row.price })),
  };
}

function validateBackup(data) {
  if (!data || data.format !== "smeta-5-minutes-backup") throw new Error("Это не резервная копия приложения «Смета за 5 минут».");
  if (data.version !== 1) throw new Error("Эта версия резервной копии не поддерживается.");
  if (typeof data.exportedAt !== "string" || !Number.isFinite(Date.parse(data.exportedAt)) ||
      !Array.isArray(data.estimates) || !Array.isArray(data.catalog) || !validSettings(data.settings)) {
    throw new Error("В файле отсутствуют обязательные данные или настройки имеют неверный формат.");
  }
  const estimates = data.estimates.map((entry) => {
    if (!entry || typeof entry.id !== "string" || !entry.id.trim() || !Number.isSafeInteger(entry.updatedAt) || entry.updatedAt < 0) {
      throw new Error("Некорректный ID или дата изменения сметы в файле.");
    }
    return { id: entry.id, updatedAt: entry.updatedAt, snapshot: cleanBackupSnapshot(entry.snapshot) };
  });
  const products = data.catalog.map((item) => {
    if (!item || typeof item.id !== "string" || !item.id.trim() || typeof item.name !== "string" || !item.name.trim() ||
        typeof item.price !== "string" || !["шт", "час", "услуга"].includes(item.unit)) {
      throw new Error("Некорректные данные товара или услуги в файле.");
    }
    return { id: item.id, name: item.name, unit: item.unit, price: item.price };
  });
  if (new Set(estimates.map((entry) => entry.id)).size !== estimates.length ||
      new Set(products.map((item) => item.id)).size !== products.length) {
    throw new Error("В файле есть повторяющиеся ID смет или товаров.");
  }
  const draft = cleanBackupSnapshot(data.draft);
  if (data.draft.historyId !== null && typeof data.draft.historyId !== "string") throw new Error("Некорректная связь черновика с историей.");
  draft.historyId = estimates.some((entry) => entry.id === data.draft.historyId) ? data.draft.historyId : null;
  return {
    format: data.format, version: 1, exportedAt: data.exportedAt, estimates, catalog: products, draft,
    settings: { version: 1, statistics: { currency: data.settings.statistics.currency, from: data.settings.statistics.from, to: data.settings.statistics.to } },
  };
}

function createBackup() {
  recalculate();
  return validateBackup({
    format: "smeta-5-minutes-backup", version: 1, exportedAt: new Date().toISOString(),
    estimates: estimateHistory, catalog,
    draft: { ...readSnapshot(), historyId: activeHistoryId }, settings: readSettings(),
  });
}

function exportData() {
  let url;
  try {
    const backup = createBackup();
    const blob = new Blob([JSON.stringify(backup, null, 2)], { type: "application/json;charset=utf-8" });
    url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `smeta-backup-${todayValue()}.json`;
    document.body.append(link);
    link.click();
    link.remove();
    backupNotice(`Файл подготовлен к скачиванию. Смет: ${backup.estimates.length}, товаров и услуг: ${backup.catalog.length}.`);
  } catch {
    backupNotice("Не удалось подготовить резервную копию. Данные в браузере не изменены.");
  } finally {
    if (url) window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

const importStorageKeys = [historyKey, catalogKey, draftKey, settingsKey];

function recoverInterruptedImport() {
  try {
    const raw = window.localStorage.getItem(importRecoveryKey);
    if (raw === null) return true;
    const recovery = JSON.parse(raw);
    if (!recovery || recovery.version !== 1 || !recovery.previous ||
        !importStorageKeys.every((key) => recovery.previous[key] === null || typeof recovery.previous[key] === "string")) {
      backupNotice("Не удалось прочитать данные восстановления импорта. Текущие данные не изменены.");
      return false;
    }
    // Сначала освобождаем место; копия прежних значений остаётся в журнале до конца отката.
    for (const key of importStorageKeys) window.localStorage.removeItem(key);
    for (const key of importStorageKeys) {
      if (recovery.previous[key] !== null) window.localStorage.setItem(key, recovery.previous[key]);
    }
    window.localStorage.removeItem(importRecoveryKey);
    return true;
  } catch {
    backupNotice("Браузер не разрешил восстановить данные после прерванного импорта. Повторите открытие приложения, когда хранилище станет доступно.");
    return false;
  }
}

function writeImportedData(values) {
  if (!recoverInterruptedImport()) return false;
  try {
    const previous = Object.fromEntries(importStorageKeys.map((key) => [key, window.localStorage.getItem(key)]));
    window.localStorage.setItem(importRecoveryKey, JSON.stringify({ version: 1, previous }));
    for (const key of importStorageKeys) window.localStorage.setItem(key, values[key]);
    window.localStorage.removeItem(importRecoveryKey);
    return true;
  } catch {
    if (recoverInterruptedImport()) backupNotice("Импорт не выполнен: не удалось записать данные в браузере. Прежние данные сохранены. Возможно, закончилось место в хранилище.");
    return false;
  }
}

function mergeById(current, incoming) {
  const ids = new Set(current.map((entry) => entry.id));
  return [...current, ...incoming.filter((entry) => !ids.has(entry.id))];
}

function finishImport(mode) {
  const backup = pendingBackup;
  if (!backup) return;
  if (mode === "replace" && !window.confirm("Заменить все сохранённые сметы, каталог, настройки и текущий черновик данными из файла? Это действие перезапишет текущие данные.")) return;
  const nextHistory = mode === "merge" ? mergeById(estimateHistory, backup.estimates) : backup.estimates;
  const nextCatalog = mode === "merge" ? mergeById(catalog, backup.catalog) : backup.catalog;
  const nextDraft = mode === "merge" ? { ...readSnapshot(), historyId: activeHistoryId } : backup.draft;
  const settings = mode === "merge" ? readSettings() : backup.settings;
  const values = {
    [historyKey]: JSON.stringify({ version: 1, estimates: nextHistory }),
    [catalogKey]: JSON.stringify({ version: 1, items: nextCatalog }),
    [draftKey]: JSON.stringify(nextDraft),
    [settingsKey]: JSON.stringify(settings),
  };
  if (!writeImportedData(values)) return;
  estimateHistory = nextHistory;
  catalog = nextCatalog;
  if (mode === "replace") {
    // Данные уже записаны целиком. Восстанавливаем форму без повторной записи по одной строке.
    draftReady = false;
    lastPayment = null;
    activeHistoryId = nextDraft.historyId;
    for (const [key, field] of Object.entries(savedFields)) field.value = nextDraft.fields[key];
    items.replaceChildren();
    nextItemId = 0;
    resetCopy();
    for (const row of nextDraft.items) addItem(false, row);
    draftReady = true;
    recalculate();
    applySettings(settings);
  }
  cancelCatalogEdit();
  renderCatalog();
  renderHistory();
  renderStatistics();
  importDialog.close();
  backupNotice(`Импорт завершён: ${mode === "merge" ? "данные объединены" : "данные заменены"}. Всего смет: ${nextHistory.length}, товаров и услуг: ${nextCatalog.length}.`);
}

document.querySelector("#export-data").addEventListener("click", exportData);
document.querySelector("#import-data").addEventListener("click", () => importFile.click());
document.querySelector("#merge-data").addEventListener("click", () => finishImport("merge"));
document.querySelector("#replace-data").addEventListener("click", () => finishImport("replace"));
document.querySelector("#cancel-import").addEventListener("click", () => importDialog.close());
importDialog.addEventListener("close", () => { pendingBackup = null; });
importFile.addEventListener("change", async () => {
  const file = importFile.files[0];
  if (!file) return;
  const sequence = ++importSequence;
  pendingBackup = null;
  let contents;
  try {
    contents = await file.text();
  } catch {
    if (sequence === importSequence) backupNotice("Не удалось прочитать файл. Выберите доступный JSON-файл резервной копии.");
    importFile.value = "";
    return;
  }
  if (sequence !== importSequence) return;
  try {
    let data;
    try { data = JSON.parse(contents.replace(/^\uFEFF/, "")); }
    catch { throw new Error("Файл повреждён или не является корректным JSON. Текущие данные не изменены."); }
    pendingBackup = validateBackup(data);
    document.querySelector("#import-summary").textContent = `Найдено смет: ${pendingBackup.estimates.length}. Товаров и услуг: ${pendingBackup.catalog.length}. Также найдены текущий черновик и настройки.`;
    document.querySelector("#import-status").textContent = "";
    importDialog.showModal();
  } catch (error) {
    pendingBackup = null;
    backupNotice(error.message);
  } finally {
    importFile.value = "";
  }
});

function historyNotice(message) {
  document.querySelector("#history-status").textContent = message;
  document.querySelector("#history-save-status").textContent = message;
}

function loadHistory() {
  try {
    const raw = window.localStorage.getItem(historyKey);
    if (!raw) return;
    const data = JSON.parse(raw);
    if (!data || data.version !== 1 || !Array.isArray(data.estimates) ||
        !data.estimates.every((entry) => entry && typeof entry.id === "string" &&
          Number.isFinite(entry.updatedAt) && validSnapshot(entry.snapshot)) ||
        new Set(data.estimates.map((entry) => entry.id)).size !== data.estimates.length) {
      historyNotice("Не удалось прочитать историю смет. Текущий черновик доступен.");
      return;
    }
    estimateHistory = data.estimates.map((entry) => ({ ...entry, snapshot: migrateSnapshot(entry.snapshot) }));
  } catch {
    historyNotice("История недоступна в хранилище браузера. Текущий черновик доступен.");
  }
}

function storeHistory(nextHistory) {
  try {
    window.localStorage.setItem(historyKey, JSON.stringify({ version: 1, estimates: nextHistory }));
    estimateHistory = nextHistory;
    renderStatistics();
    return true;
  } catch {
    historyNotice("Не удалось сохранить историю в браузере. Текущая смета не заменена.");
    return false;
  }
}

function calculateStatistics(entries, currency, from, to) {
  const counts = Object.fromEntries(estimateStatuses.map((status) => [status, 0]));
  const result = { count: 0, total: 0, approved: 0, paid: 0, remaining: 0, counts };
  if (from && to && from > to) return result;
  for (const { snapshot } of entries) {
    const { fields } = snapshot;
    if (fields.currency !== currency || (from && (!fields.date || fields.date < from)) ||
        (to && (!fields.date || fields.date > to))) continue;
    const total = snapshotTotal(snapshot);
    const payment = paymentAmounts(total, fields.paid);
    result.count++;
    result.total += total;
    result.paid += payment.paid;
    if (fields.status === "Согласована") result.approved += total;
    if (!["Отклонена", "Отменена"].includes(fields.status)) result.remaining += payment.remaining;
    counts[fields.status] = (counts[fields.status] || 0) + 1;
  }
  for (const key of ["total", "approved", "paid", "remaining"]) result[key] = roundAmount(result[key]);
  return result;
}

function renderStatistics() {
  const currency = statisticsCurrency.value;
  const from = statisticsFrom.value;
  const to = statisticsTo.value;
  const data = calculateStatistics(estimateHistory, currency, from, to);
  document.querySelector("#statistics-count").textContent = String(data.count);
  for (const key of ["total", "approved", "paid", "remaining"]) {
    document.querySelector(`#statistics-${key}`).textContent = formatMoney(data[key], currency);
  }
  document.querySelector("#statistics-message").textContent = from && to && from > to
    ? "Дата начала периода должна быть не позже даты окончания. Исправьте даты."
    : estimateHistory.length === 0
      ? "Пока нет сохранённых смет. Нажмите «Сохранить в историю», чтобы увидеть статистику."
      : data.count === 0
        ? "За выбранный период в этой валюте смет нет. Попробуйте изменить фильтры."
        : `Найдено смет: ${data.count}. Валюта: ${currency}.`;
  const chart = document.querySelector("#statistics-chart");
  const template = document.querySelector("#statistics-status-template");
  chart.replaceChildren();
  const percentFormatter = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 1 });
  for (const [status, count] of Object.entries(data.counts)) {
    const entry = template.content.firstElementChild.cloneNode(true);
    const percent = data.count ? count / data.count * 100 : 0;
    entry.querySelector("[data-statistics-status]").textContent = status;
    entry.querySelector("[data-statistics-count]").textContent = `${count} (${percentFormatter.format(percent)} %)`;
    const bar = entry.querySelector("[data-statistics-bar]");
    bar.dataset.status = status;
    bar.style.width = `${percent}%`;
    chart.append(entry);
  }
}

for (const filter of [statisticsFrom, statisticsTo, statisticsCurrency]) {
  filter.addEventListener("input", renderStatistics);
  filter.addEventListener("change", renderStatistics);
  filter.addEventListener("change", saveSettings);
}

function nextUniqueNumber(sourceNumber) {
  const used = new Set(estimateHistory.map((entry) => entry.snapshot.fields.number.trim()));
  used.add(savedFields.number.value.trim());
  const match = sourceNumber.trim().match(/^(.*?)(\d+)$/);
  const prefix = match ? match[1] : "";
  const width = match ? match[2].length : 1;
  let value = match ? BigInt(match[2]) + 1n : 1n;
  let candidate;
  do {
    candidate = prefix + value.toString().padStart(width, "0");
    value++;
  } while (used.has(candidate));
  return candidate;
}

function historyEntry(snapshot, id = null) {
  return {
    id: id || `${Date.now()}-${Math.random().toString(36).slice(2)}`,
    updatedAt: Math.max(Date.now(), ...estimateHistory.map((entry) => entry.updatedAt + 1)),
    snapshot,
  };
}

function saveCurrentHistory() {
  recalculate();
  const snapshot = readSnapshot();
  if (!snapshot.fields.number.trim()) snapshot.fields.number = nextUniqueNumber("0");
  const existing = estimateHistory.find((entry) => entry.id === activeHistoryId);
  const entry = historyEntry(snapshot, existing ? existing.id : null);
  const nextHistory = existing
    ? estimateHistory.map((item) => item.id === entry.id ? entry : item)
    : [...estimateHistory, entry];
  if (!storeHistory(nextHistory)) return false;
  savedFields.number.value = snapshot.fields.number;
  activeHistoryId = entry.id;
  saveDraft();
  historyNotice(`Смета № ${snapshot.fields.number} сохранена в историю.`);
  if (historyDialog.open) renderHistory();
  return true;
}

function snapshotKey(snapshot) {
  return JSON.stringify([
    Object.keys(savedFields).map((key) => snapshot.fields[key]),
    snapshot.items.map((row) => [row.name, row.quantity, row.unit, row.price]),
  ]);
}

function hasUnsavedChanges() {
  const current = readSnapshot();
  const saved = estimateHistory.find((entry) => entry.id === activeHistoryId);
  if (saved) return snapshotKey(current) !== snapshotKey(saved.snapshot);
  const f = current.fields;
  return Boolean(f.sender || f.recipient || f.number || f.comment || f.discount !== "0" ||
    f.vat !== "0" || f.currency !== "₸" || f.date !== todayValue() || f.status !== "Черновик" || parseNumber(f.paid) !== 0 ||
    current.items.some((row) => row.name || row.quantity || row.price || row.unit !== "шт"));
}

function requestDraftReplacement(action) {
  if (!hasUnsavedChanges()) {
    action();
    return;
  }
  pendingReplacement = action;
  document.querySelector("#unsaved-status").textContent = "";
  unsavedDialog.showModal();
}

function applyHistorySnapshot(snapshot, id) {
  draftReady = false;
  lastPayment = null;
  activeHistoryId = id;
  for (const [key, field] of Object.entries(savedFields)) field.value = snapshot.fields[key];
  items.replaceChildren();
  nextItemId = 0;
  resetCopy();
  for (const row of snapshot.items) addItem(false, row);
  recalculate();
  draftReady = true;
  recalculate();
  saveDraft();
  historyDialog.close();
  savedFields.recipient.focus();
}

function renderHistory() {
  const query = historySearch.value.trim().toLocaleLowerCase("ru");
  const found = estimateHistory.filter(({ snapshot }) =>
    snapshot.fields.number.toLocaleLowerCase("ru").includes(query) ||
    snapshot.fields.recipient.toLocaleLowerCase("ru").includes(query)
  ).sort((a, b) => b.updatedAt - a.updatedAt);
  historyList.replaceChildren();
  const empty = document.querySelector("#history-empty");
  empty.hidden = found.length > 0;
  empty.textContent = estimateHistory.length === 0
    ? "Здесь пока нет смет. Заполните смету и нажмите «Сохранить в историю»."
    : "Сметы не найдены. Попробуйте другой номер или название клиента.";
  for (const entry of found) {
    const { fields } = entry.snapshot;
    const card = document.querySelector("#history-entry-template").content.firstElementChild.cloneNode(true);
    const title = `Смета № ${fields.number || "—"} от ${fields.date ? fields.date.split("-").reverse().join(".") : "—"}`;
    const total = snapshotTotal(entry.snapshot);
    card.querySelector("[data-history-title]").textContent = title;
    card.querySelector("[data-history-client]").textContent = `Клиент: ${fields.recipient || "Не указан"}`;
    card.querySelector("[data-history-total]").textContent = `Итого к оплате: ${formatMoney(total, fields.currency)}`;
    const badge = card.querySelector("[data-history-status]");
    badge.textContent = fields.status;
    badge.dataset.status = fields.status;
    card.dataset.status = fields.status;
    for (const button of card.querySelectorAll("button")) {
      button.dataset.historyId = entry.id;
      button.setAttribute("aria-label", `${button.textContent}: ${title}, ${fields.recipient || "клиент не указан"}`);
    }
    historyList.append(card);
  }
}

document.querySelector("#save-history").addEventListener("click", saveCurrentHistory);
document.querySelector("#open-history").addEventListener("click", () => {
  historySearch.value = "";
  renderHistory();
  historyDialog.showModal();
  historySearch.focus();
});
document.querySelector("#close-history").addEventListener("click", () => historyDialog.close());
historySearch.addEventListener("input", renderHistory);
document.querySelector("#cancel-replace").addEventListener("click", () => unsavedDialog.close());
unsavedDialog.addEventListener("close", () => { pendingReplacement = null; });
document.querySelector("#save-and-continue").addEventListener("click", () => {
  const action = pendingReplacement;
  if (!action) return;
  if (!saveCurrentHistory()) {
    document.querySelector("#unsaved-status").textContent = "Не удалось сохранить смету. Переход отменён. Закройте это окно, чтобы продолжить работу с черновиком.";
    return;
  }
  pendingReplacement = null;
  unsavedDialog.close();
  action();
});
historyList.addEventListener("click", (event) => {
  const button = event.target.closest("[data-history-action]");
  if (!button) return;
  const id = button.dataset.historyId;
  const entry = estimateHistory.find((item) => item.id === id);
  if (!entry) return;
  const action = button.dataset.historyAction;
  if (action === "delete") {
    if (!window.confirm(`Удалить смету № ${entry.snapshot.fields.number} из истории?`)) return;
    if (!storeHistory(estimateHistory.filter((item) => item.id !== id))) return;
    if (activeHistoryId === id) {
      activeHistoryId = null;
      saveDraft();
    }
    renderHistory();
    historyNotice("Смета удалена из истории. Текущий черновик сохранён.");
    historySearch.focus();
    return;
  }
  if (action !== "open" && action !== "copy") return;
  requestDraftReplacement(() => {
    const source = estimateHistory.find((item) => item.id === id);
    if (!source) return;
    if (action === "open") {
      applyHistorySnapshot(source.snapshot, id);
    } else {
      const snapshot = JSON.parse(JSON.stringify(source.snapshot));
      snapshot.fields.number = nextUniqueNumber(snapshot.fields.number);
      const copy = historyEntry(snapshot);
      if (!storeHistory([...estimateHistory, copy])) return;
      applyHistorySnapshot(snapshot, copy.id);
      historyNotice(`Создана копия: смета № ${snapshot.fields.number}.`);
    }
  });
});

function catalogNotice(message) {
  document.querySelector("#catalog-status").textContent = message;
  document.querySelector("#catalog-save-status").textContent = message;
}

function loadCatalog() {
  try {
    const raw = window.localStorage.getItem(catalogKey);
    if (!raw) return;
    const data = JSON.parse(raw);
    if (!data || data.version !== 1 || !Array.isArray(data.items) ||
        !data.items.every((item) => item && typeof item.id === "string" &&
          typeof item.name === "string" && item.name.trim() && typeof item.price === "string" &&
          ["шт", "час", "услуга"].includes(item.unit)) ||
        new Set(data.items.map((item) => item.id)).size !== data.items.length) {
      catalogNotice("Не удалось прочитать каталог. Смета доступна для работы.");
      return;
    }
    catalog = data.items;
  } catch {
    catalogNotice("Каталог недоступен в хранилище браузера. Смета доступна для работы.");
  }
}

function storeCatalog(nextCatalog) {
  try {
    window.localStorage.setItem(catalogKey, JSON.stringify({ version: 1, items: nextCatalog }));
    catalog = nextCatalog;
    return true;
  } catch {
    catalogNotice("Не удалось сохранить каталог в браузере. Изменения каталога не сохранены.");
    return false;
  }
}

function renderCatalog() {
  const query = catalogSearch.value.trim().toLocaleLowerCase("ru");
  const found = catalog.filter((item) => item.name.toLocaleLowerCase("ru").includes(query));
  catalogList.replaceChildren();
  const empty = document.querySelector("#catalog-empty");
  empty.hidden = found.length > 0;
  empty.textContent = catalog.length === 0
    ? "Каталог пока пуст. Заполните наименование, единицу и цену позиции сметы и нажмите «Сохранить в каталог»."
    : "Ничего не найдено. Попробуйте другое название.";
  const entryTemplate = document.querySelector("#catalog-entry-template");
  for (const item of found) {
    const entry = entryTemplate.content.firstElementChild.cloneNode(true);
    entry.querySelector("[data-catalog-name]").textContent = item.name;
    entry.querySelector("[data-catalog-details]").textContent = `${formatMoney(parseNumber(item.price))} / ${item.unit}`;
    for (const button of entry.querySelectorAll("button")) {
      button.dataset.catalogId = item.id;
      button.setAttribute("aria-label", `${button.textContent}: ${item.name}`);
    }
    catalogList.append(entry);
  }
}

function saveRowToCatalog(row) {
  const nameField = row.querySelector('[data-field="name"]');
  const name = nameField.value.trim();
  if (!name) {
    catalogNotice("Укажите наименование позиции, чтобы сохранить её в каталог.");
    nameField.focus();
    return;
  }
  const item = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
    name,
    unit: row.querySelector('[data-field="unit"]').value,
    price: String(parseNumber(row.querySelector('[data-field="price"]').value)),
  };
  if (storeCatalog([...catalog, item])) catalogNotice(`«${name}» сохранено в каталог.`);
}

function cancelCatalogEdit() {
  catalogEditor.hidden = true;
  editingCatalogId = null;
}

document.querySelector("#open-catalog").addEventListener("click", () => {
  cancelCatalogEdit();
  catalogSearch.value = "";
  renderCatalog();
  catalogDialog.showModal();
  catalogSearch.focus();
});
document.querySelector("#close-catalog").addEventListener("click", () => catalogDialog.close());
catalogSearch.addEventListener("input", renderCatalog);
document.querySelector("#cancel-catalog-edit").addEventListener("click", () => {
  cancelCatalogEdit();
  catalogSearch.focus();
});
catalogEditor.addEventListener("submit", (event) => {
  event.preventDefault();
  const nameField = document.querySelector("#catalog-name");
  const name = nameField.value.trim();
  if (!name) {
    catalogNotice("Укажите наименование товара или услуги.");
    nameField.focus();
    return;
  }
  if (!catalog.some((item) => item.id === editingCatalogId)) return;
  const nextCatalog = catalog.map((item) => item.id === editingCatalogId ? {
    ...item,
    name,
    unit: document.querySelector("#catalog-unit").value,
    price: String(parseNumber(document.querySelector("#catalog-price").value)),
  } : item);
  if (!storeCatalog(nextCatalog)) return;
  cancelCatalogEdit();
  renderCatalog();
  catalogNotice("Изменения сохранены в каталог.");
  catalogSearch.focus();
});
catalogList.addEventListener("click", (event) => {
  const button = event.target.closest("[data-catalog-action]");
  if (!button) return;
  const item = catalog.find((entry) => entry.id === button.dataset.catalogId);
  if (!item) return;
  if (button.dataset.catalogAction === "add") {
    addItem(false, { name: item.name, quantity: "1", unit: item.unit, price: item.price });
    catalogNotice(`«${item.name}» добавлено в смету. Итого: ${totalOutput.textContent}`);
  } else if (button.dataset.catalogAction === "edit") {
    editingCatalogId = item.id;
    catalogEditor.hidden = false;
    document.querySelector("#catalog-name").value = item.name;
    document.querySelector("#catalog-unit").value = item.unit;
    document.querySelector("#catalog-price").value = item.price;
    document.querySelector("#catalog-name").focus();
  } else if (button.dataset.catalogAction === "delete") {
    if (!storeCatalog(catalog.filter((entry) => entry.id !== item.id))) return;
    if (editingCatalogId === item.id) cancelCatalogEdit();
    renderCatalog();
    catalogNotice(`«${item.name}» удалено из каталога.`);
    catalogSearch.focus();
  }
});

document.querySelector("#new-estimate").addEventListener("click", () => requestDraftReplacement(newEstimate));
document.querySelector("#copy-estimate").addEventListener("click", copyEstimate);
function handleEstimateChange(event) {
  if (!event.target.matches("input, select, textarea") || event.target.id === "copy-text") return;
  const paymentChanged = event.target === paidInput || event.target === statusInput;
  if (paymentChanged) recalculate();
  saveDraft();
  // Запись оплаты для открытой сохранённой сметы сразу обновляет её историю.
  if (paymentChanged && estimateHistory.some((entry) => entry.id === activeHistoryId) && hasUnsavedChanges()) {
    saveCurrentHistory();
  }
}
estimate.addEventListener("input", handleEstimateChange);
estimate.addEventListener("change", handleEstimateChange);

printButton.addEventListener("click", () => {
  preparePrint();
  window.print();
});
window.addEventListener("beforeprint", preparePrint);

addButton.addEventListener("click", () => addItem());
discountInput.addEventListener("input", recalculate);
vatInput.addEventListener("input", recalculate);
currencySelect.addEventListener("change", recalculate);
currencySelect.addEventListener("change", () => {
  if (catalogDialog.open) renderCatalog();
});
items.addEventListener("input", recalculate);
items.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.isComposing && !event.repeat &&
      event.target.matches("input") && event.target.closest("tr") === items.lastElementChild) {
    event.preventDefault();
    addItem();
  }
});
items.addEventListener("click", (event) => {
  const saveButton = event.target.closest(".save-to-catalog");
  if (saveButton) {
    saveRowToCatalog(saveButton.closest("tr"));
    return;
  }
  const button = event.target.closest(".delete-button");
  if (!button) return;
  const row = button.closest("tr");
  const focusRow = row.nextElementSibling || row.previousElementSibling;
  row.remove();
  recalculate();
  saveDraft();
  if (focusRow) focusRow.querySelector('[data-field="name"]').focus();
  else addButton.focus();
});

recoverInterruptedImport();
if (!restoreDraft()) {
  savedFields.date.value = todayValue();
  addItem(false);
}
draftReady = true;
recalculate();
loadCatalog();
loadHistory();
loadSettings();
renderStatistics();
