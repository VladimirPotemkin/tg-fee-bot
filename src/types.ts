import { Context, SessionFlavor } from 'grammy';
import { ConversationFlavor } from '@grammyjs/conversations';

export interface SessionData {
  contributionId?: number;
}

export type MyContext = Context & ConversationFlavor<Context> & SessionFlavor<SessionData>;