import { MyContext } from '../types';
import {
  getContributionIdByReceiptId,
  getReceiptResponse,
  updateReceiptResponse,
  updateContributionStatus,
  getContributionById,
} from '../database';
import { config } from '../config';

// Проверка, является ли пользователь админом
const isAdmin = (ctx: MyContext) => config.ADMIN_IDS.includes(ctx.from?.id ?? 0);

export async function handleConfirm(ctx: MyContext) {
  if (!isAdmin(ctx)) return ctx.answerCallbackQuery('⛔ Только админ может подтверждать.');
  
  const receiptId = parseInt(ctx.match![1]);
  const contributionId = getContributionIdByReceiptId(receiptId);
  if (!contributionId) return ctx.answerCallbackQuery('❌ Квитанция не найдена.');

  // Идемпотентность: не обрабатываем уже закрытую квитанцию повторно
  // (важно при нескольких админах — у каждого своя копия кнопок).
  if (getReceiptResponse(receiptId) !== 'pending') {
    return ctx.answerCallbackQuery('Эта квитанция уже обработана.');
  }

  updateReceiptResponse(receiptId, 'confirmed');
  updateContributionStatus(contributionId, 'paid');

  const contribution = getContributionById(contributionId);
  if (contribution) {
    try {
      await ctx.api.sendMessage(contribution.user_id, '✅ Ваш платёж подтверждён! Спасибо.');
    } catch (e) {
      console.error('Не удалось уведомить пользователя:', e);
    }
  }

  // Убираем кнопки у сообщения админу
  try {
    await ctx.editMessageReplyMarkup({ reply_markup: undefined });
    const caption = ctx.msg?.caption ? `${ctx.msg.caption}\n\n✅ Подтверждено` : '✅ Подтверждено';
    await ctx.editMessageCaption({ caption });
  } catch (e) {
    // ignore
  }
  await ctx.answerCallbackQuery('Подтверждено');
}

export async function handleReject(ctx: MyContext) {
  if (!isAdmin(ctx)) return ctx.answerCallbackQuery('⛔ Только админ может отклонять.');
  
  const receiptId = parseInt(ctx.match![1]);
  const contributionId = getContributionIdByReceiptId(receiptId);
  if (!contributionId) return ctx.answerCallbackQuery('❌ Квитанция не найдена.');

  if (getReceiptResponse(receiptId) !== 'pending') {
    return ctx.answerCallbackQuery('Эта квитанция уже обработана.');
  }

  updateReceiptResponse(receiptId, 'rejected');
  // Возвращаем взнос в 'pending': напоминания возобновятся и юзер сможет
  // переотправить чек по той же deep-link кнопке.
  updateContributionStatus(contributionId, 'pending');

  const contribution = getContributionById(contributionId);
  if (contribution) {
    try {
      await ctx.api.sendMessage(contribution.user_id, '❌ Ваш платёж отклонён. Пожалуйста, свяжитесь с администратором.');
    } catch (e) {
      console.error('Не удалось уведомить пользователя:', e);
    }
  }

  try {
    await ctx.editMessageReplyMarkup({ reply_markup: undefined });
    const caption = ctx.msg?.caption ? `${ctx.msg.caption}\n\n❌ Отклонено` : '❌ Отклонено';
    await ctx.editMessageCaption({ caption });
  } catch (e) {}
  await ctx.answerCallbackQuery('Отклонено');
}