export function buildExpenseInsights(userData, {
  scope,
  currency,
  formatMoney,
  computeTotals,
  filterEntriesForBalanceScope,
}) {
  const entries = filterEntriesForBalanceScope(userData.entries || [], scope);
  const expenses = entries.filter((e) => e.type === "expense");
  const byCat = new Map();
  for (const e of expenses) byCat.set(e.category, (byCat.get(e.category) || 0) + Number(e.amount || 0));
  const top = [...byCat.entries()].sort((a, b) => b[1] - a[1])[0];
  const now = new Date();
  const currentMonth = (userData.entries || []).filter((e) => {
    const d = new Date(e.date);
    return d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth();
  });
  const prevMonthStart = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  const prevMonth = (userData.entries || []).filter((e) => {
    const d = new Date(e.date);
    return d.getFullYear() === prevMonthStart.getFullYear() && d.getMonth() === prevMonthStart.getMonth();
  });
  const currExp = computeTotals(currentMonth).expense;
  const prevExp = computeTotals(prevMonth).expense;
  let monthCompareLine;
  if (prevExp <= 0 && currExp <= 0) {
    monthCompareLine = "Недостаточно данных для сравнения расходов с прошлым месяцем.";
  } else if (prevExp <= 0) {
    monthCompareLine = "В прошлом месяце расходов не было — в этом месяце уже есть траты.";
  } else {
    const growth = ((currExp - prevExp) / prevExp) * 100;
    const rounded = Math.round(growth);
    if (growth > 1) monthCompareLine = `Расходы выросли на ${rounded}% по сравнению с прошлым месяцем.`;
    else if (growth < -1) monthCompareLine = `Расходы снизились на ${Math.abs(rounded)}% по сравнению с прошлым месяцем.`;
    else monthCompareLine = "Расходы примерно на уровне прошлого месяца.";
  }
  const topCategoryLine = top
    ? `Больше всего вы тратите на «${top[0]}» (${formatMoney(top[1], currency)} за выбранный на дашборде период).`
    : "Пока нет расходов для анализа по категориям.";
  const advice = top
    ? `Попробуйте сократить «${top[0]}» на 10% — это около ${formatMoney(top[1] * 0.1, currency)}.`
    : "Добавьте больше данных для персональных рекомендаций.";
  const currFood = currentMonth.filter((e) => e.type === "expense" && e.category === "Еда").reduce((s, e) => s + Number(e.amount || 0), 0);
  const prevFood = prevMonth.filter((e) => e.type === "expense" && e.category === "Еда").reduce((s, e) => s + Number(e.amount || 0), 0);
  const dayNow = now.getDate();
  const daysInMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  const forecast = dayNow > 0 ? (currExp / dayNow) * daysInMonth : currExp;
  const remain = Math.max(0, computeTotals(currentMonth).income - forecast);
  const foodLine = prevFood > 0 && currFood > prevFood
    ? `Траты на еду выше прошлого месяца на ${Math.round(((currFood - prevFood) / prevFood) * 100)}%.`
    : "Траты на еду не выше прошлого месяца.";
  const lines = [monthCompareLine, topCategoryLine, advice, `Прогноз: при текущем темпе останется ${formatMoney(remain, currency)} до конца месяца.`, foodLine];
  const achievement = currExp <= prevExp
    ? "В этом месяце вы тратите не больше, чем в прошлом — хороший знак."
    : "Цель: в следующем месяце постарайтесь снизить расходы.";
  return { lines, achievement };
}
