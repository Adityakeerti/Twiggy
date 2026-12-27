import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { ChatMessage, UserProfile } from '../../shared/types.js';
import type { CommerceService } from '../commerce.js';
import { detectLlmConfig, runLlmTurn } from './llm-runner.js';
import { createHttpMcpInvoker } from './mcp-client.js';
import { runLocalPlannerTurn } from './planner.js';
import type { GenieResponse, SessionState, StreamEmitter, TurnOutput } from './types.js';

export class GenieAgentService {
  constructor(
    private readonly db: DatabaseSync,
    private readonly commerce: CommerceService,
    private readonly getMcpUrl: () => string,
  ) {}

  getSession(userId: string, sessionId = 'default'): {
    state: SessionState;
    messages: ChatMessage[];
  } {
    const key = `${userId}:${sessionId}`;
    const row = this.db
      .prepare(`SELECT state_json, messages_json FROM chat_sessions WHERE id = ? AND user_id = ?`)
      .get(key, userId) as { state_json: string; messages_json: string } | undefined;

    if (!row) {
      return { state: {}, messages: [] };
    }
    return {
      state: JSON.parse(row.state_json || '{}') as SessionState,
      messages: JSON.parse(row.messages_json || '[]') as ChatMessage[],
    };
  }

  clearSession(userId: string, sessionId = 'default'): void {
    const key = `${userId}:${sessionId}`;
    this.db.prepare(`DELETE FROM chat_sessions WHERE id = ? AND user_id = ?`).run(key, userId);
  }

  private saveSession(
    userId: string,
    sessionId: string,
    state: SessionState,
    messages: ChatMessage[],
  ): void {
    const key = `${userId}:${sessionId}`;
    const now = new Date().toISOString();
    const trimmed = messages.slice(-60);
    this.db
      .prepare(
        `INSERT INTO chat_sessions (id, user_id, state_json, messages_json, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           state_json = excluded.state_json,
           messages_json = excluded.messages_json,
           updated_at = excluded.updated_at`,
      )
      .run(key, userId, JSON.stringify(state), JSON.stringify(trimmed), now);
  }

  async handleTurn(params: {
    user: UserProfile;
    bearerToken: string;
    message: string;
    sessionId?: string;
    emit?: StreamEmitter;
    forceLocalPlanner?: boolean;
  }): Promise<GenieResponse> {
    const sessionId = params.sessionId?.trim() || 'default';
    const { state, messages } = this.getSession(params.user.id, sessionId);

    const userMsg: ChatMessage = {
      id: `m_${crypto.randomUUID().slice(0, 8)}`,
      role: 'user',
      content: params.message,
      timestamp: new Date().toISOString(),
    };

    const mcpUrl = this.getMcpUrl();
    const invoker = await createHttpMcpInvoker(mcpUrl, params.bearerToken);

    let turn: TurnOutput;
    try {
      const llmConfig = params.forceLocalPlanner ? null : detectLlmConfig();
      if (llmConfig) {
        try {
          turn = await runLlmTurn({
            config: llmConfig,
            user: params.user,
            userText: params.message,
            history: messages,
            state,
            invoker,
            commerce: this.commerce,
            emit: params.emit,
          });
        } catch (err) {
          params.emit?.({
            type: 'status',
            data: `LLM provider unavailable (${err instanceof Error ? err.message : 'error'}); falling back to local MCP planner.`,
          });
          turn = await runLocalPlannerTurn({
            user: params.user,
            userText: params.message,
            state,
            invoker,
            commerce: this.commerce,
            emit: params.emit,
          });
        }
      } else {
        turn = await runLocalPlannerTurn({
          user: params.user,
          userText: params.message,
          state,
          invoker,
          commerce: this.commerce,
          emit: params.emit,
        });
      }
    } finally {
      await invoker.close();
    }

    // Stream response text in natural chunks for G1 streaming experience
    if (params.emit && turn.text) {
      const words = turn.text.split(/(\s+)/);
      for (let i = 0; i < words.length; i += 3) {
        params.emit({ type: 'token', data: words.slice(i, i + 3).join('') });
      }
    }

    const assistantMsg: ChatMessage = {
      id: `m_${crypto.randomUUID().slice(0, 8)}`,
      role: 'assistant',
      content: turn.text,
      timestamp: new Date().toISOString(),
      tool_calls: turn.toolCalls,
      preview: turn.preview,
      order: turn.order,
      quick_replies: turn.quickReplies,
      dishes: turn.dishes,
      clarifying: turn.clarifying,
      provider: turn.provider,
    };

    const nextMessages = [...messages, userMsg, assistantMsg];
    this.saveSession(params.user.id, sessionId, state, nextMessages);

    const cart = this.commerce.viewCart(params.user);
    const activeOrder =
      turn.order ??
      (state.lastOrderId ? safeGetOrder(this.commerce, params.user, state.lastOrderId) : null);

    const response: GenieResponse = {
      message: assistantMsg,
      session_id: sessionId,
      cart,
      active_order: activeOrder,
      pending_preview: turn.preview,
    };
    params.emit?.({ type: 'done', data: response });
    return response;
  }
}

function safeGetOrder(commerce: CommerceService, user: UserProfile, orderId: string) {
  try {
    return commerce.getOrder(user, orderId);
  } catch {
    return null;
  }
}
