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
} from './database';

// ---------- Инициализация бота ----------
const bot = new Bot<MyContext>(config.BOT_TOKEN);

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
  const list = users.map(u => `• \`${u.user_id}\` — @${u.username || 'без username'}`).join('\n');
  await ctx.reply(`📋 Список пользователей:\n${list}`, { parse_mode: 'Markdown' });
});

bot.command('debtors', adminOnly, async (ctx) => {
  const today = new Date().toISOString().slice(0, 10);
  const debtors = getDebtors(today);
  if (debtors.length === 0) return ctx.reply('✅ Все взносы оплачены вовремя.');
  const list = debtors
    .map(
      d =>
        `• @${d.username || d.user_id}: взнос #${d.id}, сумма ${d.amount} (период ${d.period}), просрочен до ${d.due_date}, напоминаний: ${d.reminder_count}`
    )
    .join('\n');
  await ctx.reply(`⚠️ Должники на ${today}:\n${list}`);
});

bot.command('user_status', adminOnly, async (ctx) => {
  const args = ctx.match?.trim();
  if (!args) return ctx.reply('Использование: /user_status <user_id>');
  const userId = parseInt(args);
  if (isNaN(userId)) return ctx.reply('❌ ID пользователя должен быть числом.');
  const contributions = getContributionsByUser(userId);
  if (contributions.length === 0) return ctx.reply(`Пользователь ${userId} не имеет взносов.`);
  const list = contributions
    .map(c => {
      const statusEmoji = c.status === 'paid' ? '✅' : c.status === 'rejected' ? '❌' : '⏳';
      return `${statusEmoji} #${c.id} | ${c.amount} руб. | ${c.period} | до ${c.due_date} | напоминаний: ${c.reminder_count}`;
    })
    .join('\n');
  await ctx.reply(`📊 Взносы пользователя ${userId}:\n${list}`);
});

// ---------- Кнопка "Я оплатил" ----------
bot.callbackQuery(/^pay:(\d+)$/, async (ctx) => {
  const contributionId = parseInt(ctx.match![1]);
  const contribution = getContributionById(contributionId);
  if (!contribution || contribution.status !== 'pending') {
    return ctx.answerCallbackQuery('❌ Этот взнос уже не актуален.');
  }

  // Передаём ID как аргумент диалога (conversations v2 сериализует его сам)
  await ctx.conversation.enter('waitForScreenshot', contributionId);
  await ctx.answerCallbackQuery();
});

// ---------- Подтверждение / отклонение админом ----------
bot.callbackQuery(/^confirm:(\d+)$/, handleConfirm);
bot.callbackQuery(/^reject:(\d+)$/, handleReject);

// ---------- Общие команды ----------
bot.command('start', async (ctx) => {
  await ctx.reply('Привет! Я бот для учёта взносов.');
});

// ---------- Обработка ошибок ----------
bot.catch((err) => {
  console.error('❌ Ошибка бота:', err);
});

// ---------- Запуск ----------
async function main() {
  await initDatabase();
  console.log('🚀 Запускаем бота...');

  // Cron-задача: каждый день в 10:00
  cron.schedule('0 10 * * *', async () => {
    console.log('⏰ Запуск проверки должников');
    const today = new Date().toISOString().slice(0, 10);
    const debtors = getDebtors(today);
    for (const d of debtors) {
      const text = `${d.username || 'Пользователь'}, у вас просрочен взнос #${d.id} (${d.period}) на сумму ${d.amount} руб. до ${d.due_date}. Пожалуйста, оплатите и нажмите кнопку ниже.`;
      const keyboard = {
        inline_keyboard: [[{ text: '✅ Я оплатил', callback_data: `pay:${d.id}` }]],
      };
      try {
        await bot.api.sendMessage(d.user_id, text, { reply_markup: keyboard });
        incrementReminderCount(d.id);
        await new Promise(resolve => setTimeout(resolve, 100));
      } catch (err) {
        console.error(`Ошибка отправки напоминания пользователю ${d.user_id}:`, err);
      }
    }
  });

  await bot.start({ drop_pending_updates: true });
  console.log('✅ Бот запущен');
}

main();