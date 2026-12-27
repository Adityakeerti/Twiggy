import type { ChatMessage, Dish, Order, OrderPreview, ToolTraceEntry } from '../../shared/types.js';

export interface SessionState {
  lastRestaurantId?: string;
  lastRestaurantName?: string;
  lastAddedDishId?: string;
  lastAddedDishName?: string;
  lastAddedDishSpice?: number;
  pendingConfirmationId?: string;
  pendingTotal?: number;
  pendingRequiresHighValue?: boolean;
  highValueAcknowledgedStep?: boolean;
  lastOrderId?: string;
  awaitingClarification?: boolean;
}

export interface StreamEvent {
  type:
    | 'status'
    | 'tool_call'
    | 'tool_result'
    | 'token'
    | 'cart_update'
    | 'preview'
    | 'order'
    | 'done'
    | 'error';
  data: unknown;
}

export interface GenieResponse {
  message: ChatMessage;
  session_id: string;
  cart: unknown;
  active_order: Order | null;
  pending_preview: OrderPreview | null;
}

export interface McpToolInvoker {
  callTool(
    tool: string,
    args: Record<string, unknown>,
  ): Promise<{
    ok: boolean;
    data: Record<string, unknown>;
    error?: string;
    trace: ToolTraceEntry;
  }>;
  listToolNames(): Promise<string[]>;
  close(): Promise<void>;
}

export type StreamEmitter = (event: StreamEvent) => void;

export interface TurnOutput {
  text: string;
  toolCalls: ToolTraceEntry[];
  preview: OrderPreview | null;
  order: Order | null;
  dishes: Dish[];
  quickReplies: string[];
  clarifying: boolean;
  provider: string;
}
