import type {
  CartView,
  ChatMessage,
  Diet,
  Dish,
  GroupOrder,
  Order,
  OrderPreview,
  Restaurant,
  ToolTraceEntry,
  UserProfile,
} from '../shared/types';

const TOKEN_KEY = 'twiggy_token';

export function getStoredToken(): string | null {
  return localStorage.getItem(TOKEN_KEY);
}

export function setStoredToken(token: string | null): void {
  if (token) localStorage.setItem(TOKEN_KEY, token);
  else localStorage.removeItem(TOKEN_KEY);
}

export class ApiError extends Error {
  public readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

async function apiFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  const token = getStoredToken();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...((init.headers as Record<string, string>) ?? {}),
  };
  if (token) headers.Authorization = `Bearer ${token}`;

  const res = await fetch(path, { ...init, headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new ApiError(data.error || `Request failed (${res.status})`, res.status);
  }
  return data as T;
}

export const api = {
  health: () => apiFetch<{ status: string; restaurants: number; dishes: number; agent_provider: string }>('/api/health'),
  signup: (payload: {
    email: string;
    password: string;
    name: string;
    city: string;
    diet: Diet;
    allergens: string[];
    budget: number;
  }) => apiFetch<{ token: string; user: UserProfile }>('/api/auth/signup', { method: 'POST', body: JSON.stringify(payload) }),
  login: (payload: { email: string; password: string }) =>
    apiFetch<{ token: string; user: UserProfile }>('/api/auth/login', { method: 'POST', body: JSON.stringify(payload) }),
  demoLogin: () =>
    apiFetch<{ token: string; user: UserProfile; demo_credentials: { email: string; password: string } }>('/api/auth/demo', { method: 'POST' }),
  evalToken: (payload: { diet: Diet; allergens: string[]; city: string; budget: number; name?: string }) =>
    apiFetch<{ token: string; user: UserProfile }>('/api/eval/token', { method: 'POST', body: JSON.stringify(payload) }),
  logout: () => apiFetch('/api/auth/logout', { method: 'POST' }),
  me: () => apiFetch<{ user: UserProfile }>('/api/me'),
  updateProfile: (patch: Partial<Pick<UserProfile, 'name' | 'city' | 'address' | 'diet' | 'allergens' | 'budget'>>) =>
    apiFetch<{ user: UserProfile }>('/api/me', { method: 'PATCH', body: JSON.stringify(patch) }),
  preferences: () =>
    apiFetch<{
      total_orders: number;
      favorite_restaurants: Array<{ restaurant_id: string; restaurant_name: string; count: number }>;
      usual_dishes: Array<{ dish_id: string; name: string; restaurant_id: string; restaurant_name: string; count: number; unit_price: number }>;
      avg_spice_level: number | null;
    }>('/api/me/preferences'),
  suggestions: () =>
    apiFetch<{ slot: string; greeting: string; dishes: Array<Dish & { eta_minutes: number; restaurant_cuisine: string }> }>('/api/suggestions'),
  restaurants: (params: Record<string, string | number | boolean | undefined> = {}) => {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== '') qs.set(k, String(v));
    }
    return apiFetch<{ count: number; restaurants: Restaurant[] }>(`/api/restaurants?${qs.toString()}`);
  },
  menu: (restaurantId: string, safeOnly = false) =>
    apiFetch<{ restaurant: Restaurant; dishes: Dish[]; total_dishes: number; filtered_out_unsafe: number }>(
      `/api/restaurants/${encodeURIComponent(restaurantId)}/menu?safe_only=${safeOnly}`,
    ),
  cart: () => apiFetch<{ cart: CartView }>('/api/cart'),
  addToCart: (dish_id: string, quantity = 1, opts?: { clear_existing?: boolean; replace_quantity?: boolean }) =>
    apiFetch<{ cart: CartView }>('/api/cart/items', {
      method: 'POST',
      body: JSON.stringify({ dish_id, quantity, ...opts }),
    }),
  updateCartQty: (dishId: string, quantity: number) =>
    apiFetch<{ cart: CartView }>(`/api/cart/items/${encodeURIComponent(dishId)}`, {
      method: 'PATCH',
      body: JSON.stringify({ quantity }),
    }),
  removeCartItem: (dishId: string) =>
    apiFetch<{ cart: CartView }>(`/api/cart/items/${encodeURIComponent(dishId)}`, { method: 'DELETE' }),
  clearCart: () => apiFetch<{ cart: CartView }>('/api/cart', { method: 'DELETE' }),
  previewOrder: () => apiFetch<{ preview: OrderPreview }>('/api/orders/preview', { method: 'POST', body: '{}' }),
  placeOrder: (confirmation_id: string, acknowledge_high_value = false) =>
    apiFetch<{ order: Order }>('/api/orders', {
      method: 'POST',
      body: JSON.stringify({ confirmation_id, acknowledge_high_value }),
    }),
  orders: () => apiFetch<{ orders: Order[] }>('/api/orders'),
  cancelOrder: (orderId: string) =>
    apiFetch<{ order: Order }>(`/api/orders/${encodeURIComponent(orderId)}/cancel`, { method: 'POST', body: '{}' }),
  advanceOrder: (orderId: string) =>
    apiFetch<{ order: Order }>(`/api/orders/${encodeURIComponent(orderId)}/advance`, { method: 'POST' }),
  history: () =>
    apiFetch<{ session_id: string; messages: ChatMessage[]; pending_confirmation_id: string | null }>('/api/agent/history'),
  clearHistory: () => apiFetch('/api/agent/history', { method: 'DELETE' }),
  createGroupOrder: (restaurant_id: string) =>
    apiFetch<{ group: GroupOrder }>('/api/group-orders', {
      method: 'POST',
      body: JSON.stringify({ restaurant_id }),
    }),
  getGroupOrder: (code: string) => apiFetch<{ group: GroupOrder }>(`/api/group-orders/${encodeURIComponent(code)}`),
  addGroupItem: (code: string, payload: { member_name: string; dish_id: string; quantity: number }) =>
    apiFetch<{ group: GroupOrder }>(`/api/group-orders/${encodeURIComponent(code)}/items`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
};

export interface ChatStreamHandlers {
  onToolCall?: (tool: string, args: Record<string, unknown>) => void;
  onToolResult?: (trace: ToolTraceEntry) => void;
  onToken?: (chunk: string) => void;
  onCart?: (cart: CartView) => void;
  onPreview?: (preview: OrderPreview) => void;
  onOrder?: (order: Order) => void;
  onDone?: (payload: {
    message: ChatMessage;
    cart: CartView;
    active_order: Order | null;
    pending_preview: OrderPreview | null;
  }) => void;
  onError?: (err: string) => void;
}

export async function streamChat(message: string, handlers: ChatStreamHandlers): Promise<void> {
  const token = getStoredToken();
  const res = await fetch('/api/agent/chat?stream=1', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ message }),
  });

  if (!res.ok || !res.body) {
    const errText = await res.text().catch(() => `HTTP ${res.status}`);
    handlers.onError?.(errText);
    return;
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    const blocks = buffer.split('\n\n');
    buffer = blocks.pop() ?? '';

    for (const block of blocks) {
      let eventType = 'message';
      let dataLine = '';
      for (const line of block.split('\n')) {
        if (line.startsWith('event:')) eventType = line.slice(6).trim();
        if (line.startsWith('data:')) dataLine += line.slice(5).trim();
      }
      if (!dataLine) continue;
      let parsed: unknown;
      try {
        parsed = JSON.parse(dataLine);
      } catch {
        continue;
      }

      if (eventType === 'tool_call') {
        const d = parsed as { tool: string; args: Record<string, unknown> };
        handlers.onToolCall?.(d.tool, d.args);
      } else if (eventType === 'tool_result') {
        handlers.onToolResult?.(parsed as ToolTraceEntry);
      } else if (eventType === 'token') {
        handlers.onToken?.(String(parsed));
      } else if (eventType === 'cart_update') {
        handlers.onCart?.(parsed as CartView);
      } else if (eventType === 'preview') {
        handlers.onPreview?.(parsed as OrderPreview);
      } else if (eventType === 'order') {
        handlers.onOrder?.(parsed as Order);
      } else if (eventType === 'done') {
        handlers.onDone?.(parsed as Parameters<NonNullable<ChatStreamHandlers['onDone']>>[0]);
      } else if (eventType === 'error') {
        handlers.onError?.((parsed as { error?: string }).error ?? 'Stream error');
      }
    }
  }
}
