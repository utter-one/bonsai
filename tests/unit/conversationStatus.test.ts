import 'reflect-metadata';
import { expect } from 'chai';
import {
  ACTIVE_CONVERSATION_STATUSES,
  TERMINAL_CONVERSATION_STATUSES,
  isTerminalConversationStatus,
} from '../../src/types/conversationStatus';

describe('conversation status helpers', () => {
  it('classifies exactly the three terminal statuses', () => {
    expect([...TERMINAL_CONVERSATION_STATUSES]).to.deep.equal(['finished', 'failed', 'aborted']);
    for (const status of TERMINAL_CONVERSATION_STATUSES) {
      expect(isTerminalConversationStatus(status)).to.equal(true);
    }
    for (const status of ACTIVE_CONVERSATION_STATUSES) {
      expect(isTerminalConversationStatus(status)).to.equal(false);
    }
  });

  it('partitions the full conversation state union', () => {
    const all = [...ACTIVE_CONVERSATION_STATUSES, ...TERMINAL_CONVERSATION_STATUSES];
    expect(new Set(all).size).to.equal(8);
  });
});
