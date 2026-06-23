import dotenv from "dotenv";
import path from "node:path";

// Загружаем .env из корня проекта
dotenv.config({ path: path.resolve(__dirname, "..", ".env") });

// Функция для обязательного получения переменной
function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(
      `❌ Обязательная переменная окружения "${name}" не задана.`,
    );
  }
  return value;
}

// Экспортируемый объект конфигурации
export const config = {
  BOT_TOKEN: requireEnv("BOT_TOKEN"),
  ADMIN_IDS: (process.env.ADMIN_IDS || "")
    .split(",")
    .map((id) => Number.parseInt(id.trim()))
    .filter((id) => !Number.isNaN(id)),
  DATABASE_PATH: process.env.DATABASE_PATH || "./data/bot.db",
};
