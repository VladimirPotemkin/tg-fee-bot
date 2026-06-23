import { Bot } from "grammy";
import { config } from "./config";
import {
  initDatabase,
  addUser,
  getAllUsers,
  addContribution,
  getDebtors,
  getContributionsByUser,
} from "./database";

const bot = new Bot(config.BOT_TOKEN);

const isAdmin = (ctx: any) => {
  const userId = ctx.from?.id;
  return config.ADMIN_IDS.includes(userId);
};

const adminOnly = async (ctx: any, next: any) => {
  if (!isAdmin(ctx)) {
    await ctx.reply("⛔ У вас нет прав для выполнения этой команды.");
    return;
  }
  await next();
};

// Отладочный middleware
bot.use(async (ctx, next) => {
  console.log("📩 Получено обновление:", ctx.update.update_id);
  await next();
});

bot.command("add_user", adminOnly, async (ctx) => {
  const args = ctx.match?.trim();
  if (!args) return ctx.reply("Использование: /add_user <user_id>");

  const userId = Number.parseInt(args);
  if (Number.isNaN(userId))
    return ctx.reply("❌ ID пользователя должен быть числом.");

  addUser(userId, "", ""); // username и first_name пока пустые, можно дополнить потом
  await ctx.reply(`✅ Пользователь ${userId} добавлен в базу.`);
});

bot.command("add_fee", adminOnly, async (ctx) => {
  const parts = ctx.match?.trim().split(/\s+/);
  if (!parts || parts.length < 4) {
    return ctx.reply(
      "Использование: /add_fee <user_id> <сумма> <период> <дата_дедлайна (YYYY-MM-DD)>",
    );
  }

  const userId = Number.parseInt(parts[0]);
  if (Number.isNaN(userId))
    return ctx.reply("❌ Первый параметр — числовой ID пользователя.");

  const amount = Number.parseFloat(parts[1]);
  if (Number.isNaN(amount) || amount <= 0)
    return ctx.reply("❌ Сумма должна быть положительным числом.");

  const period = parts[2];
  const dueDate = parts[3]; // простая проверка формата (можно улучшить)

  try {
    const contributionId = addContribution(userId, period, amount, dueDate);
    await ctx.reply(
      `✅ Взнос #${contributionId} добавлен:\nПользователь: ${userId}\nСумма: ${amount}\nПериод: ${period}\nДедлайн: ${dueDate}`,
    );
  } catch (e) {
    await ctx.reply(
      "❌ Ошибка при добавлении взноса. Возможно, пользователь не найден.",
    );
    console.error(e);
  }
});

bot.command("list_users", adminOnly, async (ctx) => {
  const users = getAllUsers();
  if (users.length === 0) return ctx.reply("Пока нет ни одного пользователя.");

  const list = users
    .map((u) => `• \`${u.user_id}\` — @${u.username || "без username"}`)
    .join("\n");
  await ctx.reply(`📋 Список пользователей:\n${list}`, {
    parse_mode: "Markdown",
  });
});

bot.command("debtors", adminOnly, async (ctx) => {
  const today = new Date().toISOString().slice(0, 10);
  const debtors = getDebtors(today);

  if (debtors.length === 0) return ctx.reply("✅ Все взносы оплачены вовремя.");

  const list = debtors
    .map((d) => {
      return `• @${d.username || d.user_id}: взнос #${d.id}, сумма ${d.amount} (период ${d.period}), просрочен до ${d.due_date}, напоминаний: ${d.reminder_count}`;
    })
    .join("\n");

  await ctx.reply(`⚠️ Должники на ${today}:\n${list}`);
});

bot.command("user_status", adminOnly, async (ctx) => {
  const args = ctx.match?.trim();
  if (!args) return ctx.reply("Использование: /user_status <user_id>");

  const userId = Number.parseInt(args);
  if (Number.isNaN(userId))
    return ctx.reply("❌ ID пользователя должен быть числом.");

  const contributions = getContributionsByUser(userId);
  if (contributions.length === 0)
    return ctx.reply(`Пользователь ${userId} не имеет взносов.`);

  const list = contributions
    .map((c) => {
      const statusEmoji =
        c.status === "paid" ? "✅" : c.status === "rejected" ? "❌" : "⏳";
      return `${statusEmoji} #${c.id} | ${c.amount} руб. | ${c.period} | до ${c.due_date} | напоминаний: ${c.reminder_count}`;
    })
    .join("\n");

  await ctx.reply(`📊 Взносы пользователя ${userId}:\n${list}`);
});

bot.command("start", async (ctx) => {
  await ctx.reply("Привет! Я бот для учёта взносов.");
});

bot.catch((err) => {
  console.error("❌ Ошибка бота:", err);
});

// Инициализация БД и запуск long polling
async function main() {
  await initDatabase();
  console.log("🚀 Запускаем бота...");
  await bot.start({ drop_pending_updates: true });
  console.log("✅ Бот запущен и слушает сообщения");
}

main();
