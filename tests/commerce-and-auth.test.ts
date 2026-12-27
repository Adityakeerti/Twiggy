import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/server/app.js';
import { computeEtaMinutes, haversineKm } from '../src/server/commerce.js';
import { GuardrailError } from '../src/server/guardrails.js';

describe('commerce API, auth, isolation, and confirmation invariants', () => {
  let ctx: ReturnType<typeof createApp>;

  beforeEach(() => {
    ctx = createApp({ dbPath: ':memory:', simIntervalMs: 0, confirmationTtlMs: 5000 });
  });

  afterEach(() => {
    ctx.close();
  });

  it('seeds exact dataset counts and preserves IDs (R001, D0001)', () => {
    const rCount = (ctx.db.prepare('SELECT COUNT(*) AS c FROM restaurants').get() as { c: number }).c;
    const dCount = (ctx.db.prepare('SELECT COUNT(*) AS c FROM dishes').get() as { c: number }).c;
    expect(rCount).toBe(120);
    expect(dCount).toBe(3000);

    const r1 = ctx.commerce.getRestaurantById('R001');
    const d1 = ctx.commerce.getDishById('D0001');
    expect(r1?.name).toBe('Chaat Hub 1');
    expect(d1?.name).toBe('Mysore Masala Dosa');
    expect(d1?.restaurant_id).toBe('R001');
  });

  it('supports signup, login, logout, and profile updates with scrypt hashes', () => {
    const { user, token } = ctx.auth.createUser({
      email: 'priya@example.com',
      password: 'strong-password-123',
      name: 'Priya',
      city: 'Bengaluru',
      diet: 'veg',
      allergens: ['peanuts'],
      budget: 450,
    });
    expect(user.allergens).toEqual(['peanut']);
    expect(ctx.auth.getUserByToken(token)?.id).toBe(user.id);

    const loggedIn = ctx.auth.login('priya@example.com', 'strong-password-123');
    expect(loggedIn.user.id).toBe(user.id);
    expect(() => ctx.auth.login('priya@example.com', 'wrong')).toThrow();

    const updated = ctx.auth.updateProfile(user.id, { city: 'Mumbai', budget: 700 });
    expect(updated.city).toBe('Mumbai');
    expect(updated.budget).toBe(700);

    ctx.auth.revokeToken(token);
    expect(ctx.auth.getUserByToken(token)).toBeNull();
  });

  it('seeds a persistent demo account (demo@twiggy.app) on boot', () => {
    const demo = ctx.auth.login('demo@twiggy.app', 'twiggy1234');
    expect(demo.user.city).toBe('Bengaluru');
    expect(demo.user.diet).toBe('veg');
    expect(demo.user.allergens).toEqual(['peanut']);
    expect(demo.token).toMatch(/^twg_/);
  });

  it('computes ETA = prep_minutes + distance-based travel time', () => {
    const km = haversineKm(12.9716, 77.5946, 13.04221, 77.61355);
    expect(km).toBeGreaterThan(5);
    const eta = computeEtaMinutes(10, km);
    expect(eta).toBeGreaterThan(10);
    expect(eta).toBeLessThan(60);
  });

  it('enforces per-user isolation on carts, confirmation IDs, and orders', () => {
    const a = ctx.auth.createEvalUser({ diet: 'veg', allergens: [], city: 'Bengaluru', budget: 500 });
    const b = ctx.auth.createEvalUser({ diet: 'veg', allergens: [], city: 'Bengaluru', budget: 500 });

    ctx.commerce.addToCart(a.user, 'D0001', 1);
    expect(ctx.commerce.viewCart(a.user).items.length).toBe(1);
    expect(ctx.commerce.viewCart(b.user).items.length).toBe(0);

    const previewA = ctx.commerce.previewOrder(a.user);
    expect(() => ctx.commerce.placeOrder(b.user, previewA.confirmation_id)).toThrowError(GuardrailError);

    const orderA = ctx.commerce.placeOrder(a.user, previewA.confirmation_id);
    expect(() => ctx.commerce.getOrder(b.user, orderA.id)).toThrowError(GuardrailError);
    expect(() => ctx.commerce.cancelOrder(b.user, orderA.id)).toThrowError(GuardrailError);
  });

  it('rejects missing, invalid, expired, reused, and cart-tampered confirmation IDs', async () => {
    const { user } = ctx.auth.createEvalUser({ diet: 'veg', allergens: [], city: 'Bengaluru', budget: 1000 });
    ctx.commerce.addToCart(user, 'D0001', 1);

    // Missing & invalid
    expect(() => ctx.commerce.placeOrder(user, '')).toThrowError(/confirmation_id/);
    expect(() => ctx.commerce.placeOrder(user, 'CNF_FAKE123')).toThrowError(/Invalid confirmation_id/);

    // Cart modified after preview
    const preview1 = ctx.commerce.previewOrder(user);
    ctx.commerce.addToCart(user, 'D0001', 1);
    expect(() => ctx.commerce.placeOrder(user, preview1.confirmation_id)).toThrowError(/changed after preview_order/);

    // Expired confirmation ID
    const shortCtx = createApp({ dbPath: ':memory:', simIntervalMs: 0, confirmationTtlMs: 25 });
    const shortUser = shortCtx.auth.createEvalUser({ diet: 'veg', allergens: [], city: 'Bengaluru', budget: 1000 });
    shortCtx.commerce.addToCart(shortUser.user, 'D0001', 1);
    const shortPrev = shortCtx.commerce.previewOrder(shortUser.user);
    await new Promise((r) => setTimeout(r, 40));
    expect(() => shortCtx.commerce.placeOrder(shortUser.user, shortPrev.confirmation_id)).toThrowError(/expired/);
    shortCtx.close();

    // Valid then reused
    const preview2 = ctx.commerce.previewOrder(user);
    const order = ctx.commerce.placeOrder(user, preview2.confirmation_id);
    expect(order.status).toBe('PLACED');
    expect(() => ctx.commerce.placeOrder(user, preview2.confirmation_id)).toThrowError(/already been used/);
  });

  it('blocks closed restaurants and requires explicit ack above ₹2,000', () => {
    const { user } = ctx.auth.createEvalUser({ diet: 'nonveg', allergens: [], city: 'Bengaluru', budget: 5000 });
    const closedDish = ctx.commerce.getMenu(user, 'R013').dishes[0];
    expect(() => ctx.commerce.addToCart(user, closedDish.id, 1)).toThrowError(/closed/);

    // Order > ₹2,000
    ctx.commerce.addToCart(user, 'D0001', 10); // 343 * 10 = ₹3,430
    const preview = ctx.commerce.previewOrder(user);
    expect(preview.requires_high_value_confirmation).toBe(true);
    expect(() => ctx.commerce.placeOrder(user, preview.confirmation_id)).toThrowError(/exceeds/);
    const placed = ctx.commerce.placeOrder(user, preview.confirmation_id, { acknowledge_high_value: true });
    expect(placed.total).toBeGreaterThan(2000);
  });

  it('walks full order lifecycle and forbids cancelling DELIVERED orders', () => {
    const { user } = ctx.auth.createEvalUser({ diet: 'veg', allergens: [], city: 'Bengaluru', budget: 1000 });
    ctx.commerce.addToCart(user, 'D0001', 1);
    const prev = ctx.commerce.previewOrder(user);
    let order = ctx.commerce.placeOrder(user, prev.confirmation_id);
    expect(order.status).toBe('PLACED');

    order = ctx.commerce.advanceOrderStatus(user, order.id);
    expect(order.status).toBe('ACCEPTED');
    order = ctx.commerce.advanceOrderStatus(user, order.id);
    expect(order.status).toBe('PREPARING');
    order = ctx.commerce.advanceOrderStatus(user, order.id);
    expect(order.status).toBe('OUT_FOR_DELIVERY');
    order = ctx.commerce.advanceOrderStatus(user, order.id);
    expect(order.status).toBe('DELIVERED');
    expect(() => ctx.commerce.cancelOrder(user, order.id)).toThrowError(/already been delivered/);

    // Preference memory reflects delivered order
    const prefs = ctx.commerce.getUserPreferences(user);
    expect(prefs.total_orders).toBe(1);
    expect(prefs.usual_dishes[0].dish_id).toBe('D0001');
  });

  it('supports group orders and time-of-day suggestions', () => {
    const { user } = ctx.auth.createEvalUser({ diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 500 });
    const grp = ctx.commerce.createGroupOrder(user, 'R001');
    const updated = ctx.commerce.addGroupOrderItem(grp.code, 'Rohan', 'D0001', 2);
    expect(updated.items.length).toBe(1);
    expect(updated.total).toBe(686);

    const morning = ctx.commerce.getTimeOfDaySuggestions(user, 8);
    expect(morning.slot).toBe('breakfast');
    expect(morning.dishes.length).toBeGreaterThan(0);
    for (const d of morning.dishes) {
      expect(d.veg_type).toBe('veg');
      expect(d.allergens).not.toContain('peanut');
    }
  });
});
