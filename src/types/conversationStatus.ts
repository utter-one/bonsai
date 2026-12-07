import type { ConversationState } from './conversationEvents';

/** Conversation states that are final — no status write may move a conversation out of them. */
export const TERMINAL_CONVERSATION_STATUSES = ['finished', 'failed', 'aborted'] as const satisfies readonly ConversationState[];

/** Conversation states in which normal processing may continue. */
export const ACTIVE_CONVERSATION_STATUSES = ['initialized', 'receiving_user_voice', 'processing_user_input', 'generating_response', 'awaiting_user_input'] as const satisfies readonly ConversationState[];

export type TerminalConversationStatus = (typeof TERMINAL_CONVERSATION_STATUSES)[number];

/** Returns true when the given status is one of the final conversation states. */
export function isTerminalConversationStatus(status: ConversationState): status is TerminalConversationStatus {
  return (TERMINAL_CONVERSATION_STATUSES as readonly ConversationState[]).includes(status);
}

/** Result of an atomic conversation status transition attempt. */
export type ConversationTransitionResult =
  | { transitioned: true; previousStatus: ConversationState; status: ConversationState }
  | { transitioned: false; reason: 'already_terminal'; previousStatus: ConversationState }
  | { transitioned: false; reason: 'not_found' };
