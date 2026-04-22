/* eslint-disable no-use-before-define */
import { uid } from "./logic/id.js";
import { buildExpenseInsights } from "./logic/expenseAnalysis.js";
import { createRecurringFromEntry, applyRecurringEntries as applyRecurringRules } from "./logic/recurring.js";

const DEFAULT_CATEGORIES = ["Еда", "Транспорт", "Жильё", "Здоровье", "Образование", "Развлечения", "Покупки", "Другое"];
const APP_NAME = "Мой Бюджет";
const DEFAULT_CURRENCY = "RUB";
const DEFAULT_SYNC_SERVER_URL = "http://localhost:3000";
const CURRENCY_OPTIONS = [{ code: "RUB", label: "₽ (RUB)" }, { code: "USD", label: "$ (USD)" }, { code: "EUR", label: "€ (EUR)" }];
const ROUTES = ["dashboard", "add", "history", "profile", "login"];
const ENTRY_TEMPLATES = [
  { title: "Зарплата", type: "income", category: "Другое" },
  { title: "Аренда", type: "expense", category: "Жильё" },
  { title: "Продукты", type: "expense", category: "Еда" },
  { title: "Транспорт", type: "expense", category: "Транспорт" },
  { title: "Подписка", type: "expense", category: "Развлечения" },
];
const LS = {
  session: "expenses_session_v1",
  dataByUser: (u) => `expenses_data_${u}_v1`,
  syncServerUrlByUser: (u) => `expenses_sync_server_url_${u}_v1`,
  autoSyncOnLoginByUser: (u) => `expenses_auto_sync_${u}_v1`,
  themeByUser: (u) => `expenses_theme_${u}_v1`,
  balanceScopeByUser: (u) => `expenses_balance_scope_${u}_v1`,
  chartRangeByUser: (u) => `expenses_chart_range_${u}_v1`,
  historyQuickRangeByUser: (u) => `expenses_history_quick_range_${u}_v1`,
};
const LOCAL_AUTH = { usersKey: "expenses_local_users_v1" };

let chartInstance = null;
let pieInstance = null;
let compareInstance = null;
let lastDeletedEntryState = null;

function safeJsonParse(v, fallback) { try { return JSON.parse(v); } catch { return fallback; } }
function nowIso() { return new Date().toISOString(); }
function normalizeText(v) { return String(v || "").trim(); }
function uniq(arr) { return Array.from(new Set(arr)); }
function hashString(str) {
  let h = 0;
  for (let i = 0; i < String(str || "").length; i++) h = (h << 5) - h + String(str).charCodeAt(i);
  return Math.abs(h);
}
function getCategoryColor(category) {
  // Stable color per category name for consistent UI accents.
  const palette = ["#4f46e5", "#16a34a", "#dc2626", "#eab308", "#0891b2", "#9333ea", "#f97316", "#0ea5e9"];
  return palette[hashString(category) % palette.length];
}
function getMonthKey(iso) { return iso.slice(0, 7); }
function isoToDateInputValue(iso) { const d = new Date(iso); return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`; }
function dateInputValueToIso(v) { return new Date(v + "T12:00:00.000Z").toISOString(); }
function isValidDateInput(v) { return /^\d{4}-\d{2}-\d{2}$/.test(String(v || "")) && !Number.isNaN(new Date(v + "T12:00:00.000Z").getTime()); }
function formatMoney(a, c) { try { return new Intl.NumberFormat(undefined, { style: "currency", currency: c, maximumFractionDigits: 2 }).format(Number(a) || 0); } catch { return `${(Number(a) || 0).toFixed(2)} ${c}`; } }
function show(el) { el.classList.add("active"); }
function hide(el) { el.classList.remove("active"); }
function setText(id, t) { const el = document.getElementById(id); if (el) el.textContent = String(t); }
function removeEntryWithAnimation(targetEl, userId, entryId) {
  if (!targetEl) return;
  targetEl.classList.add("isRemoving");
  setTimeout(() => {
    const d = loadUserData(userId);
    const removed = d.entries.find((x) => x.id === entryId);
    d.entries = d.entries.filter((x) => x.id !== entryId);
    saveUserData(userId, d);
    renderAllViews(userId);
    if (removed) {
      lastDeletedEntryState = { userId, entry: removed };
      toast("Операция удалена.", false, {
        label: "Отменить",
        onClick: () => {
          const cur = loadUserData(userId);
          if (!cur.entries.some((x) => x.id === removed.id)) {
            cur.entries.unshift(removed);
            saveUserData(userId, cur);
            renderAllViews(userId);
            toast("Операция восстановлена.");
          }
        },
      });
    }
  }, 180);
}
function getCurrentMonthKey() { return getMonthKey(nowIso()); }
function getCategoryMonthSpend(userData, category) {
  const monthEntries = filterEntriesForBalanceScope(userData.entries || [], "month");
  return monthEntries.filter((e) => e.type === "expense" && e.category === category).reduce((s, e) => s + Number(e.amount || 0), 0);
}
function sortEntries(entries, sortKey) {
  const list = [...entries];
  if (sortKey === "date_asc") return list.sort((a, b) => new Date(a.date) - new Date(b.date));
  if (sortKey === "amount_desc") return list.sort((a, b) => Number(b.amount || 0) - Number(a.amount || 0));
  if (sortKey === "amount_asc") return list.sort((a, b) => Number(a.amount || 0) - Number(b.amount || 0));
  return list.sort((a, b) => new Date(b.date) - new Date(a.date));
}
function downloadText(filename, content) {
  const blob = new Blob([content], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
function suggestCategoryByTitle(title, categories) {
  const t = normalizeText(title).toLowerCase();
  if (!t) return "";
  const rules = [
    { re: /(продукт|еда|кафе|ресторан|coffee|кофе)/, category: "Еда" },
    { re: /(такси|метро|транспорт|бензин|топливо)/, category: "Транспорт" },
    { re: /(аренд|квартир|жкх|коммун|ипотек)/, category: "Жильё" },
    { re: /(аптек|врач|мед|здоров)/, category: "Здоровье" },
    { re: /(курс|обуч|книг|школ)/, category: "Образование" },
    { re: /(кино|игр|подписк|netflix|spotify)/, category: "Развлечения" },
    { re: /(одежд|магазин|покупк|маркет)/, category: "Покупки" },
  ];
  const hit = rules.find((r) => r.re.test(t));
  if (!hit) return "";
  return categories.includes(hit.category) ? hit.category : "";
}
function checkCategoryLimitAlerts(userId, userData, currency) {
  const key = `expenses_limit_alerts_${userId}_${getCurrentMonthKey()}`;
  const shown = safeJsonParse(localStorage.getItem(key), {}) || {};
  const limits = userData.categoryLimits || {};
  let updated = false;
  Object.entries(limits).forEach(([cat, lim]) => {
    const limit = Number(lim || 0);
    if (limit <= 0) return;
    const spent = getCategoryMonthSpend(userData, cat);
    const pct = (spent / limit) * 100;
    if (pct >= 100 && !shown[`${cat}_100`]) {
      toast(`Лимит категории "${cat}" превышен: ${formatMoney(spent, currency)} из ${formatMoney(limit, currency)}.`, true);
      shown[`${cat}_100`] = true;
      updated = true;
    } else if (pct >= 80 && !shown[`${cat}_80`]) {
      toast(`Категория "${cat}" достигла 80% лимита (${formatMoney(spent, currency)} из ${formatMoney(limit, currency)}).`);
      shown[`${cat}_80`] = true;
      updated = true;
    }
  });
  if (updated) localStorage.setItem(key, JSON.stringify(shown));
}
function getCurrentRoute() {
  const hash = window.location.hash || "#/dashboard";
  const route = hash.startsWith("#/") ? hash.slice(2) : hash.replace("#", "");
  if (route === "savings" || route === "debts") {
    if (hash === "#/savings" || hash === "#/debts") history.replaceState(null, "", "#/dashboard");
    return "dashboard";
  }
  return ROUTES.includes(route) ? route : "dashboard";
}
function setRoute(route) { window.location.hash = `#/${route}`; }
function toast(text, isError = false, action = null) {
  const el = document.getElementById("toast");
  if (!el) return;
  el.innerHTML = "";
  const txt = document.createElement("span");
  txt.textContent = text;
  el.appendChild(txt);
  if (action?.label && typeof action.onClick === "function") {
    const btn = document.createElement("button");
    btn.className = "toastAction";
    btn.type = "button";
    btn.textContent = action.label;
    btn.onclick = () => { action.onClick(); el.classList.remove("show"); };
    el.appendChild(btn);
  }
  el.style.background = isError ? "rgba(239,68,68,.95)" : "rgba(15,23,42,.92)";
  el.classList.add("show");
  clearTimeout(toast._t);
  toast._t = setTimeout(() => el.classList.remove("show"), action ? 5000 : 3200);
}

function loadSession() { return safeJsonParse(localStorage.getItem(LS.session), null); }
function saveSession(s) { localStorage.setItem(LS.session, JSON.stringify(s)); }
function clearSession() { localStorage.removeItem(LS.session); }
function getDefaultProfile() { return { currency: DEFAULT_CURRENCY, syncServerUrl: DEFAULT_SYNC_SERVER_URL, autoSyncOnLogin: false, theme: "light" }; }
function getDefaultUserData() { return { entries: [], customCategories: [], recurringRules: [], budgetLimits: {}, categoryLimits: {}, profile: getDefaultProfile() }; }

function loadUserData(userId) {
  const parsed = safeJsonParse(localStorage.getItem(LS.dataByUser(userId)), null);
  if (!parsed) return getDefaultUserData();
  return {
    entries: Array.isArray(parsed.entries) ? parsed.entries : [],
    customCategories: Array.isArray(parsed.customCategories) ? parsed.customCategories : [],
    recurringRules: Array.isArray(parsed.recurringRules) ? parsed.recurringRules : [],
    budgetLimits: parsed.budgetLimits && typeof parsed.budgetLimits === "object" ? parsed.budgetLimits : {},
    categoryLimits: parsed.categoryLimits && typeof parsed.categoryLimits === "object" ? parsed.categoryLimits : {},
    profile: { ...getDefaultProfile(), ...(parsed.profile || {}) },
  };
}
function saveUserData(userId, data) {
  const payload = { ...data };
  delete payload.savingsGoals;
  delete payload.savingsPots;
  delete payload.debts;
  localStorage.setItem(LS.dataByUser(userId), JSON.stringify(payload));
}
function getAllCategories(userData) { return uniq([...DEFAULT_CATEGORIES, ...(userData.customCategories || []).map(normalizeText).filter(Boolean)]); }

function getFilteredEntries(entries, { from, to, category, type, search }) {
  const fromTs = from ? new Date(from + "T00:00:00.000Z").getTime() : null;
  const toTs = to ? new Date(to + "T23:59:59.999Z").getTime() : null;
  const q = normalizeText(search).toLowerCase();
  return (entries || []).filter((e) => {
    const ts = new Date(e.date).getTime();
    if (fromTs !== null && ts < fromTs) return false;
    if (toTs !== null && ts > toTs) return false;
    if (type && e.type !== type) return false;
    if (category && category !== "all" && e.category !== category) return false;
    if (q && !(String(e.title || "").toLowerCase().includes(q) || String(e.category || "").toLowerCase().includes(q))) return false;
    return true;
  }).sort((a, b) => new Date(b.date) - new Date(a.date));
}
function computeTotals(entries) {
  let income = 0;
  let expense = 0;
  for (const e of entries || []) {
    if (e.type === "income") income += Number(e.amount) || 0;
    else expense += Number(e.amount) || 0;
  }
  return { income, expense, balance: income - expense };
}

function filterEntriesForBalanceScope(entries, scope) {
  const now = new Date();
  const list = entries || [];
  if (scope === "all") return list;
  if (scope === "day") return list.filter((e) => isoToDateInputValue(e.date) === isoToDateInputValue(now.toISOString()));
  if (scope === "halfyear") {
    const start = new Date(now.getFullYear(), now.getMonth() - 5, 1).getTime();
    return list.filter((e) => new Date(e.date).getTime() >= start);
  }
  if (scope === "year") return list.filter((e) => new Date(e.date).getFullYear() === now.getFullYear());
  return list.filter((e) => { const d = new Date(e.date); return d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth(); });
}
function scopeHint(scope) { if (scope === "day") return "Сегодня"; if (scope === "halfyear") return "Последние 6 месяцев"; if (scope === "year") return "Текущий год"; if (scope === "all") return "Все время"; return "Текущий месяц"; }
function getMonthKeys(range) {
  const now = new Date(); const cur = new Date(Date.UTC(now.getFullYear(), now.getMonth(), 1)); const add = (d, n) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n, 1));
  if (range === "all") return [];
  const count = Number(range) > 0 ? Number(range) : 12; const out = [];
  for (let i = count - 1; i >= 0; i--) { const d = add(cur, -i); out.push(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`); }
  return out;
}
function computeMonthSeries(entries, keys) {
  const inc = new Map(); const exp = new Map(); keys.forEach((k) => { inc.set(k, 0); exp.set(k, 0); });
  for (const e of entries || []) { const m = getMonthKey(e.date); if (!inc.has(m)) continue; if (e.type === "income") inc.set(m, inc.get(m) + Number(e.amount || 0)); else exp.set(m, exp.get(m) + Number(e.amount || 0)); }
  return { income: keys.map((k) => inc.get(k) || 0), expense: keys.map((k) => exp.get(k) || 0) };
}

function getPeriodKey(scope, date = new Date()) {
  if (scope === "day") return isoToDateInputValue(date.toISOString());
  if (scope === "month") return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
  if (scope === "halfyear") { const half = date.getMonth() < 6 ? 1 : 2; return `${date.getFullYear()}-H${half}`; }
  if (scope === "year") return String(date.getFullYear());
  return "all";
}
function getBudgetLimit(userData, scope) { return Number(userData.budgetLimits?.[scope]?.[getPeriodKey(scope)]) || Number(userData.budgetLimits?.[scope]?.default) || 0; }
function setBudgetLimit(userData, scope, value) { userData.budgetLimits[scope] ||= {}; userData.budgetLimits[scope][getPeriodKey(scope)] = Number(value) || 0; }

function applyTheme(userData, userId) {
  const t = userData.profile.theme || localStorage.getItem(LS.themeByUser(userId)) || "light";
  document.body.dataset.theme = t;
  localStorage.setItem(LS.themeByUser(userId), t);
  const btn = document.getElementById("themeToggleBtn");
  if (btn) btn.textContent = t === "dark" ? "Светлая тема" : "Тёмная тема";
}

function renderBudgetProgress(userData, scope, expense, currency) {
  const limit = getBudgetLimit(userData, scope);
  const fill = document.getElementById("budgetProgressFill");
  const hint = document.getElementById("budgetHint");
  const warn = document.getElementById("budgetWarn");
  if (!fill || !hint || !warn) return;
  if (!limit || limit <= 0) { fill.style.width = "0%"; fill.style.background = "transparent"; hint.textContent = "Лимит не задан."; warn.textContent = ""; return; }
  const pct = (expense / limit) * 100; const vis = Math.min(pct, 100);
  fill.style.width = `${Math.max(0, vis)}%`;
  fill.style.background = pct > 100 ? "#dc2626" : pct >= 70 ? "#eab308" : "#16a34a";
  hint.textContent = `Лимит: ${formatMoney(limit, currency)} | Расход: ${formatMoney(expense, currency)} (${Math.round(pct)}%)`;
  warn.textContent = pct > 100 ? "Внимание: лимит превышен." : "";
}
function renderInsights(userData, scope, currency) {
  const wrap = document.getElementById("insightsList");
  const ach = document.getElementById("achievementsList");
  if (!wrap || !ach) return;
  const { lines, achievement } = buildExpenseInsights(userData, {
    scope,
    currency,
    formatMoney,
    computeTotals,
    filterEntriesForBalanceScope,
  });
  wrap.innerHTML = lines.map((x) => `<div class="insightItem">${x}</div>`).join("");
  ach.innerHTML = `<div class="insightItem">${achievement}</div>`;
}

function renderDashboard(userData, currency) {
  const scope = document.getElementById("balanceScope")?.value || "month";
  const scopeEl = document.getElementById("balanceScope");
  const rangeEl = document.getElementById("chartRange");
  if (scopeEl) scopeEl.classList.add("activeControl");
  if (rangeEl) rangeEl.classList.add("activeControl");
  const entriesScope = filterEntriesForBalanceScope(userData.entries || [], scope);
  const { income, expense, balance } = computeTotals(entriesScope);
  setText("balanceTotal", formatMoney(balance, currency));
  setText("incomeTotal", formatMoney(income, currency));
  setText("expenseTotal", formatMoney(expense, currency));
  setText("balancePeriodHint", scopeHint(scope));
  renderBudgetProgress(userData, scope, expense, currency);

  const range = document.getElementById("chartRange")?.value || "12";
  let monthKeys = getMonthKeys(range);
  if (range === "all") monthKeys = uniq((userData.entries || []).map((e) => getMonthKey(e.date))).sort().slice(-48);
  if (!monthKeys.length) monthKeys = getMonthKeys("12");
  const labels = monthKeys.map((m) => { const [y, mm] = m.split("-"); return new Date(Number(y), Number(mm) - 1, 1).toLocaleString("ru", { month: "short", year: "2-digit" }); });
  const series = computeMonthSeries(userData.entries || [], monthKeys);

  if (chartInstance) chartInstance.destroy();
  chartInstance = new Chart(document.getElementById("chart"), { type: "line", data: { labels, datasets: [{ label: "Доход", data: series.income, borderColor: "#16a34a", backgroundColor: "rgba(22,163,74,.2)", tension: .3 }, { label: "Расход", data: series.expense, borderColor: "#dc2626", backgroundColor: "rgba(220,38,38,.2)", tension: .3 }] }, options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { position: "bottom" } } } });

  const catMap = new Map(); for (const e of (userData.entries || []).filter((x) => x.type === "expense")) catMap.set(e.category, (catMap.get(e.category) || 0) + Number(e.amount || 0));
  if (pieInstance) pieInstance.destroy();
  pieInstance = new Chart(document.getElementById("categoryPieChart"), { type: "pie", data: { labels: [...catMap.keys()], datasets: [{ data: [...catMap.values()] }] }, options: { plugins: { legend: { position: "bottom" } } } });

  const now = new Date(); const cm = userData.entries.filter((e) => { const d = new Date(e.date); return d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth(); }); const pm = userData.entries.filter((e) => { const d = new Date(e.date); const p = new Date(now.getFullYear(), now.getMonth() - 1, 1); return d.getFullYear() === p.getFullYear() && d.getMonth() === p.getMonth(); });
  if (compareInstance) compareInstance.destroy();
  compareInstance = new Chart(document.getElementById("compareChart"), { type: "bar", data: { labels: ["Прошлый месяц", "Текущий месяц"], datasets: [{ label: "Доход", data: [computeTotals(pm).income, computeTotals(cm).income], backgroundColor: "#16a34a99" }, { label: "Расход", data: [computeTotals(pm).expense, computeTotals(cm).expense], backgroundColor: "#dc262699" }] }, options: { plugins: { legend: { position: "bottom" } } } });
  renderInsights(userData, scope, currency);
  const chartHint = document.getElementById("chartHint");
  if (chartHint) {
    chartHint.innerHTML = `<button class="btn btnGhost" type="button" id="downloadReportBtn">Скачать отчёт (.txt)</button>`;
    const reportBtn = document.getElementById("downloadReportBtn");
    if (reportBtn) {
      reportBtn.onclick = () => {
        const m = getCurrentMonthKey();
        const monthEntries = (userData.entries || []).filter((e) => getMonthKey(e.date) === m);
        const t = computeTotals(monthEntries);
        const lines = [`${APP_NAME} — отчёт за ${m}`, `Доход: ${formatMoney(t.income, currency)}`, `Расход: ${formatMoney(t.expense, currency)}`, `Баланс: ${formatMoney(t.balance, currency)}`, "", "Топ расходов по категориям:"];
        const by = new Map();
        monthEntries.filter((e) => e.type === "expense").forEach((e) => by.set(e.category, (by.get(e.category) || 0) + Number(e.amount || 0)));
        [...by.entries()].sort((a, b) => b[1] - a[1]).slice(0, 7).forEach(([cat, sum]) => lines.push(`- ${cat}: ${formatMoney(sum, currency)}`));
        downloadText(`budget-report-${m}.txt`, lines.join("\n"));
      };
    }
  }
}

function renderRecentRows(userData, currency) {
  const rows = document.getElementById("recentRows"); const empty = document.getElementById("recentEmpty"); if (!rows || !empty) return;
  const recent = (userData.entries || []).slice().sort((a, b) => new Date(b.date) - new Date(a.date)).slice(0, 7);
  rows.innerHTML = "";
  if (!recent.length) { empty.style.display = ""; return; } empty.style.display = "none";
  for (const e of recent) {
    const card = document.createElement("div");
    card.className = `historyCard ${e.type}`;
    card.style.borderLeftColor = getCategoryColor(e.category);
    card.innerHTML = `<div class="historyHead"><span>${e.title || "Операция"}</span><span>${formatMoney(e.amount, currency)}</span></div><div class="muted small">${isoToDateInputValue(e.date)} • ${e.type === "income" ? "Доход" : "Расход"} • ${e.category}</div><div class="historyActions"></div>`;
    const del = document.createElement("button"); del.className = "rowAction"; del.type = "button"; del.textContent = "Удалить";
    del.onclick = () => { if (!confirm("Удалить запись?")) return; const s = loadSession(); removeEntryWithAnimation(card, s.userId, e.id); };
    card.querySelector(".historyActions").appendChild(del);
    rows.appendChild(card);
  }
}

function fillCategorySelect(selectEl, userData, { includeAllOption = false } = {}) {
  if (!selectEl) return; const prev = selectEl.value;
  selectEl.innerHTML = includeAllOption ? `<option value="all">Все</option>` : "";
  for (const c of getAllCategories(userData)) { const o = document.createElement("option"); o.value = c; o.textContent = c; selectEl.appendChild(o); }
  if ([...selectEl.options].some((o) => o.value === prev)) selectEl.value = prev;
}
function renderCategoryChips(userData) {
  const wrap = document.getElementById("categoryChips");
  if (!wrap) return;
  wrap.innerHTML = getAllCategories(userData).slice(0, 12).map((c) => `<span class="chip" style="--chip-color:${getCategoryColor(c)}">${c}</span>`).join("");
}

// --- add form ---
function getEntryFormEls() {
  return { form: document.getElementById("entryForm"), type: document.getElementById("entryType"), title: document.getElementById("entryTitle"), amount: document.getElementById("entryAmount"), category: document.getElementById("entryCategory"), date: document.getElementById("entryDate"), recurring: document.getElementById("entryRecurring"), error: document.getElementById("entryError") };
}
function renderEntryForm(userData) {
  const { form, type, title, amount, category, date, recurring, error } = getEntryFormEls(); if (!form) return;
  const hint = document.getElementById("entrySmartHint");
  const templates = document.getElementById("entryTemplates");
  fillCategorySelect(category, userData);
  if (!date.value) date.value = isoToDateInputValue(nowIso());
  if (templates) {
    templates.innerHTML = ENTRY_TEMPLATES.map((t) => `<button type="button" class="btn btnGhost" data-template="${t.title}">${t.title}</button>`).join("");
    templates.querySelectorAll("button[data-template]").forEach((b) => {
      b.onclick = () => {
        const tpl = ENTRY_TEMPLATES.find((x) => x.title === b.dataset.template);
        if (!tpl) return;
        title.value = tpl.title;
        type.value = tpl.type;
        if ([...category.options].some((o) => o.value === tpl.category)) category.value = tpl.category;
        amount.focus();
      };
    });
  }
  const refreshHint = () => {
    if (!hint) return;
    const a = Number(amount.value || 0);
    const c = category.value;
    const t = type.value;
    if (t !== "expense" || !a || !c) { hint.textContent = ""; return; }
    const month = filterEntriesForBalanceScope(userData.entries || [], "month").filter((e) => e.type === "expense" && e.category === c);
    const avg = month.length ? month.reduce((s, e) => s + Number(e.amount || 0), 0) / month.length : 0;
    const limit = Number(userData.categoryLimits?.[c] || 0);
    const afterSpend = getCategoryMonthSpend(userData, c) + a;
    const cc = userData.profile.currency || DEFAULT_CURRENCY;
    const parts = [];
    if (avg > 0 && a > avg * 1.8) parts.push(`Сумма выше среднего по категории (${formatMoney(avg, cc)}).`);
    if (limit > 0 && afterSpend > limit) parts.push(`Лимит "${c}" будет превышен: ${formatMoney(afterSpend, cc)} из ${formatMoney(limit, cc)}.`);
    hint.textContent = parts.join(" ");
  };
  amount.oninput = refreshHint;
  category.onchange = refreshHint;
  type.onchange = refreshHint;
  title.onblur = () => {
    const suggested = suggestCategoryByTitle(title.value, getAllCategories(userData));
    if (suggested && category.value !== suggested) {
      category.value = suggested;
      refreshHint();
      toast(`Категория определена автоматически: ${suggested}.`);
    }
  };
  form.onsubmit = (ev) => {
    ev.preventDefault(); error.textContent = "";
    const session = loadSession(); const data = loadUserData(session.userId);
    const t = type.value; const ttl = normalizeText(title.value); const a = Number(amount.value); const c = category.value; const d = date.value;
    if (!ttl || !t || !Number.isFinite(a) || a <= 0 || !c || !d) { error.textContent = "Проверьте поля формы."; return; }
    const record = { id: uid(), title: ttl, type: t, amount: Math.round(a * 100) / 100, category: c, date: dateInputValueToIso(d), createdAt: nowIso() };
    data.entries.unshift(record);
    if (recurring.checked) data.recurringRules.unshift(createRecurringFromEntry(record, getMonthKey));
    saveUserData(session.userId, data);
    amount.value = ""; title.value = ""; recurring.checked = false;
    toast("Запись сохранена.");
    renderAllViews(session.userId);
  };
}

function renderHistory(userData) {
  const empty = document.getElementById("historyEmpty"); const cards = document.getElementById("historyCards");
  const fromEl = document.getElementById("filterFrom"); const toEl = document.getElementById("filterTo"); const catEl = document.getElementById("filterCategory"); const searchEl = document.getElementById("filterSearch"); const sortEl = document.getElementById("filterSort"); const applyBtn = document.getElementById("applyFilters");
  if (!empty || !cards || !fromEl || !toEl || !catEl || !searchEl || !sortEl || !applyBtn) return;
  const session = loadSession();
  if (!session?.userId) return;
  const quickButtons = document.querySelectorAll(".quickPeriodBtn");
  const savedQuickRange = localStorage.getItem(LS.historyQuickRangeByUser(session.userId)) || "all";
  const applyQuickRange = (range) => {
    const now = new Date();
    if (range === "all") {
      fromEl.value = "";
      toEl.value = "";
    } else if (range === "7d" || range === "30d") {
      const days = range === "7d" ? 6 : 29;
      const from = new Date(now.getFullYear(), now.getMonth(), now.getDate() - days);
      fromEl.value = isoToDateInputValue(from.toISOString());
      toEl.value = isoToDateInputValue(now.toISOString());
    } else if (range === "month") {
      const from = new Date(now.getFullYear(), now.getMonth(), 1);
      fromEl.value = isoToDateInputValue(from.toISOString());
      toEl.value = isoToDateInputValue(now.toISOString());
    } else if (range === "year") {
      const from = new Date(now.getFullYear(), 0, 1);
      fromEl.value = isoToDateInputValue(from.toISOString());
      toEl.value = isoToDateInputValue(now.toISOString());
    }
    quickButtons.forEach((btn) => btn.classList.toggle("active", btn.dataset.range === range));
    localStorage.setItem(LS.historyQuickRangeByUser(session.userId), range);
  };
  quickButtons.forEach((btn) => { btn.onclick = () => { applyQuickRange(btn.dataset.range); draw(); }; });
  if (!fromEl.value && !toEl.value) applyQuickRange(savedQuickRange);
  fillCategorySelect(catEl, userData, { includeAllOption: true });
  const draw = () => {
    const s = loadSession(); const data = loadUserData(s.userId); const currency = data.profile.currency || DEFAULT_CURRENCY;
    if ((fromEl.value && !isValidDateInput(fromEl.value)) || (toEl.value && !isValidDateInput(toEl.value))) return;
    const filtered = sortEntries(getFilteredEntries(data.entries, { from: fromEl.value, to: toEl.value, category: catEl.value, search: searchEl.value }), sortEl.value);
    cards.innerHTML = "";
    fromEl.classList.toggle("activeControl", Boolean(fromEl.value)); toEl.classList.toggle("activeControl", Boolean(toEl.value)); catEl.classList.toggle("activeControl", catEl.value !== "all"); searchEl.classList.toggle("activeControl", Boolean(searchEl.value)); sortEl.classList.toggle("activeControl", sortEl.value !== "date_desc");
    if (!filtered.length) { empty.style.display = ""; return; } empty.style.display = "none";
    for (const e of filtered) {
      const card = document.createElement("div");
      card.className = `historyCard ${e.type}`;
      card.style.borderLeftColor = getCategoryColor(e.category);
      card.innerHTML = `<div class="historyHead"><span>${e.title || "Операция"}</span><span>${formatMoney(e.amount, currency)}</span></div><div class="muted small">${isoToDateInputValue(e.date)} • ${e.type === "income" ? "Доход" : "Расход"} • ${e.category}</div><div class="historyActions"></div>`;
      const del = document.createElement("button");
      del.className = "rowAction";
      del.type = "button";
      del.textContent = "Удалить";
      del.onclick = () => { if (!confirm("Удалить запись?")) return; removeEntryWithAnimation(card, s.userId, e.id); };
      const dup = document.createElement("button");
      dup.className = "rowAction";
      dup.type = "button";
      dup.textContent = "Дублировать";
      dup.onclick = () => {
        const copy = { ...e, id: uid(), createdAt: nowIso() };
        const cur = loadUserData(s.userId);
        cur.entries.unshift(copy);
        saveUserData(s.userId, cur);
        toast("Операция продублирована.");
        renderAllViews(s.userId);
      };
      const edit = document.createElement("button");
      edit.className = "rowAction";
      edit.type = "button";
      edit.textContent = "Изменить";
      edit.onclick = () => {
        const nextTitle = prompt("Название операции:", e.title || "") ?? "";
        if (!normalizeText(nextTitle)) return;
        const nextAmountRaw = prompt("Сумма:", String(e.amount ?? "")) ?? "";
        const nextAmount = Number(nextAmountRaw);
        if (!Number.isFinite(nextAmount) || nextAmount <= 0) return;
        const cur = loadUserData(s.userId);
        const row = cur.entries.find((x) => x.id === e.id);
        if (!row) return;
        row.title = normalizeText(nextTitle);
        row.amount = Math.round(nextAmount * 100) / 100;
        saveUserData(s.userId, cur);
        toast("Операция обновлена.");
        renderAllViews(s.userId);
      };
      card.querySelector(".historyActions").appendChild(edit);
      card.querySelector(".historyActions").appendChild(dup);
      card.querySelector(".historyActions").appendChild(del);
      cards.appendChild(card);
    }
  };
  applyBtn.onclick = draw; searchEl.oninput = draw; sortEl.onchange = draw; draw();
}
function uniqById(arr) { const m = new Map(); for (const x of arr || []) m.set(x.id || uid(), { ...x, id: x.id || uid() }); return [...m.values()].sort((a, b) => new Date(b.date || b.createdAt || nowIso()) - new Date(a.date || a.createdAt || nowIso())); }

function renderCategoryManager(userData, userId) {
  const wrap = document.getElementById("categoryList"); const input = document.getElementById("newCategoryInput"); const btn = document.getElementById("addCategoryBtn"); if (!wrap || !input || !btn) return;
  wrap.innerHTML = "";
  const list = userData.customCategories || [];
  if (!list.length) wrap.innerHTML = `<div class="empty">Пользовательских категорий пока нет.</div>`;
  for (const c of list) {
    const row = document.createElement("div"); row.className = "categoryItem";
    const name = document.createElement("span"); name.textContent = c;
    const rm = document.createElement("button"); rm.className = "rowAction"; rm.type = "button"; rm.textContent = "Удалить";
    rm.onclick = () => { userData.customCategories = userData.customCategories.filter((x) => x !== c); saveUserData(userId, userData); renderAllViews(userId); };
    row.append(name, rm); wrap.appendChild(row);
  }
  btn.onclick = () => { const v = normalizeText(input.value); if (!v) return; if (getAllCategories(userData).includes(v)) return toast("Категория уже существует.", true); userData.customCategories.push(v); input.value = ""; saveUserData(userId, userData); renderAllViews(userId); };

  const limitCategory = document.getElementById("categoryLimitCategory");
  const limitInput = document.getElementById("categoryLimitInput");
  const limitBtn = document.getElementById("saveCategoryLimitBtn");
  const limitList = document.getElementById("categoryLimitList");
  if (!limitCategory || !limitInput || !limitBtn || !limitList) return;
  fillCategorySelect(limitCategory, userData);
  const drawLimits = () => {
    limitList.innerHTML = "";
    const currency = userData.profile.currency || DEFAULT_CURRENCY;
    const entries = Object.entries(userData.categoryLimits || {}).filter(([, v]) => Number(v) > 0);
    if (!entries.length) {
      limitList.innerHTML = `<div class="empty">Лимиты по категориям не заданы.</div>`;
      return;
    }
    entries.forEach(([cat, lim]) => {
      const spent = getCategoryMonthSpend(userData, cat);
      const row = document.createElement("div");
      row.className = "categoryItem";
      row.innerHTML = `<span>${cat}: ${formatMoney(spent, currency)} / ${formatMoney(lim, currency)}</span>`;
      const rm = document.createElement("button");
      rm.className = "rowAction";
      rm.type = "button";
      rm.textContent = "Сбросить";
      rm.onclick = () => {
        userData.categoryLimits[cat] = 0;
        saveUserData(userId, userData);
        renderAllViews(userId);
      };
      row.appendChild(rm);
      if (spent > Number(lim || 0)) row.style.borderColor = "rgba(220,38,38,.45)";
      limitList.appendChild(row);
    });
  };
  limitBtn.onclick = () => {
    const cat = limitCategory.value;
    const lim = Number(limitInput.value);
    if (!cat || !Number.isFinite(lim) || lim < 0) return;
    userData.categoryLimits ||= {};
    userData.categoryLimits[cat] = lim;
    saveUserData(userId, userData);
    toast("Лимит по категории сохранён.");
    drawLimits();
  };
  drawLimits();
}

async function apiRequest({ baseUrl, token, path, method = "GET", body }) {
  const res = await fetch(baseUrl.replace(/\/$/, "") + path, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text(); const json = text ? safeJsonParse(text, null) : null;
  if (!res.ok) throw new Error(json?.message || `Ошибка HTTP ${res.status}`);
  return json;
}
function mergeById(localData, serverData) {
  const merged = {
    ...localData,
    ...serverData,
    entries: uniqById([...(localData.entries || []), ...(serverData?.entries || [])]),
    customCategories: uniq([...(localData.customCategories || []), ...(serverData?.customCategories || [])]),
    profile: { ...(localData.profile || {}), ...(serverData?.profile || {}) },
    recurringRules: localData.recurringRules || [],
    budgetLimits: localData.budgetLimits || {},
    categoryLimits: localData.categoryLimits || {},
  };
  delete merged.savingsGoals;
  delete merged.savingsPots;
  delete merged.debts;
  return merged;
}
async function syncFromServer({ baseUrl, token, userId }) { return mergeById(loadUserData(userId), await apiRequest({ baseUrl, token, path: "/api/sync/me" })); }
async function syncToServer({ baseUrl, token, data }) { await apiRequest({ baseUrl, token, path: "/api/sync/me", method: "PUT", body: data }); }

function setNavForAuth(session) {
  const authed = Boolean(session?.token && session?.userId);
  document.querySelectorAll("[data-nav]").forEach((a) => { const route = a.getAttribute("data-nav"); if (route === "login") return; a.style.display = authed ? "" : "none"; });
  const loginLink = document.querySelector('[data-nav="login"]'); if (loginLink) loginLink.style.display = authed ? "none" : "";
  const lo1 = document.getElementById("logoutBtn"); const lo2 = document.getElementById("logoutBtn2"); if (lo1) lo1.style.display = authed ? "" : "none"; if (lo2) lo2.style.display = authed ? "" : "none";
}

async function hashPassword(password) {
  if (crypto?.subtle) { const enc = new TextEncoder(); const buf = await crypto.subtle.digest("SHA-256", enc.encode(password)); return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join(""); }
  return `weak_${password.length}_${password}`;
}
function loadLocalUsers() { return safeJsonParse(localStorage.getItem(LOCAL_AUTH.usersKey), {}) || {}; }
function saveLocalUsers(users) { localStorage.setItem(LOCAL_AUTH.usersKey, JSON.stringify(users)); }
function isBackendUsernameCompatible(u) { return /^[a-zA-Z0-9_-]{3,40}$/.test(u); }
function getLocalSyncServerUrlForUser(u) { return localStorage.getItem(LS.syncServerUrlByUser(u)) || loadUserData(u)?.profile?.syncServerUrl || DEFAULT_SYNC_SERVER_URL; }
function setAuthError(el, msg) { if (el) el.textContent = msg || ""; }

async function doRegister({ username, password, password2 }) {
  const u = normalizeText(username); if (u.length < 3) throw new Error("Логин должен быть минимум 3 символа."); if (!password || password.length < 4) throw new Error("Пароль должен быть минимум 4 символа."); if (password !== password2) throw new Error("Пароли не совпадают.");
  try {
    if (!isBackendUsernameCompatible(u)) throw new Error("skip");
    const baseUrl = getLocalSyncServerUrlForUser(u); const res = await apiRequest({ baseUrl, path: "/api/auth/register", method: "POST", body: { username: u, password } });
    if (res?.token) { saveSession({ token: res.token, userId: u, createdAt: nowIso() }); const merged = await syncFromServer({ baseUrl, token: res.token, userId: u }); saveUserData(u, merged); return; }
  } catch {}
  const users = loadLocalUsers(); if (users[u]) throw new Error("Пользователь уже существует."); users[u] = { passwordHash: await hashPassword(password), createdAt: nowIso() }; saveLocalUsers(users); await doLogin({ username: u, password });
}
async function doLogin({ username, password }) {
  const u = normalizeText(username);
  try {
    if (!isBackendUsernameCompatible(u)) throw new Error("skip");
    const baseUrl = getLocalSyncServerUrlForUser(u); const res = await apiRequest({ baseUrl, path: "/api/auth/login", method: "POST", body: { username: u, password } });
    if (res?.token) { saveSession({ token: res.token, userId: u, createdAt: nowIso() }); const merged = await syncFromServer({ baseUrl, token: res.token, userId: u }); saveUserData(u, merged); return; }
  } catch {}
  const users = loadLocalUsers(); if (!users[u]) throw new Error("Пользователь не найден."); if ((await hashPassword(password)) !== users[u].passwordHash) throw new Error("Неверный пароль.");
  saveSession({ token: `local_token_${u}_${Date.now()}`, userId: u, createdAt: nowIso() }); if (!localStorage.getItem(LS.dataByUser(u))) saveUserData(u, getDefaultUserData());
}
function doLogout() { clearSession(); toast("Вы вышли из аккаунта."); setRoute("login"); }

function renderProfile(userData, session) {
  const userId = session.userId;
  const profileUsername = document.getElementById("profileUsername"); const currencySelect = document.getElementById("profileCurrency");
  const syncServerUrl = document.getElementById("syncServerUrl"); const autoSync = document.getElementById("autoSyncOnLogin"); const syncMsg = document.getElementById("syncMessage");
  const clearLocalBtn = document.getElementById("clearLocalBtn"); const logoutBtn2 = document.getElementById("logoutBtn2"); const syncDownBtn = document.getElementById("syncDownBtn"); const syncUpBtn = document.getElementById("syncUpBtn");
  if (!profileUsername || !currencySelect || !syncServerUrl || !autoSync || !syncMsg || !clearLocalBtn || !logoutBtn2 || !syncDownBtn || !syncUpBtn) return;
  profileUsername.textContent = userId;
  currencySelect.innerHTML = CURRENCY_OPTIONS.map((o) => `<option value="${o.code}">${o.label}</option>`).join("");
  currencySelect.value = userData.profile.currency || DEFAULT_CURRENCY;
  syncServerUrl.value = userData.profile.syncServerUrl || DEFAULT_SYNC_SERVER_URL;
  autoSync.checked = Boolean(userData.profile.autoSyncOnLogin);
  currencySelect.onchange = () => { userData.profile.currency = currencySelect.value; saveUserData(userId, userData); renderAllViews(userId); };
  autoSync.onchange = () => { userData.profile.autoSyncOnLogin = autoSync.checked; localStorage.setItem(LS.autoSyncOnLoginByUser(userId), String(autoSync.checked)); saveUserData(userId, userData); };
  syncServerUrl.onchange = () => { userData.profile.syncServerUrl = syncServerUrl.value || DEFAULT_SYNC_SERVER_URL; localStorage.setItem(LS.syncServerUrlByUser(userId), userData.profile.syncServerUrl); saveUserData(userId, userData); };
  logoutBtn2.onclick = () => doLogout();
  clearLocalBtn.onclick = () => { if (!confirm("Полностью очистить LocalStorage данные для этого пользователя?")) return; localStorage.removeItem(LS.dataByUser(userId)); toast("LocalStorage очищен."); renderAllViews(userId); };
  syncDownBtn.onclick = async () => { syncMsg.textContent = "Синхронизация с сервером..."; try { const merged = await syncFromServer({ baseUrl: userData.profile.syncServerUrl || DEFAULT_SYNC_SERVER_URL, token: session.token, userId }); Object.assign(userData, merged); saveUserData(userId, userData); syncMsg.textContent = "Готово."; renderAllViews(userId); } catch (e) { syncMsg.textContent = `Ошибка: ${e.message}`; toast("Ошибка синхронизации", true); } };
  syncUpBtn.onclick = async () => { syncMsg.textContent = "Отправка на сервер..."; try { await syncToServer({ baseUrl: userData.profile.syncServerUrl || DEFAULT_SYNC_SERVER_URL, token: session.token, data: userData }); syncMsg.textContent = "Готово."; } catch (e) { syncMsg.textContent = `Ошибка: ${e.message}`; toast("Ошибка синхронизации", true); } };
}

function renderLoginView() {
  const s = loadSession(); if (s?.token && s?.userId) return setRoute("dashboard");
  const loginForm = document.getElementById("loginForm"); const registerForm = document.getElementById("registerForm"); if (!loginForm || !registerForm) return;
  const loginError = document.getElementById("loginError"); const registerError = document.getElementById("registerError");
  loginForm.onsubmit = async (ev) => { ev.preventDefault(); setAuthError(loginError, ""); try { const username = document.getElementById("loginUsername").value; await doLogin({ username, password: document.getElementById("loginPassword").value }); toast("Добро пожаловать!"); setRoute("dashboard"); renderAllViews(normalizeText(username)); } catch (e) { setAuthError(loginError, e.message); toast(e.message, true); } };
  registerForm.onsubmit = async (ev) => { ev.preventDefault(); setAuthError(registerError, ""); try { const username = document.getElementById("registerUsername").value; await doRegister({ username, password: document.getElementById("registerPassword").value, password2: document.getElementById("registerPassword2").value }); toast("Аккаунт создан."); setRoute("dashboard"); renderAllViews(normalizeText(username)); } catch (e) { setAuthError(registerError, e.message); toast(e.message, true); } };
}

function wireBudgetControls(userData, userId) {
  const input = document.getElementById("budgetLimitInput"); const btn = document.getElementById("saveBudgetLimitBtn"); const scope = document.getElementById("balanceScope")?.value || "month";
  if (!input || !btn) return;
  input.value = getBudgetLimit(userData, scope) || "";
  btn.onclick = () => { setBudgetLimit(userData, scope, Number(input.value)); saveUserData(userId, userData); renderAllViews(userId); toast("Лимит сохранен."); };
}

function renderAllViews(userId) {
  const session = loadSession(); if (!session?.token) return;
  const userData = loadUserData(userId); applyTheme(userData, userId); applyRecurringRules(userId, userData, saveUserData, nowIso());
  const balanceScopeEl = document.getElementById("balanceScope"); if (balanceScopeEl) balanceScopeEl.value = localStorage.getItem(LS.balanceScopeByUser(userId)) || "month";
  const chartRangeEl = document.getElementById("chartRange"); if (chartRangeEl) chartRangeEl.value = localStorage.getItem(LS.chartRangeByUser(userId)) || "12";
  const currency = userData.profile.currency || DEFAULT_CURRENCY;
  renderDashboard(userData, currency);
  renderRecentRows(userData, currency);
  renderEntryForm(userData);
  renderCategoryChips(userData);
  renderHistory(userData);
  renderProfile(userData, session);
  renderCategoryManager(userData, userId);
  wireBudgetControls(userData, userId);
  checkCategoryLimitAlerts(userId, userData, currency);
  setNavForAuth(session);
}

function wireDashboardControls() {
  document.addEventListener("change", (ev) => {
    const t = ev.target; const s = loadSession(); if (!t?.id || !s?.userId) return;
    if (t.id === "balanceScope") { localStorage.setItem(LS.balanceScopeByUser(s.userId), t.value); renderAllViews(s.userId); }
    if (t.id === "chartRange") { localStorage.setItem(LS.chartRangeByUser(s.userId), t.value); renderAllViews(s.userId); }
  });
}
function wireTopNav() {
  const lo = document.getElementById("logoutBtn");
  const themeBtn = document.getElementById("themeToggleBtn");
  if (lo) lo.onclick = () => doLogout();
  if (themeBtn) {
    themeBtn.onclick = () => {
      const s = loadSession();
      if (!s?.userId) return;
      const data = loadUserData(s.userId);
      data.profile.theme = data.profile.theme === "dark" ? "light" : "dark";
      saveUserData(s.userId, data);
      applyTheme(data, s.userId);
      renderAllViews(s.userId);
    };
  }
}
function wireKeyboardShortcuts() {
  document.addEventListener("keydown", (ev) => {
    const tag = (ev.target?.tagName || "").toLowerCase();
    const isTyping = tag === "input" || tag === "textarea" || tag === "select";
    if (ev.key.toLowerCase() === "n" && !isTyping) {
      ev.preventDefault();
      setRoute("add");
      setTimeout(() => document.getElementById("entryTitle")?.focus(), 0);
    }
    if (ev.key === "/" && !isTyping) {
      ev.preventDefault();
      setRoute("history");
      setTimeout(() => document.getElementById("filterSearch")?.focus(), 0);
    }
  });
}
function switchView(route) { document.querySelectorAll("section.view").forEach((v) => hide(v)); const view = document.querySelector(`section.view[data-view="${route}"]`); if (view) show(view); }
function guardRoute(route) { const s = loadSession(); if (route === "login") return true; return Boolean(s?.token && s?.userId); }
function initRoute() {
  document.title = APP_NAME;
  wireTopNav(); wireDashboardControls(); wireKeyboardShortcuts();
  window.addEventListener("hashchange", () => { const route = getCurrentRoute(); if (!guardRoute(route)) return setRoute("login"); switchView(route); const s = loadSession(); if (route === "login") renderLoginView(); else if (s?.userId) renderAllViews(s.userId); });
  const route = getCurrentRoute(); if (!guardRoute(route)) return setRoute("login"); switchView(route); const s = loadSession(); if (route === "login") renderLoginView(); else if (s?.userId) renderAllViews(s.userId); setNavForAuth(s);
}
initRoute();

