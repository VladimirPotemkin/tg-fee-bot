import { Bot, session } from 'grammy';
import { conversations, createConversation } from '@grammyjs/conversations';
import cron from 'node-cron';
import { config } from './config';
import { MyContext } from './types';
import { waitForScreenshot } from './conversations/waitForScreenshot';
import { handleConfirm, handleReject } from './handlers/adminCallbacks';
import {
  initDatabase,
  addUser,
  getAllUsers,
  addContribution,
  getDebtors,
  getContributionsByUser,
  incrementReminderCount,
  getContributionById,
  updateContributionStatus,
  deleteContribution,
  addRecurringFee,
  getActiveRecurringFees,
  deleteRecurringFee,
} from './database';
import { today, addDays, isValidIsoDate } from './utils/date';
import { runRecurringGeneration, generateForTemplate } from './recurring';

// ---------- Инициализация бота ----------
const bot = new Bot<MyContext>(config.BOT_TOKEN);

// Username бота для построения deep-link (заполняется при старте).
let botUsername = '';

// Экранирование текста для parse_mode: 'HTML'.
function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// Упоминание должника в группе: @username либо кликабельное имя по id.
function buildMention(debtor: { user_id: number; username?: string; first_name?: string }): string {
  if (debtor.username) return `@${debtor.username}`;
  const name = escapeHtml(debtor.first_name || 'Пользователь');
  return `<a href="tg://user?id=${debtor.user_id}">${name}</a>`;
}

// Форматирование строки взноса для списков.
function formatContribution(c: any): string {
  const emoji = c.status === 'paid' ? '✅' : c.status === 'rejected' ? '❌' : c.status === 'review' ? '🔎' : '⏳';
  return `${emoji} #${c.id} | ${c.amount} руб. | ${c.period} | до ${c.due_date} | напоминаний: ${c.reminder_count}`;
}

// ---------- Middleware ----------
// Логирование
bot.use(async (ctx, next) => {
  console.log('📩', ctx.update.update_id);
  await next();
});

// Сессии (для передачи данных между обработчиками и диалогами)
bot.use(session({ initial: () => ({}) }));

// Плагин conversations
bot.use(conversations());
bot.use(createConversation(waitForScreenshot));
// Проверка админа
const isAdmin = (ctx: MyContext) => config.ADMIN_IDS.includes(ctx.from?.id ?? 0);
const adminOnly = async (ctx: MyContext, next: () => Promise<void>) => {
  if (!isAdmin(ctx)) {
    await ctx.reply('⛔ У вас нет прав для выполнения этой команды.');
    return;
  }
  await next();
};

// ---------- Команды админа ----------
bot.command('add_user', adminOnly, async (ctx) => {
  const args = ctx.match?.trim();
  if (!args) return ctx.reply('Использование: /add_user <user_id>');
  const userId = parseInt(args);
  if (isNaN(userId)) return ctx.reply('❌ ID пользователя должен быть числом.');
  addUser(userId, '', '');
  await ctx.reply(`✅ Пользователь ${userId} добавлен.`);
});

bot.command('add_fee', adminOnly, async (ctx) => {
  const parts = ctx.match?.trim().split(/\s+/);
  if (!parts || parts.length < 4) {
    return ctx.reply('Использование: /add_fee <user_id> <сумма> <период> <дата_дедлайна (YYYY-MM-DD)>');
  }
  const userId = parseInt(parts[0]);
  if (isNaN(userId)) return ctx.reply('❌ Первый параметр — числовой ID пользователя.');
  const amount = parseFloat(parts[1]);
  if (isNaN(amount) || amount <= 0) return ctx.reply('❌ Сумма должна быть положительным числом.');
  const period = parts[2];
  const dueDate = parts[3];
  if (!isValidIsoDate(dueDate)) {
    return ctx.reply('❌ Дата дедлайна должна быть в формате YYYY-MM-DD (например, 2026-07-01).');
  }
  try {
    const contributionId = addContribution(userId, period, amount, dueDate);
    await ctx.reply(
      `✅ Взнос #${contributionId} добавлен:\nПользователь: ${userId}\nСумма: ${amount}\nПериод: ${period}\nДедлайн: ${dueDate}`
    );
  } catch (e) {
    await ctx.reply('❌ Ошибка при добавлении взноса. Возможно, пользователь не найден.');
    console.error(e);
  }
});

bot.command('list_users', adminOnly, async (ctx) => {
  const users = getAllUsers();
  if (users.length === 0) return ctx.reply('Пока нет ни одного пользователя.');
  const list = users
    .map(u => `• <code>${u.user_id}</code> — ${u.username ? '@' + escapeHtml(u.username) : 'без username'}`)
    .join('\n');
  await ctx.reply(`📋 Список пользователей:\n${list}`, { parse_mode: 'HTML' });
});

bot.command('debtors', adminOnly, async (ctx) => {
  const cutoff = today();
  const debtors = getDebtors(cutoff);
  if (debtors.length === 0) return ctx.reply('✅ Нет неоплаченных взносов со сроком на сегодня и раньше.');
  const list = debtors
    .map(
      d =>
        `• @${d.username || d.user_id}: взнос #${d.id}, сумма ${d.amount} (период ${d.period}), срок до ${d.due_date}, напоминаний: ${d.reminder_count}`
    )
    .join('\n');
  await ctx.reply(`⚠️ Неоплаченные на ${cutoff}:\n${list}`);
});

bot.command('user_status', adminOnly, async (ctx) => {
  const args = ctx.match?.trim();
  if (!args) return ctx.reply('Использование: /user_status <user_id>');
  const userId = parseInt(args);
  if (isNaN(userId)) return ctx.reply('❌ ID пользователя должен быть числом.');
  const contributions = getContributionsByUser(userId);
  if (contributions.length === 0) return ctx.reply(`Пользователь ${userId} не имеет взносов.`);
  const list = contributions.map(formatContribution).join('\n');
  await ctx.reply(`📊 Взносы пользователя ${userId}:\n${list}`);
});

bot.command('add_fee_all', adminOnly, async (ctx) => {
  const parts = ctx.match?.trim().split(/\s+/);
  if (!parts || parts.length < 3) {
    return ctx.reply('Использование: /add_fee_all <сумма> <период> <дата_дедлайна (YYYY-MM-DD)>');
  }
  const amount = parseFloat(parts[0]);
  if (isNaN(amount) || amount <= 0) return ctx.reply('❌ Сумма должна быть положительным числом.');
  const period = parts[1];
  const dueDate = parts[2];
  if (!isValidIsoDate(dueDate)) {
    return ctx.reply('❌ Дата дедлайна должна быть в формате YYYY-MM-DD.');
  }
  const users = getAllUsers();
  if (users.length === 0) return ctx.reply('Нет пользователей для начисления.');
  for (const u of users) {
    addContribution(u.user_id, period, amount, dueDate);
  }
  await ctx.reply(`✅ Взнос «${period}» на ${amount} руб. (до ${dueDate}) начислен ${users.length} пользователям.`);
});

bot.command('mark_paid', adminOnly, async (ctx) => {
  const args = ctx.match?.trim();
  if (!args) return ctx.reply('Использование: /mark_paid <id_взноса>');
  const id = parseInt(args);
  if (isNaN(id)) return ctx.reply('❌ ID взноса должен быть числом.');
  const contribution = getContributionById(id);
  if (!contribution) return ctx.reply('❌ Взнос не найден.');
  updateContributionStatus(id, 'paid');
  await ctx.reply(`✅ Взнос #${id} помечен оплаченным.`);
  try {
    await bot.api.sendMessage(contribution.user_id, `✅ Ваш взнос #${id} (${contribution.period}) отмечен оплаченным.`);
  } catch (e) {
    console.error('Не удалось уведомить пользователя:', e);
  }
});

bot.command('del_fee', adminOnly, async (ctx) => {
  const args = ctx.match?.trim();
  if (!args) return ctx.reply('Использование: /del_fee <id_взноса>');
  const id = parseInt(args);
  if (isNaN(id)) return ctx.reply('❌ ID взноса должен быть числом.');
  const contribution = getContributionById(id);
  if (!contribution) return ctx.reply('❌ Взнос не найден.');
  deleteContribution(id);
  await ctx.reply(`🗑 Взнос #${id} удалён.`);
});

bot.command('add_recurring', adminOnly, async (ctx) => {
  const parts = ctx.match?.trim().split(/\s+/);
  if (!parts || parts.length < 3) {
    return ctx.reply('Использование: /add_recurring <сумма> <день_месяца 1-28> <название>');
  }
  const amount = parseFloat(parts[0]);
  if (isNaN(amount) || amount <= 0) return ctx.reply('❌ Сумма должна быть положительным числом.');
  const dueDay = parseInt(parts[1]);
  if (isNaN(dueDay) || dueDay < 1 || dueDay > 28) {
    return ctx.reply('❌ День месяца должен быть числом от 1 до 28.');
  }
  const title = parts.slice(2).join(' ');
  const id = addRecurringFee(title, amount, dueDay);
  // Сразу создаём ближайший месячный взнос всем пользователям.
  const created = generateForTemplate({ id, title, amount, due_day: dueDay });
  await ctx.reply(
    `✅ Регулярный взнос #${id} «${title}» на ${amount} руб. (дедлайн ${dueDay}-го числа) создан.\n` +
    `Начислено сейчас: ${created} пользователям.`
  );
});

bot.command('list_recurring', adminOnly, async (ctx) => {
  const fees = getActiveRecurringFees();
  if (fees.length === 0) return ctx.reply('Нет активных регулярных взносов.');
  const list = fees
    .map(f => `• #${f.id} «${f.title}» — ${f.amount} руб., дедлайн ${f.due_day}-го числа`)
    .join('\n');
  await ctx.reply(`🔁 Регулярные взносы:\n${list}`);
});

bot.command('del_recurring', adminOnly, async (ctx) => {
  const args = ctx.match?.trim();
  if (!args) return ctx.reply('Использование: /del_recurring <id_шаблона>');
  const id = parseInt(args);
  if (isNaN(id)) return ctx.reply('❌ ID шаблона должен быть числом.');
  deleteRecurringFee(id);
  await ctx.reply(`🗑 Регулярный взнос #${id} отключён (уже созданные взносы остаются).`);
});

// Утилита настройки: вернуть chat_id текущего чата (работает и в группе,
// т.к. команды видны боту даже при включённом privacy mode).
bot.command('chatid', async (ctx) => {
  await ctx.reply(`chat_id: ${ctx.chat?.id} (тип: ${ctx.chat?.type})`);
});

// Кнопка "Я оплатил" — это URL-кнопка с deep-link на /start pay_<id>
// (см. рассылку в группу ниже), поэтому отдельного callback-хендлера нет.

// ---------- Подтверждение / отклонение админом ----------
bot.callbackQuery(/^confirm:(\d+)$/, handleConfirm);
bot.callbackQuery(/^reject:(\d+)$/, handleReject);

// ---------- Общие команды ----------
bot.command('start', async (ctx) => {
  // Регистрируем/обновляем пользователя при любом /start (онбординг).
  if (ctx.from) {
    addUser(ctx.from.id, ctx.from.username ?? '', ctx.from.first_name ?? '');
  }

  // Deep-link из группы: /start pay_<contributionId> запускает отправку чека.
  const payload = ctx.match?.trim();
  if (payload && payload.startsWith('pay_')) {
    const contributionId = parseInt(payload.slice('pay_'.length));
    const contribution = getContributionById(contributionId);
    if (!contribution || contribution.user_id !== ctx.from?.id) {
      return ctx.reply('❌ Взнос не найден или принадлежит другому пользователю.');
    }
    if (contribution.status !== 'pending') {
      return ctx.reply('❌ Этот взнос уже не требует оплаты.');
    }
    await ctx.conversation.enter('waitForScreenshot', contributionId);
    return;
  }

  await ctx.reply('Привет! Я бот для учёта взносов. Команда /my — посмотреть свои взносы, /help — помощь.');
});

bot.command('my', async (ctx) => {
  if (!ctx.from) return;
  const contributions = getContributionsByUser(ctx.from.id);
  if (contributions.length === 0) return ctx.reply('У вас пока нет взносов.');
  const list = contributions.map(formatContribution).join('\n');
  await ctx.reply(`📊 Ваши взносы:\n${list}`);
});

bot.command('help', async (ctx) => {
  const userHelp =
    '👤 Команды:\n' +
    '/my — ваши взносы и их статус\n' +
    '/start — регистрация\n' +
    '/help — эта справка';
  const adminHelp =
    '\n\n🛠 Админ:\n' +
    '/add_user <id>\n' +
    '/add_fee <id> <сумма> <период> <дата>\n' +
    '/add_fee_all <сумма> <период> <дата>\n' +
    '/add_recurring <сумма> <день 1-28> <название>\n' +
    '/list_recurring\n' +
    '/del_recurring <id>\n' +
    '/mark_paid <id_взноса>\n' +
    '/del_fee <id_взноса>\n' +
    '/list_users\n' +
    '/debtors\n' +
    '/user_status <id>\n' +
    '/chatid';
  await ctx.reply(isAdmin(ctx) ? userHelp + adminHelp : userHelp);
});

// ---------- Обработка ошибок ----------
bot.catch((err) => {
  console.error('❌ Ошибка бота:', err);
});

// ---------- Запуск ----------
async function main() {
  await initDatabase();
  botUsername = (await bot.api.getMe()).username;
  console.log('🚀 Запускаем бота...');

  // Генерация ежемесячных взносов из шаблонов: при старте (на случай простоя)
  // и ежедневно в 00:05. Дедуп не даёт создать дубли в течение месяца.
  console.log(`🔁 Сгенерировано регулярных взносов при старте: ${runRecurringGeneration()}`);
  cron.schedule('5 0 * * *', () => {
    const created = runRecurringGeneration();
    if (created > 0) console.log(`🔁 Сгенерировано регулярных взносов: ${created}`);
  });

  // Cron-задача: каждый день в 10:00
  cron.schedule('* * * * *', async () => {
    console.log('⏰ Запуск проверки должников');
    const now = today();
    // Окно напоминаний: всё со сроком не позже (сегодня + N дней).
    const cutoff = addDays(now, config.REMIND_BEFORE_DAYS);
    const debtors = getDebtors(cutoff);
    for (const d of debtors) {
      // Лимит напоминаний: после MAX_REMINDERS — разовая эскалация админу.
      if (d.reminder_count >= config.MAX_REMINDERS) {
        if (d.reminder_count === config.MAX_REMINDERS) {
          const escalation =
            `⚠️ Должник не реагирует: взнос #${d.id} (${d.period}), сумма ${d.amount} руб., ` +
            `срок до ${d.due_date}. Отправлено ${d.reminder_count} напоминаний. ` +
            `Пользователь: @${d.username || d.user_id}.`;
          for (const adminId of config.ADMIN_IDS) {
            try {
              await bot.api.sendMessage(adminId, escalation);
            } catch (err) {
              console.error(`Ошибка эскалации админу ${adminId}:`, err);
            }
          }
          // Сдвигаем счётчик за лимит, чтобы не эскалировать повторно каждый день.
          incrementReminderCount(d.id);
        }
        continue;
      }

      const overdue = d.due_date < now;
      const lead = overdue
        ? `у вас просрочен взнос #${d.id}`
        : `приближается срок взноса #${d.id}`;
      const text =
        `${buildMention(d)}, ${lead} (${escapeHtml(d.period)}) ` +
        `на сумму ${d.amount} руб. до ${d.due_date}. Нажмите кнопку, чтобы отправить чек.`;
      const keyboard = {
        inline_keyboard: [[{ text: '✅ Я оплатил', url: `https://t.me/${botUsername}?start=pay_${d.id}` }]],
      };
      try {
        await bot.api.sendMessage(config.GROUP_CHAT_ID, text, {
          reply_markup: keyboard,
          parse_mode: 'HTML',
        });
        incrementReminderCount(d.id);
        await new Promise(resolve => setTimeout(resolve, 100));
      } catch (err) {
        console.error(`Ошибка отправки напоминания по взносу #${d.id}:`, err);
      }
    }
  });

  await bot.start({ drop_pending_updates: true });
  console.log('✅ Бот запущен');
}

main();