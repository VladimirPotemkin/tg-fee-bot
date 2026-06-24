// Генерация ежемесячных взносов из шаблонов recurring_fees.
import {
  RecurringFee,
  getActiveRecurringFees,
  getAllUsers,
  contributionExistsForRecurring,
  addContribution,
} from './database';
import { today, resolveNextOccurrence } from './utils/date';

// Создать ближайший месячный взнос по шаблону для всех пользователей,
// если он ещё не создан. Возвращает количество созданных взносов.
export function generateForTemplate(template: RecurringFee): number {
  const { period, dueDate } = resolveNextOccurrence(today(), template.due_day);
  let created = 0;
  for (const user of getAllUsers()) {
    if (!contributionExistsForRecurring(template.id, period, user.user_id)) {
      addContribution(user.user_id, period, template.amount, dueDate, template.id);
      created++;
    }
  }
  return created;
}

// Прогон по всем активным шаблонам. Возвращает суммарно созданных взносов.
export function runRecurringGeneration(): number {
  let total = 0;
  for (const template of getActiveRecurringFees()) {
    total += generateForTemplate(template);
  }
  return total;
}
