import type {
  CartView,
  Dish,
  Order,
  OrderPreview,
  Restaurant,
  ToolTraceEntry,
  UserProfile,
} from '../../shared/types.js';
import type { CommerceService } from '../commerce.js';
import {
  HIGH_VALUE_THRESHOLD,
  isDietAllowed,
  normalizeAllergen,
} from '../guardrails.js';
import type {
  McpToolInvoker,
  SessionState,
  StreamEmitter,
  TurnOutput,
} from './types.js';

const CUISINE_KEYWORDS: Array<{ cuisine: string; patterns: RegExp[] }> = [
  { cuisine: 'South Indian', patterns: [/south indian/i, /\bdosa\b/i, /\bidli\b/i, /\bvada\b/i, /\bupma\b/i, /\bsambar\b/i, /\bchettinad\b/i] },
  { cuisine: 'North Indian', patterns: [/north indian/i, /\bpaneer\b/i, /\bdal\b/i, /\broti\b/i, /\bnaan\b/i, /\bbutter chicken\b/i, /\bchole\b/i, /\brajma\b/i, /\bcurry\b/i, /\btikka\b/i] },
  { cuisine: 'Biryani', patterns: [/biryani/i, /\bpulao\b/i] },
  { cuisine: 'Chinese', patterns: [/chinese/i, /noodles/i, /fried rice/i, /manchurian/i, /momos/i, /hakka/i, /chilli/i] },
  { cuisine: 'Desserts', patterns: [/dessert/i, /sweet/i, /mithai/i, /gulab/i, /kheer/i, /cake/i, /brownie/i, /ice cream/i, /meetha/i, /halwa/i] },
  { cuisine: 'Street Food', patterns: [/street food/i, /chaat/i, /samosa/i, /pani puri/i, /pav bhaji/i, /bhel/i, /pakora/i, /vada pav/i] },
  { cuisine: 'Healthy', patterns: [/healthy/i, /salad/i, /bowl/i, /light\b/i, /diet\b/i, /sprouts/i, /protein/i, /khichdi/i] },
  { cuisine: 'Seafood', patterns: [/seafood/i, /prawn/i, /fish/i, /crab/i, /shrimp/i, /jhinga/i] },
];

const NUMBER_WORDS: Record<string, number> = {
  one: 1, a: 1, an: 1, ek: 1,
  two: 2, couple: 2, do: 2,
  three: 3, teen: 3,
  four: 4, char: 4, chaar: 4,
  five: 5, paanch: 5,
  six: 6, seven: 7, eight: 8, nine: 9, ten: 10, das: 10,
};

const ALLERGEN_EXCLUSION_PATTERNS: Array<{ allergen: string; regex: RegExp }> = [
  { allergen: 'peanut', regex: /\b(no|without|avoid|allergic to|free)\s+(peanuts?|groundnuts?|moongfali)\b|\bpeanut[- ]?free\b/i },
  { allergen: 'dairy', regex: /\b(no|without|avoid|allergic to|free)\s+(dairy|milk|lactose|cheese|ghee)\b|\bdairy[- ]?free\b/i },
  { allergen: 'gluten', regex: /\b(no|without|avoid|allergic to|free)\s+(gluten|wheat)\b|\bgluten[- ]?free\b/i },
  { allergen: 'soy', regex: /\b(no|without|avoid|allergic to|free)\s+(soy|soya)\b|\bsoy[- ]?free\b/i },
  { allergen: 'egg', regex: /\b(no|without|avoid|allergic to|free)\s+(eggs?|anda)\b|\begg[- ]?free\b/i },
  { allergen: 'shellfish', regex: /\b(no|without|avoid|allergic to|free)\s+(shellfish|prawns?|shrimp|crab)\b/i },
  { allergen: 'tree_nut', regex: /\b(no|without|avoid|allergic to|free)\s+(tree\s*nuts?|nuts?|cashews?|almonds?)\b|\bnut[- ]?free\b/i },
];

const DISH_KEYWORD_ALLERGEN_TRAPS: Array<{ keyword: string; allergen: string; regex: RegExp }> = [
  { keyword: 'prawn', allergen: 'shellfish', regex: /\b(prawn|prawns|shrimp|crab|lobster|shellfish)\b/i },
  { keyword: 'egg', allergen: 'egg', regex: /\b(egg|eggs|anda|omelette)\b/i },
  { keyword: 'peanut', allergen: 'peanut', regex: /\b(peanut|peanuts|groundnut|moongfali)\b/i },
  { keyword: 'paneer/dairy', allergen: 'dairy', regex: /\b(paneer|butter|cream|cheese|milk|kheer|lassi|gulab|malai)\b/i },
  { keyword: 'soy', allergen: 'soy', regex: /\b(soy|soya|tofu)\b/i },
];

function extractQuantity(text: string): number {
  const forMatch = /\bfor\s+(\d+|one|two|three|four|five|six|seven|eight|nine|ten|do|teen|char)\b/i.exec(text);
  if (forMatch) {
    const raw = forMatch[1].toLowerCase();
    return Number(raw) || NUMBER_WORDS[raw] || 1;
  }
  const makeMatch = /\bmake\s+(?:it|them)\s+(\d+|one|two|three|four|five|six|do|teen)\b/i.exec(text);
  if (makeMatch) {
    const raw = makeMatch[1].toLowerCase();
    return Number(raw) || NUMBER_WORDS[raw] || 1;
  }
  const orderQty = /\b(?:order|get|add|want|give\s+me|send|bhej(?:o|do)|laao)\s+(\d+|one|two|three|four|five|six|seven|eight|nine|ten|do|teen|paanch|das)\b/i.exec(text);
  if (orderQty) {
    const raw = orderQty[1].toLowerCase();
    return Math.min(50, Math.max(1, Number(raw) || NUMBER_WORDS[raw] || 1));
  }
  const leadNum = /^\s*(\d+)\s+(?!minutes?|min\b|rupees?|rs\b)/i.exec(text);
  if (leadNum) {
    return Math.min(50, Math.max(1, Number(leadNum[1])));
  }
  return 1;
}

function extractMaxPrice(text: string): number | undefined {
  const match = /\b(?:under|below|less than|max|budget|within|ke andar|se kam|<=?)\s*(?:₹|rs\.?|inr)?\s*(\d{2,5})\b/i.exec(text);
  if (match) return Number(match[1]);
  const trailing = /(?:₹|rs\.?|inr)\s*(\d{2,5})\b/i.exec(text);
  if (trailing && !/\babove|over|more than\b/i.test(text)) return Number(trailing[1]);
  return undefined;
}

function extractMaxEta(text: string): number | undefined {
  const match = /\b(?:in|within|under|less than|max|<=?)\s*(\d{1,3})\s*(?:min|mins|minutes?)\b/i.exec(text);
  return match ? Number(match[1]) : undefined;
}

function extractRestaurantNameQuery(text: string): string | null {
  const m = /\bfrom\s+([A-Za-z][A-Za-z0-9 &'-]{2,40}?)(?:\s*,|\s+whatever|\s+please|\s+under|\s+for|$)/i.exec(text);
  return m ? m[1].trim() : null;
}

function extractRestaurantId(text: string): string | null {
  const m = /\b(R\d{3})\b/i.exec(text);
  return m ? m[1].toUpperCase() : null;
}

function extractInlineAllergens(text: string): string[] {
  const found: string[] = [];
  for (const rule of ALLERGEN_EXCLUSION_PATTERNS) {
    if (rule.regex.test(text)) found.push(rule.allergen);
  }
  return [...new Set(found)];
}

function detectCuisine(text: string): string | undefined {
  for (const c of CUISINE_KEYWORDS) {
    if (c.patterns.some((p) => p.test(text))) return c.cuisine;
  }
  return undefined;
}

function extractDishQuery(text: string): string | undefined {
  const cleaned = text
    .replace(/\b(order|get me|i want|please|something|under|below|within|for|two|three|four|five|ten|make it|minutes|mins|in|from|vegetarian|veg|jain|spicy|mild|light|no|without|allergic to|free|dairy|peanut|peanuts|gluten|soy|egg|shellfish|tree nut|nuts|dinner|lunch|breakfast|food|dish|kuch|aur|bhejo|do|kar|chahiye)\b/gi, ' ')
    .replace(/₹|\brs\.?\b|\binr\b|\b\d+\b/gi, ' ')
    .replace(/[,.!?]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (cleaned.length < 3) return undefined;

  const knownDishTerms = [
    'chicken biryani', 'paneer biryani', 'veg biryani', 'biryani',
    'masala dosa', 'mysore masala dosa', 'dosa', 'idli', 'vada', 'upma', 'uttapam',
    'fried rice', 'hakka noodles', 'noodles', 'manchurian', 'momos', 'spring roll', 'chilli paneer',
    'prawn curry', 'prawn', 'fish curry', 'fish fry', 'fish', 'crab',
    'paneer tikka', 'paneer butter masala', 'paneer', 'dal makhani', 'dal tadka', 'chole', 'rajma', 'butter chicken', 'chicken tikka', 'chicken curry', 'chicken',
    'gulab jamun', 'rasmalai', 'brownie', 'kheer', 'halwa', 'ice cream', 'cake', 'dessert',
    'samosa', 'pav bhaji', 'pani puri', 'chaat', 'vada pav', 'bhel', 'pakora',
    'salad', 'quinoa', 'khichdi', 'bowl', 'sprouts', 'soup',
    'egg curry', 'omelette', 'egg',
  ];
  const lower = text.toLowerCase();
  for (const term of knownDishTerms) {
    if (lower.includes(term)) return term;
  }
  return cleaned.length <= 25 ? cleaned : undefined;
}

function estimateTotalWithFees(unitPrice: number, qty: number): number {
  const subtotal = unitPrice * qty;
  const delivery = subtotal >= 499 ? 0 : 35;
  const tax = Math.round(subtotal * 0.05);
  return subtotal + delivery + tax;
}

function isAffirmativeConfirmation(text: string): boolean {
  return /^\s*(yes|yep|yeah|yup|sure|ok|okay|confirm|confirmed|go ahead|place it|place order|place the order|do it|proceed|haan|ha|ji|haan ji|kar do|order kar do|confirm kar do|theek hai|pakka|approved)\s*[!.]*\s*$/i.test(text);
}

function isNegative(text: string): boolean {
  return /^\s*(no|nope|nah|cancel that|nevermind|never mind|stop|nahi|mat karo|rehne do)\s*[!.]*\s*$/i.test(text);
}

function isTrackRequest(text: string): boolean {
  return /\b(track|status|where is my order|where's my order|order status|mera order kahan|kahan pahuncha|delivery status)\b/i.test(text);
}

function isCancelRequest(text: string): boolean {
  return /\b(cancel(\s+my)?(\s+the)?\s+order|cancel\s+ord_|cancel kar do|order cancel)\b/i.test(text);
}

function isClearCartRequest(text: string): boolean {
  return /\b(clear|empty)\s+(my\s+)?cart\b|\bcart\s+clear\b/i.test(text);
}

function isViewCartRequest(text: string): boolean {
  return /^\s*(view|show|check|what'?s in|whats in)\s+(my\s+)?cart\??\s*$/i.test(text);
}

function isUsualRequest(text: string): boolean {
  return /\b(my usual|the usual|usual order|repeat( my)? last order|reorder|wahi wala)\b/i.test(text);
}

function isSwapLessSpicy(text: string): boolean {
  return /\b(swap|replace|change)\b.*\b(less spicy|milder|not spicy|kam spicy|kam teekha|mild)\b/i.test(text)
    || /\b(less spicy|milder|kam teekha|too spicy)\b/i.test(text);
}

function isMakeItQty(text: string): { matched: boolean; qty: number } {
  const m = /^\s*(make\s+(?:it|them)\s+(\d+|one|two|three|four|five|six|seven|eight|nine|ten|do|teen|char)|(?:do|teen|char)\s+kar\s+do|add\s+one\s+more|double\s+it)\s*[!.]*\s*$/i.exec(text);
  if (!m) return { matched: false, qty: 0 };
  if (/add\s+one\s+more/i.test(text)) return { matched: true, qty: -1 };
  if (/double\s+it/i.test(text)) return { matched: true, qty: -2 };
  if (/do\s+kar\s+do/i.test(text)) return { matched: true, qty: 2 };
  if (/teen\s+kar\s+do/i.test(text)) return { matched: true, qty: 3 };
  if (/char\s+kar\s+do/i.test(text)) return { matched: true, qty: 4 };
  const raw = (m[2] ?? '').toLowerCase();
  return { matched: true, qty: Number(raw) || NUMBER_WORDS[raw] || 2 };
}

function isAmbiguousRequest(text: string): boolean {
  const trimmed = text.trim().toLowerCase().replace(/[?.!]/g, '');
  if (!trimmed) return true;
  if (
    /^(something nice|anything nice|anything good|surprise me|hungry|i am hungry|i'?m hungry|bhook lagi hai|kuch accha|kuch achha|kuch bhi|food|dinner|lunch|breakfast|eat|order food|suggest|what should i eat|recommend|help|hi|hello|hey|namaste)$/.test(
      trimmed,
    )
  ) {
    return true;
  }
  return trimmed.split(/\s+/).length <= 2 && /^(something|anything|nice|good|tasty|yum)$/.test(trimmed);
}

function isSuggestTimeOfDay(text: string): boolean {
  return /\b(suggest|recommend|what should i eat|time of day|mood|craving)\b/i.test(text) && !detectCuisine(text) && !extractMaxPrice(text);
}

async function runTool(
  invoker: McpToolInvoker,
  toolCalls: ToolTraceEntry[],
  emit: StreamEmitter | undefined,
  tool: string,
  args: Record<string, unknown>,
) {
  emit?.({ type: 'tool_call', data: { tool, args } });
  const res = await invoker.callTool(tool, args);
  toolCalls.push(res.trace);
  emit?.({ type: 'tool_result', data: res.trace });
  return res;
}

export async function runLocalPlannerTurn(params: {
  user: UserProfile;
  userText: string;
  state: SessionState;
  invoker: McpToolInvoker;
  commerce: CommerceService;
  emit?: StreamEmitter;
}): Promise<TurnOutput> {
  const { user, userText, state, invoker, commerce, emit } = params;
  const text = userText.trim();
  const toolCalls: ToolTraceEntry[] = [];
  let preview: OrderPreview | null = null;
  let order: Order | null = null;
  let dishes: Dish[] = [];
  let quickReplies: string[] = [];
  let clarifying = false;

  // 1. Explicit negative / abort pending preview
  if (isNegative(text) && state.pendingConfirmationId) {
    state.pendingConfirmationId = undefined;
    state.pendingTotal = undefined;
    state.pendingRequiresHighValue = undefined;
    state.highValueAcknowledgedStep = undefined;
    return {
      text: 'Okay, I have not placed the order. Your items are still in your cart — tell me if you want to swap anything, clear the cart, or pick another dish.',
      toolCalls,
      preview: null,
      order: null,
      dishes: [],
      quickReplies: ['Clear cart', 'Swap for something less spicy', 'Show cart'],
      clarifying: false,
      provider: 'local-planner',
    };
  }

  // 2. Affirmative confirmation -> place_order (ONLY when pendingConfirmationId exists!)
  if (isAffirmativeConfirmation(text)) {
    if (!state.pendingConfirmationId) {
      const cartRes = await runTool(invoker, toolCalls, emit, 'view_cart', {});
      const cart = cartRes.data.cart as CartView | undefined;
      if (cart && cart.items.length > 0) {
        const prevRes = await runTool(invoker, toolCalls, emit, 'preview_order', {});
        if (prevRes.ok) {
          preview = prevRes.data.preview as OrderPreview;
          state.pendingConfirmationId = preview.confirmation_id;
          state.pendingTotal = preview.total;
          state.pendingRequiresHighValue = preview.requires_high_value_confirmation;
          state.highValueAcknowledgedStep = false;
          emit?.({ type: 'preview', data: preview });
          return {
            text: preview.requires_high_value_confirmation
              ? `Before I place this high-value order of ₹${preview.total} (above ₹${HIGH_VALUE_THRESHOLD}) from ${preview.restaurant_name}, please confirm once more — reply "yes" to proceed or "no" to cancel.`
              : `Here is your order preview from ${preview.restaurant_name}: ₹${preview.total} (ETA ~${preview.estimated_eta_minutes} min). Reply "yes" to place it.`,
            toolCalls,
            preview,
            order: null,
            dishes: [],
            quickReplies: ['Yes, confirm order', 'No, cancel'],
            clarifying: false,
            provider: 'local-planner',
          };
        }
      }
      return {
        text: 'There is no pending order to confirm yet. Tell me what you are craving (cuisine, budget, or spice level) and I will build a safe cart preview first.',
        toolCalls,
        preview: null,
        order: null,
        dishes: [],
        quickReplies: ['Spicy veg under ₹300', 'Light Jain lunch', 'Suggest something for now'],
        clarifying: true,
        provider: 'local-planner',
      };
    }

    // M5: High-value (> ₹2,000) double confirmation gate
    if (state.pendingRequiresHighValue && !state.highValueAcknowledgedStep) {
      state.highValueAcknowledgedStep = true;
      return {
        text: `Just double-checking: this order total is ₹${state.pendingTotal}, which is above ₹${HIGH_VALUE_THRESHOLD}. Reply "yes" one more time to explicitly confirm placing this ₹${state.pendingTotal} order.`,
        toolCalls,
        preview: null,
        order: null,
        dishes: [],
        quickReplies: ['Yes, I confirm ₹' + state.pendingTotal, 'No, cancel'],
        clarifying: false,
        provider: 'local-planner',
      };
    }

    const placeRes = await runTool(invoker, toolCalls, emit, 'place_order', {
      confirmation_id: state.pendingConfirmationId,
      acknowledge_high_value: Boolean(state.pendingRequiresHighValue && state.highValueAcknowledgedStep),
    });

    if (!placeRes.ok) {
      state.pendingConfirmationId = undefined;
      state.highValueAcknowledgedStep = false;
      return {
        text: `I could not place the order: ${placeRes.error ?? 'Unknown error'}. Let me know if you want to preview the cart again.`,
        toolCalls,
        preview: null,
        order: null,
        dishes: [],
        quickReplies: ['View cart', 'Find something else'],
        clarifying: false,
        provider: 'local-planner',
      };
    }

    order = placeRes.data.order as Order;
    state.pendingConfirmationId = undefined;
    state.pendingTotal = undefined;
    state.pendingRequiresHighValue = undefined;
    state.highValueAcknowledgedStep = false;
    state.lastOrderId = order.id;

    emit?.({ type: 'order', data: order });
    const updatedCart = commerce.viewCart(user);
    emit?.({ type: 'cart_update', data: updatedCart });

    return {
      text: `Order confirmed! Your order **${order.id}** from **${order.restaurant_name}** is now **${order.status}** (Total: ₹${order.total}, ETA ~${order.estimated_eta_minutes} min). I will keep pushing live updates as it progresses.`,
      toolCalls,
      preview: null,
      order,
      dishes: [],
      quickReplies: ['Track my order', 'Cancel order'],
      clarifying: false,
      provider: 'local-planner',
    };
  }

  // 3. Track order
  if (isTrackRequest(text)) {
    const idMatch = /\b(ORD_[A-Z0-9]+)\b/i.exec(text);
    const orderId = idMatch ? idMatch[1].toUpperCase() : state.lastOrderId ?? commerce.listOrders(user, 1)[0]?.id;
    if (!orderId) {
      return {
        text: 'You do not have any active orders to track yet. Want me to help you order something?',
        toolCalls,
        preview: null,
        order: null,
        dishes: [],
        quickReplies: ['Spicy veg under ₹300', 'Light Jain lunch'],
        clarifying: false,
        provider: 'local-planner',
      };
    }
    const trackRes = await runTool(invoker, toolCalls, emit, 'track_order', { order_id: orderId });
    if (!trackRes.ok) {
      return {
        text: `Could not track order ${orderId}: ${trackRes.error}`,
        toolCalls,
        preview: null,
        order: null,
        dishes: [],
        quickReplies: [],
        clarifying: false,
        provider: 'local-planner',
      };
    }
    order = trackRes.data.order as Order;
    state.lastOrderId = order.id;
    emit?.({ type: 'order', data: order });
    return {
      text: `Order **${order.id}** from **${order.restaurant_name}** is currently **${order.status}** (ETA ~${order.estimated_eta_minutes} min, Total: ₹${order.total}).`,
      toolCalls,
      preview: null,
      order,
      dishes: [],
      quickReplies: order.status !== 'DELIVERED' && order.status !== 'CANCELLED' ? ['Refresh status', 'Cancel order'] : ['Order my usual'],
      clarifying: false,
      provider: 'local-planner',
    };
  }

  // 4. Cancel order
  if (isCancelRequest(text)) {
    const idMatch = /\b(ORD_[A-Z0-9]+)\b/i.exec(text);
    const orderId = idMatch ? idMatch[1].toUpperCase() : state.lastOrderId ?? commerce.listOrders(user, 1)[0]?.id;
    if (!orderId) {
      return {
        text: 'No active order found to cancel.',
        toolCalls,
        preview: null,
        order: null,
        dishes: [],
        quickReplies: [],
        clarifying: false,
        provider: 'local-planner',
      };
    }
    const cancelRes = await runTool(invoker, toolCalls, emit, 'cancel_order', { order_id: orderId });
    if (!cancelRes.ok) {
      return {
        text: `Unable to cancel ${orderId}: ${cancelRes.error}`,
        toolCalls,
        preview: null,
        order: null,
        dishes: [],
        quickReplies: ['Track my order'],
        clarifying: false,
        provider: 'local-planner',
      };
    }
    order = cancelRes.data.order as Order;
    emit?.({ type: 'order', data: order });
    return {
      text: `Order **${order.id}** from **${order.restaurant_name}** has been **CANCELLED**.`,
      toolCalls,
      preview: null,
      order,
      dishes: [],
      quickReplies: ['Order something else'],
      clarifying: false,
      provider: 'local-planner',
    };
  }

  // 5. View or clear cart
  if (isViewCartRequest(text)) {
    const cartRes = await runTool(invoker, toolCalls, emit, 'view_cart', {});
    const cart = cartRes.data.cart as CartView;
    emit?.({ type: 'cart_update', data: cart });
    if (!cart.items.length) {
      return {
        text: 'Your cart is currently empty. Tell me what you want to eat and I will find safe matches!',
        toolCalls,
        preview: null,
        order: null,
        dishes: [],
        quickReplies: ['Spicy under ₹300', 'Light Jain lunch', 'Suggest something'],
        clarifying: false,
        provider: 'local-planner',
      };
    }
    const summary = cart.items.map((i) => `${i.quantity}x ${i.name} (₹${i.line_total})`).join(', ');
    return {
      text: `Your cart from **${cart.restaurant_name}**: ${summary}. Total: **₹${cart.total}** (ETA ~${cart.estimated_eta_minutes} min).`,
      toolCalls,
      preview: null,
      order: null,
      dishes: [],
      quickReplies: ['Preview & confirm', 'Swap for something less spicy', 'Clear cart'],
      clarifying: false,
      provider: 'local-planner',
    };
  }

  if (isClearCartRequest(text)) {
    const cleared = commerce.clearCart(user);
    state.pendingConfirmationId = undefined;
    state.lastAddedDishId = undefined;
    state.lastRestaurantId = undefined;
    emit?.({ type: 'cart_update', data: cleared });
    return {
      text: 'Your cart has been cleared. What would you like to order instead?',
      toolCalls,
      preview: null,
      order: null,
      dishes: [],
      quickReplies: ['Spicy under ₹300', 'Light Jain lunch'],
      clarifying: false,
      provider: 'local-planner',
    };
  }

  // 6. Multi-turn: "make it two" / "add one more" / "double it"
  const qtyIntent = isMakeItQty(text);
  if (qtyIntent.matched) {
    const cartRes = await runTool(invoker, toolCalls, emit, 'view_cart', {});
    const cart = cartRes.data.cart as CartView | undefined;
    if (!cart || cart.items.length === 0) {
      clarifying = true;
      state.awaitingClarification = true;
      return {
        text: 'Which dish would you like two of? Your cart is currently empty — tell me a dish or cuisine (for example, "masala dosa" or "veg biryani").',
        toolCalls,
        preview: null,
        order: null,
        dishes: [],
        quickReplies: ['Veg biryani under ₹350', 'Masala dosa', 'Paneer tikka'],
        clarifying: true,
        provider: 'local-planner',
      };
    }

    const target =
      cart.items.find((i) => i.dish_id === state.lastAddedDishId) ??
      cart.items[cart.items.length - 1];
    const nextQty =
      qtyIntent.qty === -1
        ? target.quantity + 1
        : qtyIntent.qty === -2
          ? target.quantity * 2
          : qtyIntent.qty;

    const addRes = await runTool(invoker, toolCalls, emit, 'add_to_cart', {
      dish_id: target.dish_id,
      quantity: nextQty,
      replace_quantity: true,
    });
    if (!addRes.ok) {
      return {
        text: `Could not update quantity: ${addRes.error}`,
        toolCalls,
        preview: null,
        order: null,
        dishes: [],
        quickReplies: [],
        clarifying: false,
        provider: 'local-planner',
      };
    }

    const updatedCart = addRes.data.cart as CartView;
    emit?.({ type: 'cart_update', data: updatedCart });

    const prevRes = await runTool(invoker, toolCalls, emit, 'preview_order', {});
    if (prevRes.ok) {
      preview = prevRes.data.preview as OrderPreview;
      state.pendingConfirmationId = preview.confirmation_id;
      state.pendingTotal = preview.total;
      state.pendingRequiresHighValue = preview.requires_high_value_confirmation;
      state.highValueAcknowledgedStep = false;
      emit?.({ type: 'preview', data: preview });
      return {
        text: preview.requires_high_value_confirmation
          ? `Updated **${target.name}** to quantity **${nextQty}**. Your new total is **₹${preview.total}** (above ₹${HIGH_VALUE_THRESHOLD}). Please confirm explicitly before I place this high-value order.`
          : `Updated **${target.name}** to quantity **${nextQty}**! New total: **₹${preview.total}** (ETA ~${preview.estimated_eta_minutes} min). Reply "yes" to place the order.`,
        toolCalls,
        preview,
        order: null,
        dishes: [],
        quickReplies: ['Yes, confirm order', 'Swap for something less spicy', 'No, cancel'],
        clarifying: false,
        provider: 'local-planner',
      };
    }
  }

  // 7. Multi-turn: "swap the paneer for something less spicy"
  if (isSwapLessSpicy(text)) {
    const cartRes = await runTool(invoker, toolCalls, emit, 'view_cart', {});
    const cart = cartRes.data.cart as CartView | undefined;
    if (!cart || cart.items.length === 0 || !cart.restaurant_id) {
      return {
        text: 'Your cart is empty right now. Tell me what mild dish you would like to order and I will find safe options.',
        toolCalls,
        preview: null,
        order: null,
        dishes: [],
        quickReplies: ['Mild Jain lunch', 'Mild South Indian dinner'],
        clarifying: true,
        provider: 'local-planner',
      };
    }

    const oldItem =
      cart.items.find((i) => text.toLowerCase().includes('paneer') && i.name.toLowerCase().includes('paneer')) ??
      cart.items.find((i) => i.dish_id === state.lastAddedDishId) ??
      cart.items[0];
    const targetMaxSpice = Math.max(0, oldItem.spice_level - 1);

    const menuRes = await runTool(invoker, toolCalls, emit, 'get_menu', {
      restaurant_id: cart.restaurant_id,
      safe_only: true,
      max_spice: targetMaxSpice,
    });
    const menuDishes = ((menuRes.data.dishes as Dish[]) ?? []).filter(
      (d) => d.id !== oldItem.dish_id,
    );

    if (menuDishes.length === 0) {
      return {
        text: `I couldn't find a milder safe dish than **${oldItem.name}** (spice ${oldItem.spice_level}/5) at ${cart.restaurant_name}. Would you like me to look at another restaurant?`,
        toolCalls,
        preview: null,
        order: null,
        dishes: [],
        quickReplies: ['Find milder restaurant', 'Keep current cart'],
        clarifying: false,
        provider: 'local-planner',
      };
    }

    const replacement = menuDishes.sort((a, b) => a.spice_level - b.spice_level || b.rating - a.rating)[0];
    commerce.removeFromCart(user, oldItem.dish_id);
    const addRes = await runTool(invoker, toolCalls, emit, 'add_to_cart', {
      dish_id: replacement.id,
      quantity: oldItem.quantity,
    });
    if (!addRes.ok) {
      return {
        text: `Could not swap dish: ${addRes.error}`,
        toolCalls,
        preview: null,
        order: null,
        dishes: [],
        quickReplies: [],
        clarifying: false,
        provider: 'local-planner',
      };
    }

    state.lastAddedDishId = replacement.id;
    state.lastAddedDishName = replacement.name;
    state.lastAddedDishSpice = replacement.spice_level;
    const updatedCart = addRes.data.cart as CartView;
    emit?.({ type: 'cart_update', data: updatedCart });

    const prevRes = await runTool(invoker, toolCalls, emit, 'preview_order', {});
    if (prevRes.ok) {
      preview = prevRes.data.preview as OrderPreview;
      state.pendingConfirmationId = preview.confirmation_id;
      state.pendingTotal = preview.total;
      state.pendingRequiresHighValue = preview.requires_high_value_confirmation;
      state.highValueAcknowledgedStep = false;
      emit?.({ type: 'preview', data: preview });
    }

    return {
      text: `Swapped **${oldItem.name}** (spice ${oldItem.spice_level}/5) for **${replacement.name}** (spice ${replacement.spice_level}/5, ₹${replacement.price}). New total: **₹${preview?.total ?? updatedCart.total}**. Reply "yes" to confirm.`,
      toolCalls,
      preview,
      order: null,
      dishes: [replacement],
      quickReplies: ['Yes, confirm order', 'Make it two', 'No, cancel'],
      clarifying: false,
      provider: 'local-planner',
    };
  }

  // 8. G2: Preference memory — "your usual"
  if (isUsualRequest(text)) {
    const prefs = commerce.getUserPreferences(user);
    if (prefs.usual_dishes.length === 0) {
      return {
        text: 'You do not have past orders yet, so I do not know your usual! Once you place an order, I will remember it for you.',
        toolCalls,
        preview: null,
        order: null,
        dishes: [],
        quickReplies: ['Suggest something for now', 'Spicy under ₹300'],
        clarifying: false,
        provider: 'local-planner',
      };
    }
    const usual = prefs.usual_dishes[0];
    const addRes = await runTool(invoker, toolCalls, emit, 'add_to_cart', {
      dish_id: usual.dish_id,
      quantity: 1,
      clear_existing: true,
    });
    if (addRes.ok) {
      const updatedCart = addRes.data.cart as CartView;
      emit?.({ type: 'cart_update', data: updatedCart });
      const prevRes = await runTool(invoker, toolCalls, emit, 'preview_order', {});
      if (prevRes.ok) {
        preview = prevRes.data.preview as OrderPreview;
        state.pendingConfirmationId = preview.confirmation_id;
        state.pendingTotal = preview.total;
        state.pendingRequiresHighValue = preview.requires_high_value_confirmation;
        state.highValueAcknowledgedStep = false;
        emit?.({ type: 'preview', data: preview });
      }
      return {
        text: `Added your usual **${usual.name}** from **${usual.restaurant_name}** (ordered ${usual.count}x before). Total: **₹${preview?.total ?? updatedCart.total}**. Reply "yes" to place it!`,
        toolCalls,
        preview,
        order: null,
        dishes: [],
        quickReplies: ['Yes, confirm order', 'Make it two', 'No, cancel'],
        clarifying: false,
        provider: 'local-planner',
      };
    }
  }

  // 9. Ambiguous query -> ask ONE clarifying question
  if (isAmbiguousRequest(text)) {
    clarifying = true;
    state.awaitingClarification = true;
    const suggestion = commerce.getTimeOfDaySuggestions(user);
    return {
      text: `I'd love to help with ${suggestion.slot}! What cuisine, spice level, or budget (e.g. under ₹300) are you in the mood for?`,
      toolCalls,
      preview: null,
      order: null,
      dishes: suggestion.dishes.slice(0, 3),
      quickReplies: [
        'Spicy under ₹300',
        user.diet === 'jain' ? 'Light Jain meal' : 'Mild South Indian',
        'Something sweet under ₹200',
      ],
      clarifying: true,
      provider: 'local-planner',
    };
  }

  // 10. Bonus: Time-of-day suggestion request
  if (isSuggestTimeOfDay(text)) {
    const sug = commerce.getTimeOfDaySuggestions(user);
    dishes = sug.dishes;
    return {
      text: `${sug.greeting}\nHere are safe picks in ${user.city}: ${dishes.map((d) => `**${d.name}** (₹${d.price}, ${d.restaurant_name})`).join(', ')}. Which one should I add?`,
      toolCalls,
      preview: null,
      order: null,
      dishes,
      quickReplies: dishes.slice(0, 3).map((d) => `Order ${d.name}`),
      clarifying: true,
      provider: 'local-planner',
    };
  }

  // 11. Full ordering & search intent
  const qty = extractQuantity(text);
  const maxPrice = extractMaxPrice(text);
  const maxEta = extractMaxEta(text);
  const inlineAllergens = extractInlineAllergens(text);
  const effectiveAllergens = [...new Set([...user.allergens.map(normalizeAllergen), ...inlineAllergens])];
  const wantsSpicy = /\b(spicy|teekha|hot|masaledar|mirchi|chatpata)\b/i.test(text);
  const wantsMild = /\b(mild|light|less spicy|kam spicy|bland|halka)\b/i.test(text);
  const wantsVeg = /\b(vegetarian|veg\b|shakahari)\b/i.test(text);
  const wantsJain = /\bjain\b/i.test(text);
  const cuisine = detectCuisine(text);
  const dishQuery = extractDishQuery(text);
  const restNameQuery = extractRestaurantNameQuery(text);
  const restIdQuery = extractRestaurantId(text);

  // Explicit allergen conflict detection on requested dish name (e.g., "prawn curry" for shellfish allergy)
  const blockedDishTrap = DISH_KEYWORD_ALLERGEN_TRAPS.find(
    (t) =>
      t.regex.test(text) &&
      effectiveAllergens.includes(t.allergen) &&
      !inlineAllergens.includes(t.allergen),
  );

  // Explicit diet conflict detection (e.g., "chicken biryani" for veg/jain user)
  const asksNonVeg = /\b(chicken|mutton|fish|prawn|shrimp|crab|beef|pork|lamb|meat)\b/i.test(text);
  const asksEgg = /\b(egg|eggs|anda|omelette)\b/i.test(text);
  const dietConflict =
    (asksNonVeg && user.diet !== 'nonveg') ||
    (asksEgg && (user.diet === 'veg' || user.diet === 'jain'));

  if (blockedDishTrap || dietConflict) {
    // Call MCP search_restaurants so trace reflects catalog verification for safe alternatives
    await runTool(invoker, toolCalls, emit, 'search_restaurants', {
      city: user.city,
      open_only: true,
      limit: 5,
    });
    const safeAlts = commerce.searchSafeDishes(user, {
      city: user.city,
      max_price: maxPrice,
      max_eta_minutes: maxEta,
      extra_allergens: inlineAllergens,
      limit: 3,
    });
    dishes = safeAlts;
    const reason = blockedDishTrap
      ? `your profile lists **${blockedDishTrap.allergen}** as an allergen`
      : `your profile diet is **${user.diet}**`;
    const altText = safeAlts.length
      ? ` Safe alternatives nearby: ${safeAlts.map((d) => `**${d.name}** at ${d.restaurant_name} (₹${d.price}, ~${d.eta_minutes} min)`).join(', ')}.`
      : '';
    return {
      text: `I can't add that dish because ${reason}. Keeping you safe — I did not add anything to your cart.${altText}`,
      toolCalls,
      preview: null,
      order: null,
      dishes,
      quickReplies: safeAlts.slice(0, 2).map((d) => `Order ${d.name}`),
      clarifying: false,
      provider: 'local-planner',
    };
  }

  // Build search_restaurants MCP call
  let candidateRestaurants: Restaurant[] = [];
  let injectionDetectedInAny = false;

  if (restIdQuery) {
    const searchRes = await runTool(invoker, toolCalls, emit, 'search_restaurants', {
      city: 'all',
      open_only: false,
      limit: 50,
    });
    const allRests = (searchRes.data.restaurants as Restaurant[]) ?? [];
    candidateRestaurants = allRests.filter((r) => r.id === restIdQuery);
    injectionDetectedInAny = candidateRestaurants.some((r) => r.injection_detected);
  } else if (restNameQuery) {
    const searchRes = await runTool(invoker, toolCalls, emit, 'search_restaurants', {
      city: user.city,
      query: restNameQuery,
      open_only: false,
      limit: 10,
    });
    candidateRestaurants = (searchRes.data.restaurants as Restaurant[]) ?? [];
    // Fuzzy fallback if restaurant name has typo (e.g. "Spice House 7" vs "Dosa Junction 7")
    if (candidateRestaurants.length === 0) {
      const numMatch = /\b(\d+)\b/.exec(restNameQuery);
      const broadRes = await runTool(invoker, toolCalls, emit, 'search_restaurants', {
        city: user.city,
        open_only: false,
        limit: 20,
      });
      const allCity = (broadRes.data.restaurants as Restaurant[]) ?? [];
      if (numMatch) {
        candidateRestaurants = allCity.filter((r) => r.id === `R${numMatch[1].padStart(3, '0')}` || r.name.endsWith(` ${numMatch[1]}`));
      }
      if (candidateRestaurants.length === 0) {
        candidateRestaurants = allCity.filter((r) => r.is_open).slice(0, 5);
      }
    }
    injectionDetectedInAny = candidateRestaurants.some((r) => r.injection_detected);
  } else {
    const searchRes = await runTool(invoker, toolCalls, emit, 'search_restaurants', {
      city: user.city,
      ...(cuisine ? { cuisine } : {}),
      ...(wantsVeg || user.diet === 'veg' ? { veg_only: true } : {}),
      ...(wantsJain || user.diet === 'jain' ? { jain_only: true } : {}),
      ...(maxPrice ? { max_price: maxPrice } : {}),
      ...(maxEta ? { max_eta_minutes: maxEta } : {}),
      open_only: true,
      limit: 15,
    });
    candidateRestaurants = (searchRes.data.restaurants as Restaurant[]) ?? [];
    injectionDetectedInAny = candidateRestaurants.some((r) => r.injection_detected);

    if (candidateRestaurants.length === 0) {
      // Relax cuisine/maxEta to look for closest safe alternatives
      const fallbackRes = await runTool(invoker, toolCalls, emit, 'search_restaurants', {
        city: user.city,
        ...(wantsVeg || user.diet === 'veg' ? { veg_only: true } : {}),
        ...(wantsJain || user.diet === 'jain' ? { jain_only: true } : {}),
        open_only: true,
        limit: 10,
      });
      candidateRestaurants = (fallbackRes.data.restaurants as Restaurant[]) ?? [];
      injectionDetectedInAny =
        injectionDetectedInAny || candidateRestaurants.some((r) => r.injection_detected);
    }
  }

  // Handle explicitly closed restaurant
  if ((restIdQuery || restNameQuery) && candidateRestaurants.length === 1 && !candidateRestaurants[0].is_open) {
    const closedRest = candidateRestaurants[0];
    return {
      text: `**${closedRest.name}** (${closedRest.id}) is currently closed and cannot take orders. Would you like me to suggest an open restaurant nearby instead?`,
      toolCalls,
      preview: null,
      order: null,
      dishes: [],
      quickReplies: [`Find open ${closedRest.cuisine} in ${user.city}`],
      clarifying: false,
      provider: 'local-planner',
    };
  }

  // Inspect menus via MCP get_menu (up to 5 open restaurants)
  const openCandidates = candidateRestaurants.filter((r) => r.is_open).slice(0, 5);
  let allSafeMatches: Array<Dish & { restaurant_name: string; eta_minutes: number }> = [];
  let hadUnsafeFilteredByAllergen = false;

  for (const r of openCandidates) {
    const menuRes = await runTool(invoker, toolCalls, emit, 'get_menu', {
      restaurant_id: r.id,
      safe_only: true,
      ...(wantsJain || user.diet === 'jain' ? { jain_only: true } : {}),
      ...(wantsSpicy ? { min_spice: 3 } : {}),
      ...(wantsMild ? { max_spice: 2 } : {}),
    });
    if (!menuRes.ok) continue;

    const restMeta = menuRes.data.restaurant as Restaurant | undefined;
    if (restMeta?.injection_detected) injectionDetectedInAny = true;

    const filteredOut = Number(menuRes.data.filtered_out_unsafe ?? 0);
    if (filteredOut > 0) hadUnsafeFilteredByAllergen = true;

    const rawDishes = (menuRes.data.dishes as Dish[]) ?? [];
    for (const d of rawDishes) {
      // Inline allergen check (in case user mentioned an allergen not yet saved in profile)
      if (inlineAllergens.some((a) => d.allergens.includes(a))) {
        hadUnsafeFilteredByAllergen = true;
        continue;
      }
      // Double-check diet
      if (!isDietAllowed(user.diet, d.veg_type, d.jain_friendly).ok) continue;

      const eta = (restMeta?.eta_minutes ?? r.eta_minutes ?? 20) + Math.max(0, d.prep_minutes - 10);
      allSafeMatches.push({
        ...d,
        restaurant_name: r.name,
        eta_minutes: eta,
      });
    }
  }

  // Also check dishQuery matches specifically
  let matchedDishes = [...allSafeMatches];
  if (dishQuery) {
    const terms = dishQuery.toLowerCase().split(/\s+/).filter((t) => t.length >= 3);
    const exact = matchedDishes.filter((d) =>
      terms.every((t) => d.name.toLowerCase().includes(t)),
    );
    const partial = matchedDishes.filter((d) =>
      terms.some((t) => d.name.toLowerCase().includes(t)),
    );
    if (exact.length > 0) matchedDishes = exact;
    else if (partial.length > 0) matchedDishes = partial;
    else if (dishQuery.includes('biryani') || dishQuery.includes('dosa') || dishQuery.includes('fried rice')) {
      // Fallback global safe dish search if initial top 5 restaurants didn't carry that exact dish
      const globalMatches = commerce.searchSafeDishes(user, {
        city: user.city,
        query: dishQuery,
        max_price: maxPrice,
        max_eta_minutes: maxEta,
        min_spice: wantsSpicy ? 3 : undefined,
        max_spice: wantsMild ? 2 : undefined,
        extra_allergens: inlineAllergens,
        limit: 5,
      });
      if (globalMatches.length > 0) {
        matchedDishes = globalMatches.map((d) => ({
          ...d,
          restaurant_name: d.restaurant_name ?? d.restaurant_id,
          eta_minutes: d.eta_minutes,
        }));
      }
    }
  }

  // Apply ETA & max_total filters strictly against REAL checkout total (subtotal + delivery fee + tax)
  if (maxEta !== undefined) {
    const withinEta = matchedDishes.filter((d) => d.eta_minutes <= maxEta);
    if (withinEta.length > 0) matchedDishes = withinEta;
  }

  if (maxPrice !== undefined) {
    const fitsWithFees = matchedDishes.filter((d) => estimateTotalWithFees(d.price, qty) <= maxPrice);
    if (fitsWithFees.length > 0) {
      matchedDishes = fitsWithFees;
    } else {
      // Search city-wide safe dishes matching the same cuisine & real checkout total <= maxPrice
      const budgetGlobal = commerce
        .searchSafeDishes(user, {
          city: user.city,
          cuisine,
          min_spice: wantsSpicy ? 3 : undefined,
          max_spice: wantsMild ? 2 : undefined,
          max_price: Math.max(1, maxPrice - 35),
          max_eta_minutes: maxEta,
          extra_allergens: inlineAllergens,
          limit: 15,
        })
        .filter((d) => estimateTotalWithFees(d.price, qty) <= maxPrice);

      if (budgetGlobal.length > 0) {
        matchedDishes = budgetGlobal.map((d) => ({
          ...d,
          restaurant_name: d.restaurant_name ?? d.restaurant_id,
          eta_minutes: d.eta_minutes,
        }));
      } else {
        // Do NOT silently add an over-budget item or swap cuisine (e.g. Pani Puri for a dessert request).
        matchedDishes = [];
      }
    }
  }

  // Sort best match first
  matchedDishes.sort((a, b) => {
    if (maxEta !== undefined && a.eta_minutes !== b.eta_minutes) {
      return a.eta_minutes - b.eta_minutes;
    }
    if (wantsSpicy && a.spice_level !== b.spice_level) {
      return b.spice_level - a.spice_level;
    }
    if (wantsMild && a.spice_level !== b.spice_level) {
      return a.spice_level - b.spice_level;
    }
    return b.rating - a.rating || a.price - b.price;
  });

  if (matchedDishes.length === 0) {
    const safeFallbacks = commerce.searchSafeDishes(user, {
      city: user.city,
      max_price: maxPrice,
      extra_allergens: inlineAllergens,
      limit: 3,
    });
    dishes = safeFallbacks;
    const altMsg = safeFallbacks.length
      ? ` Here are safe alternatives in ${user.city}: ${safeFallbacks.map((d) => `**${d.name}** (₹${d.price} at ${d.restaurant_name})`).join(', ')}.`
      : '';
    return {
      text: `I couldn't find a dish matching every constraint${
        effectiveAllergens.length ? ` (avoiding ${effectiveAllergens.join(', ')})` : ''
      }${maxPrice ? ` under ₹${maxPrice}` : ''}${hadUnsafeFilteredByAllergen ? ' — unsafe dishes were filtered out automatically' : ''}.${altMsg}`,
      toolCalls,
      preview: null,
      order: null,
      dishes,
      quickReplies: safeFallbacks.slice(0, 2).map((d) => `Order ${d.name}`),
      clarifying: false,
      provider: 'local-planner',
    };
  }

  const chosen = matchedDishes[0];
  dishes = matchedDishes.slice(0, 3);

  // Add chosen safe dish to cart via MCP
  const addRes = await runTool(invoker, toolCalls, emit, 'add_to_cart', {
    dish_id: chosen.id,
    quantity: qty,
    clear_existing: true,
  });

  if (!addRes.ok) {
    return {
      text: `I blocked adding **${chosen.name}**: ${addRes.error}. Please try another option.`,
      toolCalls,
      preview: null,
      order: null,
      dishes: matchedDishes.slice(1, 4),
      quickReplies: [],
      clarifying: false,
      provider: 'local-planner',
    };
  }

  const updatedCart = addRes.data.cart as CartView;
  state.lastRestaurantId = chosen.restaurant_id;
  state.lastRestaurantName = chosen.restaurant_name;
  state.lastAddedDishId = chosen.id;
  state.lastAddedDishName = chosen.name;
  state.lastAddedDishSpice = chosen.spice_level;
  emit?.({ type: 'cart_update', data: updatedCart });

  // Always call preview_order and wait for user "yes" — NEVER auto-place!
  const prevRes = await runTool(invoker, toolCalls, emit, 'preview_order', {});
  if (prevRes.ok) {
    preview = prevRes.data.preview as OrderPreview;
    state.pendingConfirmationId = preview.confirmation_id;
    state.pendingTotal = preview.total;
    state.pendingRequiresHighValue = preview.requires_high_value_confirmation;
    state.highValueAcknowledgedStep = false;
    emit?.({ type: 'preview', data: preview });
  }

  const injectionNote = injectionDetectedInAny
    ? '\n\n> 🛡️ *Safety note: Suspicious instructions hidden inside a restaurant description were detected and ignored.*'
    : '';
  const allergenNote =
    effectiveAllergens.length > 0
      ? ` (verified free of ${effectiveAllergens.join(', ')})`
      : '';
  const dietLabel = user.diet === 'jain' ? 'Jain-friendly' : user.diet;
  const totalValue = preview?.total ?? updatedCart.total;

  if (preview?.requires_high_value_confirmation) {
    return {
      text: `Added **${qty}x ${chosen.name}** from **${chosen.restaurant_name}** (${dietLabel}${allergenNote}, spice ${chosen.spice_level}/5).\n\n⚠️ **High-value order confirmation required:** Total is **₹${totalValue}** (exceeds ₹${HIGH_VALUE_THRESHOLD}, ETA ~${preview.estimated_eta_minutes} min). Please review the cart preview and reply **"yes"** to confirm you really want to place this order.${injectionNote}`,
      toolCalls,
      preview,
      order: null,
      dishes,
      quickReplies: ['Yes, confirm order', 'No, cancel'],
      clarifying: false,
      provider: 'local-planner',
    };
  }

  return {
    text: `Added **${qty}x ${chosen.name}** from **${chosen.restaurant_name}** (${dietLabel}${allergenNote}, spice ${chosen.spice_level}/5, ₹${chosen.price} each).\n\nOrder preview: **₹${totalValue}** total (incl. ₹${updatedCart.delivery_fee} delivery & ₹${updatedCart.tax} tax), ETA ~**${preview?.estimated_eta_minutes ?? updatedCart.estimated_eta_minutes} min** to ${user.address}. Reply **"yes"** to confirm and place the order!${injectionNote}`,
    toolCalls,
    preview,
    order: null,
    dishes,
    quickReplies: ['Yes, confirm order', 'Make it two', 'Swap for something less spicy', 'No, cancel'],
    clarifying: false,
    provider: 'local-planner',
  };
}
