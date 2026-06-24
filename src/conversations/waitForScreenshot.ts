import { MyContext } from '../types';
import { addReceipt } from '../database';
import { config } from '../config';

export async function waitForScreenshot(
  conversation: any,
  ctx: MyContext,
  contributionId: number
): Promise<void> {
  console.log('contributionId из аргумента:', contributionId);

  if (!contributionId) {
    await ctx.reply('❌ Ошибка: не найден взнос. Нажмите кнопку ещё раз.');
    return;
  }

  await ctx.reply('📸 Пожалуйста, отправьте скриншот перевода (фото или файл).');

  // Ждём фото или документ
  let response;
  try {
    response = await conversation.waitFor([':photo', ':document'], {
      otherwise: (innerCtx: MyContext) => {
        innerCtx.reply('❌ Пожалуйста, отправьте именно изображение или файл.');
      },
    });
  } catch (e) {
    console.error('Ошибка ожидания сообщения:', e);
    await ctx.reply('⏰ Время ожидания вышло. Попробуйте заново.');
    return;
  }

  let fileId: string | undefined;
  if (response.message?.photo) {
    fileId = response.message.photo[response.message.photo.length - 1].file_id;
  } else if (response.message?.document) {
    fileId = response.message.document.file_id;
  }

  if (!fileId) {
    await ctx.reply('❌ Не удалось получить файл. Попробуйте заново.');
    return;
  }

  // Сохраняем квитанцию
  let receiptId: number;
  try {
    receiptId = addReceipt(contributionId, fileId);
    console.log('Квитанция сохранена, receiptId:', receiptId);
  } catch (e) {
    console.error('Ошибка сохранения квитанции:', e);
    await ctx.reply('❌ Внутренняя ошибка. Попробуйте позже.');
    return;
  }

  // Клавиатура для админа
  const keyboard = {
    inline_keyboard: [
      [
        { text: '✅ Подтвердить', callback_data: `confirm:${receiptId}` },
        { text: '❌ Отклонить', callback_data: `reject:${receiptId}` },
      ],
    ],
  };

  const userMention = `@${response.from?.username || response.from?.id}`;
  const adminIds = config.ADMIN_IDS;

  for (const adminId of adminIds) {
    try {
      if (response.message?.photo) {
        await ctx.api.sendPhoto(adminId, fileId, {
          caption: `Новый чек от ${userMention} (взнос #${contributionId}).`,
          reply_markup: keyboard,
        });
      } else {
        await ctx.api.sendDocument(adminId, fileId, {
          caption: `Новый чек от ${userMention} (взнос #${contributionId}).`,
          reply_markup: keyboard,
        });
      }
    } catch (e) {
      console.error('Ошибка отправки админу:', e);
    }
  }

  await ctx.reply('✅ Скриншот отправлен администратору. Ожидайте подтверждения.');
}