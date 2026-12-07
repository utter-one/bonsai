---
title: "Terminal conversation immutability — implementation handoff"
status: accepted
scope: base bonsai project, branch from dev; no database trigger
---

# Terminal conversation immutability — implementation handoff

## Context

Terminal statuses (`finished`, `failed`, `aborted`) are described as final in the docs and in the conversation lifecycle diagram, but that rule is **not** hard-enforced at the database write layer. Terminality exists in the general flow: the resume path checks it, the lifecycle action service filters on it, the timeout sweeper selects only active rows, and `abortConversation()` already uses a conditional update. Several writers can still overwrite a terminal row:

- `failConversation()` performs an unconditional update with no terminal check;
- `finishConversation()` uses a TOCTOU pre-read followed by an unguarded update;
- the runner's generic state saver writes status unconditionally;
- the runner's abort-on-action-effect path writes directly to the DB, bypassing the service;
- the end-of-conversation effect emits `conversation_aborted` but persists `finished`;
- the lifecycle action service skips its terminal check when `options.conversation` is supplied;
- `end_conversation` acknowledges success and detaches the session before calling `finishConversation()`;
- `run_action` acknowledges success before `executePendingTerminalAction()` completes;
- resume and max-silence paths emit events/actions before their unguarded status writes.

The old `fix/guard-finished-conversation-status` branch is not present in this checkout and is not part of the rollout. Implement everything on a new branch from `dev`.

## Confirmed semantics

The terminal conversation statuses are:

- `finished`
- `failed`
- `aborted`

All three are final. A conversation in any of these states is immutable **with respect to `status`**. No action, background job, handler or stale in-memory runner may move it back to an active state or replace it with another terminal status.

**Product assumption:** at most one user connection is attached to a conversation. Two simultaneous user connections to the same conversation are an invalid workflow and are out of scope — this change does not add code to arbitrate between them. The atomic guard still protects against independent code paths such as the timeout sweeper, deferred jobs and stale runner instances.

Decisions taken during review:

| Question | Decision |
|---|---|
| Invariant scope | **Status column only.** `stageVars`, `stageId`, `statusDetails`, `metadata` and `lastActivityAt` remain writable. |
| Refused client action result | **Websocket `success: false` + `error`**; no new `ignored` field in the contracts. External trigger keeps its `ignored: true` response but must use the canonical helper and must not claim success for a refused transition. |
| Database trigger | **No trigger.** All logic lives in application code; no migration. |
| Result API | Rich discriminated result from the primitive; boolean from the public finish/fail/abort wrappers; missing row still throws `NotFoundError`. |
| Lifecycle action ordering | **Claim first, then run the lifecycle action with a narrow internal post-transition exemption, then terminal event/close.** |
| Concurrent user connections | Invalid workflow, out of scope. No arbitration code. |
| Branching | New branch from `dev`; no rebase of an old fix branch. |

`failed` and `aborted` are **not** resumable in the current product. If that changes later, it must be a separate, explicitly designed feature with its own tests and documentation.

## Prerequisite fixes (separate commits, before the immutability work)

These are small, self-contained corrections in code that the main change will touch. Land them first so the main change starts from correct behaviour.

1. **Persist the finish reason.** `finishConversation(projectId, id, reason)` currently ignores `reason`. Set `statusDetails = reason` when `reason` is non-empty (do not overwrite details with the default `''`). Add a test.
2. **Fix the abort-effect status mismatch.** `handlePostResponseAction()` emits `conversation_aborted` but calls `changeState('finished')`. Change that branch to `changeState('aborted')`. `applyActionOutcome()` already writes `aborted` to the DB; this corrects the final in-memory/final state. Strengthen the existing integration test at `tests/integration/live/conversationRunner.test.ts` to assert the persisted status is `aborted`.

## Problems to fix

1. Terminality is checked in several places with duplicated inline arrays, but never as a single write-time invariant.
2. The SQL predicates in the old patch turn illegal transitions into silent no-ops while callers still believe the operation succeeded: in-memory status, gauges, recorder, sockets, lifecycle actions, events and success acks all proceed.
3. A pre-read check followed by an unguarded update in `finishConversation` and `failConversation` is race-prone; `failConversation` has no terminal check at all.
4. Lifecycle actions/events currently run before the status write in four flows, so a refused transition would still execute tools and emit events.
5. No tests exist for cross-status immutability or side-effect suppression on refusal.

## Required implementation

### 1. Define the invariant once

Add `src/types/conversationStatus.ts` exporting:

- `TERMINAL_CONVERSATION_STATUSES` as a const tuple containing `finished`, `failed`, `aborted`;
- `ACTIVE_CONVERSATION_STATUSES` (the complement, used by the timeout sweeper);
- `isTerminalConversationStatus(status: ConversationState)`.

Replace every inline terminal array and every `status === ... || status === ...` chain in `ConversationService`, `ConversationRunner`, `ConversationLifecycleActionService`, `ConversationTimeoutService`, the websocket handlers and `ExternalTriggerController` with the shared definition. Keep the `ConversationState` Zod union unchanged.

### 2. Add one atomic transition primitive in the conversation service

Add `transitionConversationStatus(projectId, id, nextStatus, options?)`, where `options` may carry `statusDetails`, `endingStageId` and `stageVars`. It must:

- perform a conditional `UPDATE ... SET status = ... WHERE projectId = ? AND id = ? AND status NOT IN (TERMINAL_CONVERSATION_STATUSES) RETURNING status`;
- use a conditional UPDATE so background jobs and stale runners cannot both claim the same transition;
- return a discriminated result:

```ts
type ConversationTransitionResult =
  | { transitioned: true; previousStatus: ConversationState; status: ConversationState }
  | { transitioned: false; reason: 'already_terminal'; previousStatus: ConversationState }
  | { transitioned: false; reason: 'not_found' };
```

Zero affected rows are resolved with one follow-up read so `not_found` can be distinguished from `already_terminal`. Missing rows remain an error at the public wrapper layer (`NotFoundError`), preserving today's behaviour.

Refactor every status writer to delegate to the primitive:

- `saveConversationState` (also returns the rich result so the runner can refresh stale in-memory state);
- `finishConversation` — returns `boolean`, sets `endingStageId` and the persisted reason;
- `failConversation` — returns `boolean`, sets `statusDetails` and `endingStageId`;
- `abortConversation` — returns `boolean`, keeps its existing contract;
- the runner's direct abort-on-action-effect write.

Keep `requireProjectNotArchived` where it is today. Do **not** route non-status writers (`stageId`, `stageVars`, `metadata`, `lastActivityAt`) through the primitive; status-only immutability means those keep working.

### 3. Make callers honour the result

- Split the runner's `changeState()` into a DB claim and `finalizeTerminalEffects()`. Update in-memory status, gauges, recorder and socket state only when the claim succeeded. On refusal, refresh status from the DB, log an ignored transition and stop processing.
- `markAsFailed()` must claim the `failed` transition first, then run `__conversation_fail`, emit `conversation_failed`, flush the recorder and close the connection only on success. Replace the current double write.
- `finishConversation` and `failConversation` must return `boolean`, with honest log messages.
- External/background callers treat `false` as an idempotent no-op: skip follow-up terminal events and success logs; local session cleanup may still run.
- The action-outcome applier stops the turn when an abort transition is refused.

### 4. Block status-changing actions before side effects, without breaking lifecycle streaming

A refused transition must not execute tools, lifecycle actions, events, recorder flushes, socket closes or success acks. But `__conversation_end` / `__conversation_abort` need a still-attached runner to stream their event messages, and today they run before the status write.

Resolution:

1. Claim the status transition atomically first.
2. If refused: log a no-op and skip everything else.
3. If succeeded: run the lifecycle action with a narrow internal option (working name `postTransitionSnapshot`) that bypasses the lifecycle service's terminal check **only for this call**. Normal calls still refuse terminal rows. Use the pre-transition snapshot for context building and state persistence.
4. Emit the terminal event.
5. Finalize runner state: in-memory status, gauge, recorder flush, close.
6. Handlers ack/detach only after finalization.

This applies to the timeout sweep, `end_conversation`, `run_action` terminal effects, resume and the max-silence path. Resume transitions to an active status, so it needs no exemption — just claim first, then emit `conversation_resume` and run `__conversation_resume`.

Client-triggered actions return `success: false` with an `error` when the claim is refused. External trigger keeps its existing `ignored: true` field but must not return `success: true` for a refused transition. Background jobs log a single no-op.

### 5. Documentation

The lifecycle diagram already shows the three terminal states correctly. Add an explicit immutability statement to `docs/guide/conversations.md`, document the `success: false` + `error` outcome for ignored websocket actions in `docs/api/conversations.md` and the websocket docs, and document that external trigger reports `ignored: true`.

### 6. Tests

- Unit tests for the canonical predicate.
- Service/integration tests proving each terminal status cannot be changed by the generic state saver, `finishConversation`, `failConversation`, `abortConversation` or the runner's abort-on-effect path.
- E2E tests proving `end_conversation`, `run_action`, external trigger, lifecycle actions and the timeout sweeper leave terminal conversations untouched and emit no new terminal/lifecycle events.
- Assertions that no side effects occur on a refused transition: no in-memory status change, no gauge change, no recorder flush, no socket close, no lifecycle action, no success ack.

Existing tests using a `finished` fixture for terminal protection must be extended to cover `failed` and `aborted` too.

## Acceptance criteria

- A terminal conversation cannot be moved to any other status through any code path, including background sweeps and stale runner instances.
- Terminality is defined in exactly one place in code and documented in the guides.
- Status-changing actions against terminal conversations are rejected before side effects, with an honest result returned to the caller.
- Lifecycle actions for a transition this caller just won still stream their events before the connection is closed.
- All existing conversation, timeout, websocket and external-trigger suites still pass, plus the new immutability tests.
- Build passes with no new lint or type errors.

## Branching / rollout

1. Create a branch from `dev`.
2. Land the two prerequisite fixes as separate commits.
3. Implement the invariant, primitive, runner/handler changes, docs and tests.
4. No migration and no database trigger.
5. Verify with `npm run build`, `npm run test:unit`, `npm run test:integration` and `npm run test:e2e` before merging to `dev`.
