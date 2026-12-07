import { inject, injectable } from 'tsyringe';
import type { ClientMessageHandler } from '../ClientMessageHandler';
import type { ClientMessageHandlerContext } from '../ClientMessageHandlerContext';
import { calEndConversationRequestSchema } from '../messages';
import type { CALEndConversationRequest, CALEndConversationResponse } from '../messages';
import { logger } from '../../utils/logger';
import { ChannelMessageHandler } from '../ClientMessageHandlerRegistry';
import { ConversationService } from '../../services/ConversationService';
import { SessionManager } from '../SessionManager';
import { NotFoundError, InvalidOperationError } from '../../errors';

/**
 * Handles end conversation requests.
 */
@ChannelMessageHandler('end_conversation', true, calEndConversationRequestSchema, 'conversation_control')
@injectable()
export class EndConversationHandler implements ClientMessageHandler<CALEndConversationRequest> {
  readonly messageType!: string;
  readonly requiresAuth!: boolean;

  constructor(@inject(SessionManager) private sessionManager: SessionManager,
    @inject(ConversationService) private conversationService: ConversationService) {}

  /**
   * Handles end conversation requests.
   */
  async handle(context: ClientMessageHandlerContext, message: CALEndConversationRequest): Promise<void> {
    logger.info({ sessionId: context.session?.id, conversationId: message.conversationId, correlationId: message.correlationId }, 'End conversation request received');

    try {
      const session = context.session;
      if (!session) {
        throw new NotFoundError('Session not found');
      }

      if (!session.conversationId || session.conversationId !== message.conversationId) {
        throw new InvalidOperationError('Conversation ID mismatch');
      }

      const runner = session.runner;
      if (!runner) {
        throw new InvalidOperationError('No active conversation runner');
      }

      const runtimeData = runner.getRuntimeData();
      const stageId = runtimeData?.stage?.id || '';
      const conversation = runtimeData?.conversation;
      const projectId = conversation?.projectId || '';

      // Claim the terminal transition before any lifecycle action, event, ack or detach.
      const finished = await this.conversationService.finishConversation(projectId, message.conversationId);
      if (!finished) {
        throw new InvalidOperationError('Conversation is already terminal');
      }

      // The runner is still attached, so the lifecycle action can stream its events to the client.
      await runner.executeEndLifecycleAction();

      // Save event and send WebSocket message BEFORE detaching conversation
      const eventData = { reason: 'client_requested', stageId, metadata: { currentVariables: conversation?.stageVars?.[stageId] || {} } };
      await this.conversationService.saveConversationEvent(projectId, message.conversationId, 'conversation_end', eventData, stageId);
      await session.clientConnection?.sendMessage({ type: 'conversation_event', conversationId: message.conversationId, eventType: 'conversation_end', eventData });

      await runner.finalizeTerminalState('finished', false);

      const response: CALEndConversationResponse = {
        type: 'end_conversation',
        conversationId: message.conversationId,
        success: true,
        correlationId: message.correlationId };
      context.send(response);

      await this.sessionManager.detachConversationFromSession(session.id);
      try {
        await session.clientConnection?.close();
      } catch { /* best effort */ }

      logger.info({ sessionId: session.id, conversationId: message.conversationId }, 'Conversation ended successfully');
    } catch (error) {
      logger.error({ error: error instanceof Error ? error.message : String(error), sessionId: context.session?.id, conversationId: message.conversationId }, 'Failed to end conversation');
      const response: CALEndConversationResponse = { 
        type: 'end_conversation', 
        success: false, 
        conversationId: message.conversationId,
        correlationId: message.correlationId,
        error: error instanceof Error ? error.message : 'Failed to end conversation' };
      context.send(response);
    }
  }
}
