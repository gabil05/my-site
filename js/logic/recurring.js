import { uid } from "./id.js";

function getMonthKeyFromIso(iso) {
  return String(iso || "").slice(0, 7);
}

export function createRecurringFromEntry(entry, getMonthKey) {
  const mk = getMonthKey || getMonthKeyFromIso;
  return {
    id: uid(),
    title: entry.title,
    type: entry.type,
    amount: entry.amount,
    category: entry.category,
    dayOfMonth: new Date(entry.date).getUTCDate(),
    startDate: entry.date,
    lastAppliedMonth: mk(entry.date),
    active: true,
  };
}

export function applyRecurringEntries(userId, userData, saveUserData, nowIso) {
  let changed = false;
  const today = new Date();
  const monthKey = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}`;
  for (const r of userData.recurringRules || []) {
    if (!r.active || r.lastAppliedMonth === monthKey) continue;
    const day = Math.min(r.dayOfMonth || 1, new Date(today.getFullYear(), today.getMonth() + 1, 0).getDate());
    const date = new Date(Date.UTC(today.getFullYear(), today.getMonth(), day, 12, 0, 0)).toISOString();
    const entryMonthKey = getMonthKeyFromIso(date);
    const already = (userData.entries || []).some((e) => e.recurringRuleId === r.id && getMonthKeyFromIso(e.date) === entryMonthKey);
    if (already) {
      r.lastAppliedMonth = monthKey;
      changed = true;
      continue;
    }
    userData.entries.unshift({
      id: uid(),
      title: r.title || "Повторяющаяся операция",
      type: r.type,
      amount: Number(r.amount) || 0,
      category: r.category,
      date,
      createdAt: nowIso(),
      recurringRuleId: r.id,
    });
    r.lastAppliedMonth = monthKey;
    changed = true;
  }
  if (changed) saveUserData(userId, userData);
}
