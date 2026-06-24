// Утилиты работы с датами в формате YYYY-MM-DD (UTC).

// Сегодняшняя дата (UTC) в формате YYYY-MM-DD.
export function today(): string {
  return new Date().toISOString().slice(0, 10);
}

// Прибавить n дней к ISO-дате и вернуть YYYY-MM-DD.
export function addDays(isoDate: string, n: number): string {
  const date = new Date(`${isoDate}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + n);
  return date.toISOString().slice(0, 10);
}

// Проверка строгого формата YYYY-MM-DD и того, что это реальная дата.
export function isValidIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

// Ближайшая предстоящая дата с заданным днём месяца (1-28).
// Если в этом месяце день ещё не прошёл — берём этот месяц, иначе следующий.
// Возвращаем период 'YYYY-MM' и полную дату дедлайна.
export function resolveNextOccurrence(todayIso: string, dueDay: number): { period: string; dueDate: string } {
  const [year, month] = todayIso.split('-').map(Number);
  const dd = String(dueDay).padStart(2, '0');
  const thisPeriod = `${year}-${String(month).padStart(2, '0')}`;
  const thisDue = `${thisPeriod}-${dd}`;
  if (thisDue >= todayIso) {
    return { period: thisPeriod, dueDate: thisDue };
  }
  let nextYear = year;
  let nextMonth = month + 1;
  if (nextMonth > 12) {
    nextMonth = 1;
    nextYear += 1;
  }
  const nextPeriod = `${nextYear}-${String(nextMonth).padStart(2, '0')}`;
  return { period: nextPeriod, dueDate: `${nextPeriod}-${dd}` };
}
