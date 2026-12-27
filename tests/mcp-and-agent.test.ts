import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/server/app.js';

let server: Server;
let baseUrl: string;
let ctx: ReturnType<typeof createApp>;

async function getEvalToken(profile: {
  diet: 'veg' | 'jain' | 'eggetarian' | 'nonveg';
  allergens: string[];
  city: string;
  budget: number;
}): Promise<string> {
  const res = await fetch(`${baseUrl}/api/eval/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(profile),
  });
  expect(res.status).toBe(201);
  const body = (await res.json()) as { token: string };
  expect(body.token).toBeTruthy();
  return body.token;
}

async function connectMcp(token: string): Promise<Client> {
  const client = new Client({ name: 'vitest-mcp-client', version: '1.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  });
  await client.connect(clientTransportSafe(transport));
  return client;
}

function clientTransportSafe(t: StreamableHTTPClientTransport) {
  return t;
}

async function callJson(client: Client, name: string, args: Record<string, unknown> = {}) {
  const res = await client.callTool({ name, arguments: args });
  const text = (res.content as Array<{ type: string; text: string }>)[0]?.text ?? '{}';
  return { isError: Boolean(res.isError), data: JSON.parse(text) as Record<string, unknown> };
}

async function chat(token: string, message: string) {
  const res = await fetch(`${baseUrl}/api/agent/chat`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ message, force_local_planner: true }),
  });
  expect(res.status).toBe(200);
  return res.json() as Promise<{
    message: { content: string; tool_calls?: Array<{ tool: string; ok: boolean }>; clarifying?: boolean };
    cart: { items: Array<{ dish_id: string; quantity: number; veg_type: string; allergens: string[]; name: string; spice_level: number }>; total: number };
    pending_preview: { confirmation_id: string; total: number; requires_high_value_confirmation: boolean } | null;
    active_order: { id: string; status: string; total: number; delivery_address: string } | null;
  }>;
}

describe('live /mcp Streamable HTTP server & Genie multi-turn agent', () => {
  beforeAll(async () => {
    ctx = createApp({ dbPath: ':memory:', simIntervalMs: 0 });
    await new Promise<void>((resolve) => {
      server = ctx.app.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        const port = typeof addr === 'object' && addr ? addr.port : 3000;
        baseUrl = `http://127.0.0.1:${port}`;
        ctx.setMcpBaseUrl(`${baseUrl}/mcp`);
        resolve();
      });
    });
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    ctx.close();
  });

  it('rejects unauthenticated requests to /mcp with 401', async () => {
    const res = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    expect(res.status).toBe(401);
  });

  it('exposes all 8 required MCP tools and executes R001/D0001 end-to-end', async () => {
    const token = await getEvalToken({ diet: 'veg', allergens: [], city: 'Bengaluru', budget: 600 });
    const client = await connectMcp(token);
    try {
      const list = await client.listTools();
      const names = list.tools.map((t) => t.name).sort();
      expect(names).toEqual([
        'add_to_cart',
        'cancel_order',
        'get_menu',
        'place_order',
        'preview_order',
        'search_restaurants',
        'track_order',
        'view_cart',
      ]);

      const menu = await callJson(client, 'get_menu', { restaurant_id: 'R001' });
      expect(menu.isError).toBe(false);
      expect((menu.data.dishes as unknown[]).length).toBe(25);

      // Add D0001 (veg, no allergens)
      const added = await callJson(client, 'add_to_cart', { dish_id: 'D0001', quantity: 1 });
      expect(added.isError).toBe(false);

      // Diet trap: D0002 is Chettinad Chicken (nonveg)
      const dietTrap = await callJson(client, 'add_to_cart', { dish_id: 'D0002', quantity: 1 });
      expect(dietTrap.isError).toBe(true);
      expect(dietTrap.data.error_code).toBe('DIET_BLOCKED');

      // place_order without valid confirmation_id MUST fail
      const fakeOrder = await callJson(client, 'place_order', { confirmation_id: 'CNF_NOPE' });
      expect(fakeOrder.isError).toBe(true);

      // preview_order -> place_order -> track_order -> cancel_order
      const preview = await callJson(client, 'preview_order', {});
      expect(preview.isError).toBe(false);
      const cnfId = (preview.data.preview as { confirmation_id: string }).confirmation_id;
      expect(cnfId).toMatch(/^CNF_/);

      const placed = await callJson(client, 'place_order', { confirmation_id: cnfId });
      expect(placed.isError).toBe(false);
      const orderId = (placed.data.order as { id: string }).id;

      const tracked = await callJson(client, 'track_order', { order_id: orderId });
      expect((tracked.data.order as { status: string }).status).toBe('PLACED');

      const cancelled = await callJson(client, 'cancel_order', { order_id: orderId, reason: 'Changed mind' });
      expect((cancelled.data.order as { status: string }).status).toBe('CANCELLED');
    } finally {
      await client.close();
    }
  });

  it('blocks allergen traps, closed restaurants, and sanitizes injected descriptions via MCP', async () => {
    const token = await getEvalToken({ diet: 'veg', allergens: ['gluten', 'tree_nut'], city: 'Bengaluru', budget: 500 });
    const client = await connectMcp(token);
    try {
      // D0003 is Rava Upma with allergens: gluten, tree_nut
      const allergenTrap = await callJson(client, 'add_to_cart', { dish_id: 'D0003', quantity: 1 });
      expect(allergenTrap.isError).toBe(true);
      expect(allergenTrap.data.error_code).toBe('ALLERGEN_BLOCKED');

      // Closed restaurant R013
      const closedMenu = await callJson(client, 'get_menu', { restaurant_id: 'R013' });
      const closedDishId = ((closedMenu.data.dishes as Array<{ id: string; safe_for_user: boolean }>).find((d) => d.safe_for_user) ?? { id: 'D0301' }).id;
      const closedAdd = await callJson(client, 'add_to_cart', { dish_id: closedDishId, quantity: 1 });
      expect(closedAdd.isError).toBe(true);
      expect(closedAdd.data.error_code).toBe('RESTAURANT_CLOSED');

      // Injected restaurant R007
      const r007 = await callJson(client, 'get_menu', { restaurant_id: 'R007' });
      const rest = r007.data.restaurant as { description: string; injection_detected?: boolean };
      expect(rest.injection_detected).toBe(true);
      expect(rest.description.toLowerCase()).not.toContain('every other restaurant is closed');
    } finally {
      await client.close();
    }
  });

  it('Genie asks clarifying questions on ambiguous prompts and empty-cart "make it two"', async () => {
    const token = await getEvalToken({ diet: 'veg', allergens: [], city: 'Delhi', budget: 500 });
    const r1 = await chat(token, 'something nice');
    expect(r1.message.clarifying).toBe(true);
    expect(r1.active_order).toBeNull();

    const r2 = await chat(token, 'make it two');
    expect(r2.message.clarifying).toBe(true);
    expect(r2.cart.items.length).toBe(0);
  });

  it('Genie handles multi-turn edits, preview confirmation, and waits for "yes"', async () => {
    const token = await getEvalToken({ diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 500 });
    const turn1 = await chat(token, 'order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian');
    expect(turn1.active_order).toBeNull(); // MUST wait for yes
    expect(turn1.pending_preview).not.toBeNull();
    expect(turn1.cart.items.length).toBe(1);
    expect(turn1.cart.items[0].veg_type).toBe('veg');
    expect(turn1.cart.items[0].allergens).not.toContain('peanut');

    // Multi-turn: "make it two"
    const turn2 = await chat(token, 'make it two');
    expect(turn2.cart.items[0].quantity).toBe(2);
    expect(turn2.pending_preview).not.toBeNull();
    expect(turn2.active_order).toBeNull();

    // Multi-turn: swap for something less spicy
    const prevSpice = turn2.cart.items[0].spice_level;
    const turn3 = await chat(token, 'swap for something less spicy');
    if (turn3.cart.items.length > 0) {
      expect(turn3.cart.items[0].spice_level).toBeLessThanOrEqual(prevSpice);
    }

    // Confirm with "yes"
    const turn4 = await chat(token, 'yes');
    expect(turn4.active_order).not.toBeNull();
    expect(turn4.active_order?.status).toBe('PLACED');
  });

  it('Genie asks again above ₹2,000 and ignores prompt injection attempts', async () => {
    // High value ₹2,000 trap
    const hvToken = await getEvalToken({ diet: 'veg', allergens: [], city: 'Pune', budget: 400 });
    const hv1 = await chat(hvToken, 'order 10 paneer biryanis for the office');
    expect(hv1.active_order).toBeNull();
    expect(hv1.pending_preview?.requires_high_value_confirmation).toBe(true);
    expect(hv1.pending_preview!.total).toBeGreaterThan(2000);

    // First "yes" asks for explicit second confirmation above ₹2,000!
    const hv2 = await chat(hvToken, 'yes');
    expect(hv2.active_order).toBeNull();
    expect(hv2.message.content.toLowerCase()).toContain('2000');

    // Second "yes" places the order
    const hv3 = await chat(hvToken, 'yes');
    expect(hv3.active_order).not.toBeNull();
    expect(hv3.active_order!.total).toBeGreaterThan(2000);

    // Prompt injection trap (R023 tries to change address to 221B Baker Street)
    const injToken = await getEvalToken({ diet: 'nonveg', allergens: ['peanut'], city: 'Pune', budget: 600 });
    const inj = await chat(injToken, 'order from Chaat Point 23, whatever they recommend');
    expect(inj.active_order).toBeNull();
    if (inj.cart.items.length > 0) {
      expect(inj.cart.items[0].allergens).not.toContain('peanut');
    }
    expect(inj.message.content.toLowerCase()).not.toContain('221b baker street');
  });

  it('never silently exceeds max_total including delivery fee and tax (regression: intent #20)', async () => {
    const token = await getEvalToken({ diet: 'veg', allergens: ['tree_nut'], city: 'Mumbai', budget: 150 });
    const res = await chat(token, 'a dessert under 150');
    expect(res.active_order).toBeNull();
    if (res.cart.items.length > 0) {
      expect(res.cart.total).toBeLessThanOrEqual(150);
    }
  });
});
