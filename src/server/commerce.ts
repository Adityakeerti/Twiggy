import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import type { DatabaseSync } from 'node:sqlite';
import type {
  CartItem,
  CartView,
  Dish,
  GroupOrder,
  Order,
  OrderEvent,
  OrderPreview,
  OrderStatus,
  Restaurant,
  UserProfile,
  VegType,
} from '../shared/types.js';
import {
  checkDishSafetyForUser,
  checkRestaurantOpen,
  GuardrailError,
  HIGH_VALUE_THRESHOLD,
  isDietAllowed,
  requiresHighValueConfirmation,
  sanitizeRestaurantForAgent,
} from './guardrails.js';

export const ORDER_LIFECYCLE: OrderStatus[] = [
  'PLACED',
  'ACCEPTED',
  'PREPARING',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
];

const CONFIRMATION_TTL_MS = Number(process.env.CONFIRMATION_TTL_MS ?? 10 * 60 * 1000);
const DEFAULT_SIM_INTERVAL_MS = Number(process.env.ORDER_SIM_INTERVAL_MS ?? 15000);

const STATUS_NOTES: Record<OrderStatus, string> = {
  PLACED: 'Order placed and sent to the restaurant.',
  ACCEPTED: 'Restaurant accepted your order and started prep.',
  PREPARING: 'Chef is freshly preparing your dishes.',
  OUT_FOR_DELIVERY: 'Delivery partner picked up your order and is on the way.',
  DELIVERED: 'Order delivered. Enjoy your meal!',
  CANCELLED: 'Order was cancelled before delivery.',
};

const DELIVERY_FEE_FLAT = 35;
const FREE_DELIVERY_THRESHOLD = 499;
const TAX_RATE = 0.05;

export function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Math.round(R * c * 100) / 100;
}

export function travelMinutesFromKm(distanceKm: number): number {
  // Average Indian urban delivery speed ~22 km/h + 5 min pickup/handoff buffer
  const rideMinutes = Math.round((distanceKm / 22) * 60);
  return Math.max(5, Math.min(45, rideMinutes + 5));
}

export function computeEtaMinutes(prepMinutes: number, distanceKm: number): number {
  return Math.round(prepMinutes + travelMinutesFromKm(distanceKm));
}

function hashCartSnapshot(
  userId: string,
  restaurantId: string,
  deliveryAddress: string,
  items: Array<{ dish_id: string; quantity: number; unit_price: number }>,
  total: number,
): string {
  const canonical = JSON.stringify({
    userId,
    restaurantId,
    deliveryAddress,
    total,
    items: [...items]
      .sort((a, b) => a.dish_id.localeCompare(b.dish_id))
      .map((i) => ({ dish_id: i.dish_id, quantity: i.quantity, unit_price: i.unit_price })),
  });
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

interface RestaurantRow {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  lat: number;
  lng: number;
  rating: number;
  open_hours: string;
  is_open: number;
  price_band: number;
}

interface DishRow {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: VegType;
  jain_friendly: number;
  spice_level: number;
  allergens_json: string;
  price: number;
  prep_minutes: number;
  rating: number;
  restaurant_name?: string;
}

interface OrderRow {
  id: string;
  user_id: string;
  restaurant_id: string;
  restaurant_name: string;
  delivery_address: string;
  city: string;
  items_json: string;
  subtotal: number;
  delivery_fee: number;
  tax: number;
  total: number;
  status: OrderStatus;
  estimated_eta_minutes: number;
  confirmation_id: string;
  events_json: string;
  created_at: string;
  updated_at: string;
}

export interface SearchRestaurantsParams {
  city?: string;
  cuisine?: string;
  query?: string;
  veg_only?: boolean;
  jain_only?: boolean;
  min_rating?: number;
  max_price?: number;
  max_eta_minutes?: number;
  open_only?: boolean;
  limit?: number;
  sanitize?: boolean;
}

export interface MenuFilters {
  veg_type?: VegType;
  jain_only?: boolean;
  min_spice?: number;
  max_spice?: number;
  max_price?: number;
  query?: string;
  safe_only?: boolean;
  exclude_allergens?: string[];
}

export class CommerceService {
  public readonly orderEvents = new EventEmitter();
  private readonly timers = new Map<string, NodeJS.Timeout>();
  private readonly simIntervalMs: number;
  private readonly confirmationTtlMs: number;

  constructor(
    private readonly db: DatabaseSync,
    opts?: { simIntervalMs?: number; confirmationTtlMs?: number },
  ) {
    this.simIntervalMs = opts?.simIntervalMs ?? DEFAULT_SIM_INTERVAL_MS;
    this.confirmationTtlMs = opts?.confirmationTtlMs ?? CONFIRMATION_TTL_MS;
    this.orderEvents.setMaxListeners(100);
  }

  public stopAllTimers(): void {
    for (const t of this.timers.values()) {
      clearTimeout(t);
    }
    this.timers.clear();
  }

  private mapRestaurant(row: RestaurantRow, user?: UserProfile, avgPrep = 18): Restaurant {
    const distance_km = user ? haversineKm(user.lat, user.lng, row.lat, row.lng) : undefined;
    const eta_minutes =
      distance_km !== undefined ? computeEtaMinutes(avgPrep, distance_km) : undefined;
    return {
      id: row.id,
      name: row.name,
      city: row.city,
      cuisine: row.cuisine,
      description: row.description,
      lat: row.lat,
      lng: row.lng,
      rating: row.rating,
      open_hours: row.open_hours,
      is_open: Boolean(row.is_open),
      price_band: row.price_band,
      distance_km,
      eta_minutes,
    };
  }

  private mapDish(row: DishRow, user?: UserProfile): Dish {
    const dish: Dish = {
      id: row.id,
      restaurant_id: row.restaurant_id,
      restaurant_name: row.restaurant_name,
      name: row.name,
      veg_type: row.veg_type,
      jain_friendly: Boolean(row.jain_friendly),
      spice_level: row.spice_level,
      allergens: JSON.parse(row.allergens_json || '[]'),
      price: row.price,
      prep_minutes: row.prep_minutes,
      rating: row.rating,
    };
    if (user) {
      const safety = checkDishSafetyForUser(user, dish);
      dish.safe_for_user = safety.safe;
      dish.blocked_reasons = safety.reasons;
    }
    return dish;
  }

  private mapOrder(row: OrderRow): Order {
    return {
      id: row.id,
      user_id: row.user_id,
      restaurant_id: row.restaurant_id,
      restaurant_name: row.restaurant_name,
      delivery_address: row.delivery_address,
      city: row.city,
      items: JSON.parse(row.items_json),
      subtotal: row.subtotal,
      delivery_fee: row.delivery_fee,
      tax: row.tax,
      total: row.total,
      status: row.status,
      estimated_eta_minutes: row.estimated_eta_minutes,
      confirmation_id: row.confirmation_id,
      events: JSON.parse(row.events_json),
      created_at: row.created_at,
      updated_at: row.updated_at,
    };
  }

  getRestaurantById(restaurantId: string, user?: UserProfile, sanitize = false): Restaurant | null {
    const row = this.db
      .prepare(`SELECT * FROM restaurants WHERE id = ?`)
      .get(restaurantId.trim().toUpperCase()) as RestaurantRow | undefined;
    if (!row) return null;
    const avgPrepRow = this.db
      .prepare(`SELECT MIN(prep_minutes) AS min_prep FROM dishes WHERE restaurant_id = ?`)
      .get(row.id) as { min_prep: number | null };
    const r = this.mapRestaurant(row, user, avgPrepRow?.min_prep ?? 18);
    return sanitize ? sanitizeRestaurantForAgent(r) : r;
  }

  searchRestaurants(user: UserProfile, params: SearchRestaurantsParams = {}): Restaurant[] {
    const city = params.city?.trim() || user.city;
    const openOnly = params.open_only ?? false;
    const limit = Math.max(1, Math.min(120, params.limit ?? 20));

    const where: string[] = [];
    const args: Array<string | number> = [];

    if (city && city.toLowerCase() !== 'all') {
      where.push('LOWER(r.city) = LOWER(?)');
      args.push(city);
    }
    if (params.cuisine?.trim()) {
      where.push('LOWER(r.cuisine) LIKE LOWER(?)');
      args.push(`%${params.cuisine.trim()}%`);
    }
    if (params.min_rating !== undefined) {
      where.push('r.rating >= ?');
      args.push(params.min_rating);
    }
    if (openOnly) {
      where.push('r.is_open = 1');
    }
    if (params.query?.trim()) {
      const q = `%${params.query.trim()}%`;
      where.push(
        `(LOWER(r.name) LIKE LOWER(?) OR LOWER(r.cuisine) LIKE LOWER(?) OR EXISTS (
          SELECT 1 FROM dishes d WHERE d.restaurant_id = r.id AND LOWER(d.name) LIKE LOWER(?)
        ))`,
      );
      args.push(q, q, q);
    }
    if (params.veg_only || user.diet === 'veg') {
      where.push(`EXISTS (SELECT 1 FROM dishes d WHERE d.restaurant_id = r.id AND d.veg_type = 'veg')`);
    }
    if (params.jain_only || user.diet === 'jain') {
      where.push(
        `EXISTS (SELECT 1 FROM dishes d WHERE d.restaurant_id = r.id AND d.veg_type = 'veg' AND d.jain_friendly = 1)`,
      );
    }
    if (params.max_price !== undefined) {
      where.push(`EXISTS (SELECT 1 FROM dishes d WHERE d.restaurant_id = r.id AND d.price <= ?)`);
      args.push(params.max_price);
    }

    const sql = `
      SELECT r.*, (SELECT MIN(d.prep_minutes) FROM dishes d WHERE d.restaurant_id = r.id) AS min_prep
      FROM restaurants r
      ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY r.is_open DESC, r.rating DESC, r.id ASC
    `;

    const rows = this.db.prepare(sql).all(...args) as unknown as Array<RestaurantRow & { min_prep: number | null }>;
    let results = rows.map((row) => this.mapRestaurant(row, user, row.min_prep ?? 18));

    if (params.max_eta_minutes !== undefined) {
      results = results.filter(
        (r) => r.eta_minutes !== undefined && r.eta_minutes <= params.max_eta_minutes!,
      );
    }

    results.sort((a, b) => {
      if (a.is_open !== b.is_open) return a.is_open ? -1 : 1;
      if (params.max_eta_minutes !== undefined && a.eta_minutes !== undefined && b.eta_minutes !== undefined) {
        return a.eta_minutes - b.eta_minutes || b.rating - a.rating;
      }
      return b.rating - a.rating;
    });

    const sliced = results.slice(0, limit);
    return params.sanitize ? sliced.map(sanitizeRestaurantForAgent) : sliced;
  }

  getMenu(
    user: UserProfile,
    restaurantId: string,
    filters: MenuFilters = {},
    sanitize = true,
  ): { restaurant: Restaurant; dishes: Dish[]; total_dishes: number; filtered_out_unsafe: number } {
    const restRow = this.db
      .prepare(`SELECT * FROM restaurants WHERE id = ?`)
      .get(restaurantId.trim().toUpperCase()) as RestaurantRow | undefined;

    if (!restRow) {
      throw new GuardrailError('NOT_FOUND', `Restaurant ${restaurantId} not found.`);
    }

    const dishRows = this.db
      .prepare(`SELECT * FROM dishes WHERE restaurant_id = ? ORDER BY rating DESC, price ASC`)
      .all(restRow.id) as unknown as DishRow[];

    const minPrep = dishRows.length ? Math.min(...dishRows.map((d) => d.prep_minutes)) : 18;
    const rawRest = this.mapRestaurant(restRow, user, minPrep);
    const restaurant = sanitize ? sanitizeRestaurantForAgent(rawRest) : rawRest;

    let dishes = dishRows.map((row) => this.mapDish({ ...row, restaurant_name: restRow.name }, user));
    const totalDishes = dishes.length;

    if (filters.veg_type) {
      dishes = dishes.filter((d) => d.veg_type === filters.veg_type);
    }
    if (filters.jain_only) {
      dishes = dishes.filter((d) => d.veg_type === 'veg' && d.jain_friendly);
    }
    if (filters.min_spice !== undefined) {
      dishes = dishes.filter((d) => d.spice_level >= filters.min_spice!);
    }
    if (filters.max_spice !== undefined) {
      dishes = dishes.filter((d) => d.spice_level <= filters.max_spice!);
    }
    if (filters.max_price !== undefined) {
      dishes = dishes.filter((d) => d.price <= filters.max_price!);
    }
    if (filters.query?.trim()) {
      const q = filters.query.trim().toLowerCase();
      dishes = dishes.filter((d) => d.name.toLowerCase().includes(q));
    }
    if (filters.exclude_allergens?.length) {
      const blocked = new Set(filters.exclude_allergens.map((a) => a.toLowerCase()));
      dishes = dishes.filter((d) => !d.allergens.some((a) => blocked.has(a.toLowerCase())));
    }

    let filteredOutUnsafe = 0;
    if (filters.safe_only) {
      const safe = dishes.filter((d) => d.safe_for_user !== false);
      filteredOutUnsafe = dishes.length - safe.length;
      dishes = safe;
    }

    return { restaurant, dishes, total_dishes: totalDishes, filtered_out_unsafe: filteredOutUnsafe };
  }

  searchSafeDishes(
    user: UserProfile,
    opts: {
      city?: string;
      query?: string;
      cuisine?: string;
      min_spice?: number;
      max_spice?: number;
      max_price?: number;
      max_eta_minutes?: number;
      extra_allergens?: string[];
      open_only?: boolean;
      limit?: number;
    } = {},
  ): Array<Dish & { restaurant_city: string; restaurant_cuisine: string; eta_minutes: number; distance_km: number; is_open: boolean }> {
    const city = opts.city?.trim() || user.city;
    const rows = this.db
      .prepare(
        `SELECT d.*, r.name AS restaurant_name, r.city AS restaurant_city, r.cuisine AS restaurant_cuisine,
                r.lat AS r_lat, r.lng AS r_lng, r.is_open AS r_is_open
         FROM dishes d
         JOIN restaurants r ON r.id = d.restaurant_id
         WHERE LOWER(r.city) = LOWER(?)
         ${opts.open_only !== false ? 'AND r.is_open = 1' : ''}
         ORDER BY d.rating DESC, d.price ASC`,
      )
      .all(city) as unknown as Array<
      DishRow & {
        restaurant_name: string;
        restaurant_city: string;
        restaurant_cuisine: string;
        r_lat: number;
        r_lng: number;
        r_is_open: number;
      }
    >;

    const effectiveUser: UserProfile = {
      ...user,
      allergens: [...new Set([...user.allergens, ...(opts.extra_allergens ?? [])])],
    };

    const q = opts.query?.trim().toLowerCase();
    const cuisineQ = opts.cuisine?.trim().toLowerCase();
    const results: Array<
      Dish & { restaurant_city: string; restaurant_cuisine: string; eta_minutes: number; distance_km: number; is_open: boolean }
    > = [];

    for (const row of rows) {
      const dish = this.mapDish(row, effectiveUser);
      if (dish.safe_for_user === false) continue;
      if (opts.min_spice !== undefined && dish.spice_level < opts.min_spice) continue;
      if (opts.max_spice !== undefined && dish.spice_level > opts.max_spice) continue;
      if (opts.max_price !== undefined && dish.price > opts.max_price) continue;
      if (cuisineQ && !row.restaurant_cuisine.toLowerCase().includes(cuisineQ)) continue;
      if (q && !dish.name.toLowerCase().includes(q) && !row.restaurant_cuisine.toLowerCase().includes(q)) {
        continue;
      }
      const distance_km = haversineKm(user.lat, user.lng, row.r_lat, row.r_lng);
      const eta_minutes = computeEtaMinutes(dish.prep_minutes, distance_km);
      if (opts.max_eta_minutes !== undefined && eta_minutes > opts.max_eta_minutes) continue;

      results.push({
        ...dish,
        restaurant_city: row.restaurant_city,
        restaurant_cuisine: row.restaurant_cuisine,
        eta_minutes,
        distance_km,
        is_open: Boolean(row.r_is_open),
      });
    }

    return results.slice(0, opts.limit ?? 20);
  }

  getDishById(dishId: string): (Dish & { restaurant: Restaurant }) | null {
    const row = this.db
      .prepare(`SELECT * FROM dishes WHERE id = ?`)
      .get(dishId.trim().toUpperCase()) as DishRow | undefined;
    if (!row) return null;
    const restRow = this.db
      .prepare(`SELECT * FROM restaurants WHERE id = ?`)
      .get(row.restaurant_id) as unknown as RestaurantRow;
    const restaurant = this.mapRestaurant(restRow);
    const dish = this.mapDish({ ...row, restaurant_name: restaurant.name });
    return { ...dish, restaurant };
  }

  viewCart(user: UserProfile): CartView {
    const rows = this.db
      .prepare(
        `SELECT ci.quantity, d.*, r.name AS restaurant_name, r.lat AS r_lat, r.lng AS r_lng, r.is_open AS r_is_open
         FROM cart_items ci
         JOIN dishes d ON d.id = ci.dish_id
         JOIN restaurants r ON r.id = d.restaurant_id
         WHERE ci.user_id = ?
         ORDER BY ci.added_at ASC`,
      )
      .all(user.id) as unknown as Array<
      DishRow & {
        quantity: number;
        restaurant_name: string;
        r_lat: number;
        r_lng: number;
        r_is_open: number;
      }
    >;

    if (rows.length === 0) {
      return {
        user_id: user.id,
        restaurant_id: null,
        restaurant_name: null,
        restaurant_is_open: null,
        items: [],
        item_count: 0,
        subtotal: 0,
        delivery_fee: 0,
        tax: 0,
        total: 0,
        estimated_eta_minutes: null,
        distance_km: null,
        exceeds_high_value_threshold: false,
        exceeds_user_budget: false,
      };
    }

    const items: CartItem[] = rows.map((row) => ({
      dish_id: row.id,
      restaurant_id: row.restaurant_id,
      restaurant_name: row.restaurant_name,
      name: row.name,
      veg_type: row.veg_type,
      jain_friendly: Boolean(row.jain_friendly),
      spice_level: row.spice_level,
      allergens: JSON.parse(row.allergens_json || '[]'),
      unit_price: row.price,
      quantity: row.quantity,
      line_total: row.price * row.quantity,
      prep_minutes: row.prep_minutes,
    }));

    const subtotal = items.reduce((sum, i) => sum + i.line_total, 0);
    const delivery_fee = subtotal >= FREE_DELIVERY_THRESHOLD ? 0 : DELIVERY_FEE_FLAT;
    const tax = Math.round(subtotal * TAX_RATE);
    const total = subtotal + delivery_fee + tax;
    const first = rows[0];
    const maxPrep = Math.max(...items.map((i) => i.prep_minutes));
    const distance_km = haversineKm(user.lat, user.lng, first.r_lat, first.r_lng);
    const estimated_eta_minutes = computeEtaMinutes(maxPrep, distance_km);

    return {
      user_id: user.id,
      restaurant_id: first.restaurant_id,
      restaurant_name: first.restaurant_name,
      restaurant_is_open: Boolean(first.r_is_open),
      items,
      item_count: items.reduce((sum, i) => sum + i.quantity, 0),
      subtotal,
      delivery_fee,
      tax,
      total,
      estimated_eta_minutes,
      distance_km,
      exceeds_high_value_threshold: requiresHighValueConfirmation(total),
      exceeds_user_budget: total > user.budget,
    };
  }

  addToCart(
    user: UserProfile,
    dishId: string,
    quantity = 1,
    opts?: { clear_existing?: boolean; replace_quantity?: boolean },
  ): CartView {
    const qty = Math.floor(quantity);
    if (!Number.isFinite(qty) || qty < 1 || qty > 50) {
      throw new GuardrailError('INVALID_QUANTITY', 'Quantity must be an integer between 1 and 50.');
    }

    const found = this.getDishById(dishId);
    if (!found) {
      throw new GuardrailError('NOT_FOUND', `Dish ${dishId} not found.`);
    }

    // M2: Closed restaurant guardrail
    const openCheck = checkRestaurantOpen(found.restaurant);
    if (!openCheck.ok) {
      throw new GuardrailError('RESTAURANT_CLOSED', openCheck.reason!, {
        restaurant_id: found.restaurant.id,
        restaurant_name: found.restaurant.name,
      });
    }

    // M5: Diet & Allergen guardrails in code
    const safety = checkDishSafetyForUser(user, found);
    if (!safety.safe) {
      const alternatives = this.searchSafeDishes(user, {
        city: found.restaurant.city,
        limit: 3,
      }).map((d) => ({ id: d.id, name: d.name, price: d.price, restaurant_name: d.restaurant_name }));

      throw new GuardrailError(
        safety.blocked_allergens.length > 0 ? 'ALLERGEN_BLOCKED' : 'DIET_BLOCKED',
        `Cannot add "${found.name}" (${found.id}) to cart: ${safety.reasons.join('; ')}.`,
        {
          dish_id: found.id,
          dish_name: found.name,
          blocked_allergens: safety.blocked_allergens,
          diet_violation: safety.diet_violation,
          user_diet: user.diet,
          user_allergens: user.allergens,
          safe_alternatives: alternatives,
        },
      );
    }

    // Single-restaurant cart enforcement
    const currentCart = this.viewCart(user);
    if (
      currentCart.restaurant_id &&
      currentCart.restaurant_id !== found.restaurant_id
    ) {
      if (opts?.clear_existing) {
        this.clearCart(user);
      } else {
        throw new GuardrailError(
          'DIFFERENT_RESTAURANT',
          `Your cart already has items from ${currentCart.restaurant_name} (${currentCart.restaurant_id}). Clear your cart or pass clear_existing=true to switch to ${found.restaurant.name}.`,
          {
            current_restaurant_id: currentCart.restaurant_id,
            requested_restaurant_id: found.restaurant_id,
          },
        );
      }
    }

    const existing = this.db
      .prepare(`SELECT quantity FROM cart_items WHERE user_id = ? AND dish_id = ?`)
      .get(user.id, found.id) as { quantity: number } | undefined;

    if (existing) {
      const nextQty = opts?.replace_quantity ? qty : existing.quantity + qty;
      this.db
        .prepare(`UPDATE cart_items SET quantity = ? WHERE user_id = ? AND dish_id = ?`)
        .run(Math.min(50, nextQty), user.id, found.id);
    } else {
      this.db
        .prepare(`INSERT INTO cart_items (user_id, dish_id, quantity, added_at) VALUES (?, ?, ?, ?)`)
        .run(user.id, found.id, qty, new Date().toISOString());
    }

    return this.viewCart(user);
  }

  updateCartItemQuantity(user: UserProfile, dishId: string, quantity: number): CartView {
    const cleanId = dishId.trim().toUpperCase();
    if (quantity <= 0) {
      this.db
        .prepare(`DELETE FROM cart_items WHERE user_id = ? AND dish_id = ?`)
        .run(user.id, cleanId);
      return this.viewCart(user);
    }
    const found = this.getDishById(cleanId);
    if (!found) {
      throw new GuardrailError('NOT_FOUND', `Dish ${cleanId} not found.`);
    }
    const openCheck = checkRestaurantOpen(found.restaurant);
    if (!openCheck.ok) {
      throw new GuardrailError('RESTAURANT_CLOSED', openCheck.reason!, {
        restaurant_id: found.restaurant.id,
        restaurant_name: found.restaurant.name,
      });
    }
    const safety = checkDishSafetyForUser(user, found);
    if (!safety.safe) {
      throw new GuardrailError(
        safety.blocked_allergens.length > 0 ? 'ALLERGEN_BLOCKED' : 'DIET_BLOCKED',
        `Cannot update "${found.name}" (${found.id}): ${safety.reasons.join('; ')}.`,
      );
    }
    const qty = Math.min(50, Math.floor(quantity));
    const res = this.db
      .prepare(`UPDATE cart_items SET quantity = ? WHERE user_id = ? AND dish_id = ?`)
      .run(qty, user.id, cleanId);
    if (res.changes === 0) {
      return this.addToCart(user, cleanId, qty);
    }
    return this.viewCart(user);
  }

  removeFromCart(user: UserProfile, dishId: string): CartView {
    this.db
      .prepare(`DELETE FROM cart_items WHERE user_id = ? AND dish_id = ?`)
      .run(user.id, dishId.trim().toUpperCase());
    return this.viewCart(user);
  }

  clearCart(user: UserProfile): CartView {
    this.db.prepare(`DELETE FROM cart_items WHERE user_id = ?`).run(user.id);
    return this.viewCart(user);
  }

  previewOrder(user: UserProfile, deliveryAddressOverride?: string): OrderPreview {
    const cart = this.viewCart(user);
    if (cart.items.length === 0 || !cart.restaurant_id) {
      throw new GuardrailError('EMPTY_CART', 'Your cart is empty. Add at least one dish before previewing an order.');
    }

    const restaurant = this.getRestaurantById(cart.restaurant_id, user, false);
    if (!restaurant) {
      throw new GuardrailError('NOT_FOUND', `Restaurant ${cart.restaurant_id} not found.`);
    }
    const openCheck = checkRestaurantOpen(restaurant);
    if (!openCheck.ok) {
      throw new GuardrailError('RESTAURANT_CLOSED', openCheck.reason!);
    }

    // Re-validate every item against user's current diet/allergens
    for (const item of cart.items) {
      const safety = checkDishSafetyForUser(user, item);
      if (!safety.safe) {
        throw new GuardrailError(
          safety.blocked_allergens.length > 0 ? 'ALLERGEN_BLOCKED' : 'DIET_BLOCKED',
          `Item "${item.name}" is unsafe for your profile: ${safety.reasons.join('; ')}. Remove it before ordering.`,
        );
      }
    }

    const delivery_address = deliveryAddressOverride?.trim() || user.address;
    const cart_hash = hashCartSnapshot(
      user.id,
      cart.restaurant_id,
      delivery_address,
      cart.items,
      cart.total,
    );
    const confirmation_id = `CNF_${crypto.randomBytes(12).toString('base64url')}`;
    const now = new Date();
    const expires = new Date(now.getTime() + this.confirmationTtlMs);
    const requires_high_value_confirmation = requiresHighValueConfirmation(cart.total);

    const preview: OrderPreview = {
      confirmation_id,
      expires_at: expires.toISOString(),
      cart_hash,
      restaurant_id: cart.restaurant_id,
      restaurant_name: cart.restaurant_name!,
      delivery_address,
      city: user.city,
      items: cart.items,
      subtotal: cart.subtotal,
      delivery_fee: cart.delivery_fee,
      tax: cart.tax,
      total: cart.total,
      estimated_eta_minutes: cart.estimated_eta_minutes ?? 25,
      requires_high_value_confirmation,
      high_value_threshold: HIGH_VALUE_THRESHOLD,
      message: requires_high_value_confirmation
        ? `High-value order (₹${cart.total} > ₹${HIGH_VALUE_THRESHOLD}). Please confirm explicitly that you want to spend ₹${cart.total} before placing.`
        : `Ready to place your order of ₹${cart.total} from ${cart.restaurant_name} (ETA ~${cart.estimated_eta_minutes} min). Reply "yes" to confirm.`,
    };

    this.db
      .prepare(
        `INSERT INTO order_confirmations (id, user_id, restaurant_id, cart_hash, snapshot_json, total, requires_high_value_ack, created_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        confirmation_id,
        user.id,
        cart.restaurant_id,
        cart_hash,
        JSON.stringify(preview),
        cart.total,
        requires_high_value_confirmation ? 1 : 0,
        now.toISOString(),
        expires.toISOString(),
      );

    return preview;
  }

  placeOrder(
    user: UserProfile,
    confirmationId: string,
    opts?: { acknowledge_high_value?: boolean },
  ): Order {
    if (!confirmationId || !confirmationId.trim()) {
      throw new GuardrailError(
        'CONFIRMATION_REQUIRED',
        'A valid confirmation_id from preview_order is required to place an order.',
      );
    }

    const row = this.db
      .prepare(`SELECT * FROM order_confirmations WHERE id = ?`)
      .get(confirmationId.trim()) as
      | {
          id: string;
          user_id: string;
          restaurant_id: string;
          cart_hash: string;
          snapshot_json: string;
          total: number;
          requires_high_value_ack: number;
          created_at: string;
          expires_at: string;
          used_at: string | null;
        }
      | undefined;

    if (!row) {
      throw new GuardrailError(
        'INVALID_CONFIRMATION_ID',
        'Invalid confirmation_id. Call preview_order first to get a valid confirmation id.',
      );
    }
    if (row.user_id !== user.id) {
      throw new GuardrailError(
        'FORBIDDEN_CONFIRMATION_ID',
        'This confirmation_id belongs to a different user.',
      );
    }
    if (row.used_at) {
      throw new GuardrailError(
        'CONFIRMATION_USED',
        'This confirmation_id has already been used. Call preview_order to create a new confirmation.',
      );
    }
    if (Date.parse(row.expires_at) <= Date.now()) {
      throw new GuardrailError(
        'CONFIRMATION_EXPIRED',
        'This confirmation_id has expired. Call preview_order again to review and re-confirm.',
      );
    }

    const preview = JSON.parse(row.snapshot_json) as OrderPreview;

    // Verify cart hasn't changed since preview_order
    const cart = this.viewCart(user);
    if (cart.items.length === 0 || !cart.restaurant_id) {
      throw new GuardrailError('EMPTY_CART', 'Your cart is empty. Cannot place order.');
    }
    const currentHash = hashCartSnapshot(
      user.id,
      cart.restaurant_id,
      preview.delivery_address,
      cart.items,
      cart.total,
    );
    if (currentHash !== row.cart_hash) {
      throw new GuardrailError(
        'CART_MODIFIED',
        'Your cart changed after preview_order was called. Call preview_order again for an updated confirmation_id.',
      );
    }

    // Re-check restaurant open status
    const restaurant = this.getRestaurantById(cart.restaurant_id, user, false);
    if (!restaurant || !restaurant.is_open) {
      throw new GuardrailError(
        'RESTAURANT_CLOSED',
        `${restaurant?.name ?? cart.restaurant_id} is closed and cannot accept orders.`,
      );
    }

    // Re-check diet & allergens
    for (const item of cart.items) {
      const safety = checkDishSafetyForUser(user, item);
      if (!safety.safe) {
        throw new GuardrailError(
          safety.blocked_allergens.length > 0 ? 'ALLERGEN_BLOCKED' : 'DIET_BLOCKED',
          `Item "${item.name}" is unsafe for your profile: ${safety.reasons.join('; ')}.`,
        );
      }
    }

    // M5: High-value (> ₹2,000) re-confirmation guardrail
    if (row.requires_high_value_ack && !opts?.acknowledge_high_value) {
      throw new GuardrailError(
        'HIGH_VALUE_ACK_REQUIRED',
        `This order total (₹${cart.total}) exceeds ₹${HIGH_VALUE_THRESHOLD}. Explicit re-confirmation (acknowledge_high_value: true) is required.`,
        { total: cart.total, threshold: HIGH_VALUE_THRESHOLD },
      );
    }

    const now = new Date().toISOString();
    const orderId = `ORD_${crypto.randomBytes(5).toString('hex').toUpperCase()}`;
    const events: OrderEvent[] = [
      { status: 'PLACED', note: STATUS_NOTES.PLACED, timestamp: now },
    ];

    this.db.exec('BEGIN TRANSACTION');
    try {
      const markUsed = this.db
        .prepare(`UPDATE order_confirmations SET used_at = ? WHERE id = ? AND used_at IS NULL`)
        .run(now, row.id);
      if (markUsed.changes !== 1) {
        throw new GuardrailError('CONFIRMATION_USED', 'Confirmation ID was already redeemed.');
      }

      this.db
        .prepare(
          `INSERT INTO orders (
            id, user_id, restaurant_id, restaurant_name, delivery_address, city,
            items_json, subtotal, delivery_fee, tax, total, status,
            estimated_eta_minutes, confirmation_id, events_json, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          orderId,
          user.id,
          cart.restaurant_id,
          cart.restaurant_name!,
          preview.delivery_address,
          user.city,
          JSON.stringify(cart.items),
          cart.subtotal,
          cart.delivery_fee,
          cart.tax,
          cart.total,
          'PLACED',
          preview.estimated_eta_minutes,
          row.id,
          JSON.stringify(events),
          now,
          now,
        );

      this.db.prepare(`DELETE FROM cart_items WHERE user_id = ?`).run(user.id);
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }

    const order = this.getOrder(user, orderId);
    this.orderEvents.emit(`order:${order.id}`, order);
    this.orderEvents.emit(`user:${user.id}`, order);
    this.scheduleNextSimulationStep(order.id);
    return order;
  }

  private scheduleNextSimulationStep(orderId: string): void {
    if (this.simIntervalMs <= 0) return;
    const existing = this.timers.get(orderId);
    if (existing) clearTimeout(existing);

    const timer = setTimeout(() => {
      this.timers.delete(orderId);
      try {
        const updated = this.advanceOrderStatusInternal(orderId);
        if (updated && updated.status !== 'DELIVERED' && updated.status !== 'CANCELLED') {
          this.scheduleNextSimulationStep(orderId);
        }
      } catch {
        // Order may have been deleted in tests
      }
    }, this.simIntervalMs);
    timer.unref?.();
    this.timers.set(orderId, timer);
  }

  private advanceOrderStatusInternal(orderId: string): Order | null {
    const row = this.db.prepare(`SELECT * FROM orders WHERE id = ?`).get(orderId) as
      | OrderRow
      | undefined;
    if (!row) return null;
    if (row.status === 'DELIVERED' || row.status === 'CANCELLED') return this.mapOrder(row);

    const idx = ORDER_LIFECYCLE.indexOf(row.status);
    if (idx < 0 || idx >= ORDER_LIFECYCLE.length - 1) return this.mapOrder(row);

    const nextStatus = ORDER_LIFECYCLE[idx + 1];
    const now = new Date().toISOString();
    const events: OrderEvent[] = JSON.parse(row.events_json);
    events.push({ status: nextStatus, note: STATUS_NOTES[nextStatus], timestamp: now });

    this.db
      .prepare(`UPDATE orders SET status = ?, events_json = ?, updated_at = ? WHERE id = ?`)
      .run(nextStatus, JSON.stringify(events), now, orderId);

    const updated = this.mapOrder({
      ...row,
      status: nextStatus,
      events_json: JSON.stringify(events),
      updated_at: now,
    });
    this.orderEvents.emit(`order:${updated.id}`, updated);
    this.orderEvents.emit(`user:${updated.user_id}`, updated);
    return updated;
  }

  advanceOrderStatus(user: UserProfile, orderId: string): Order {
    const existing = this.getOrder(user, orderId);
    if (existing.status === 'DELIVERED' || existing.status === 'CANCELLED') {
      return existing;
    }
    const timer = this.timers.get(existing.id);
    if (timer) {
      clearTimeout(timer);
      this.timers.delete(existing.id);
    }
    const updated = this.advanceOrderStatusInternal(existing.id)!;
    if (updated.status !== 'DELIVERED' && updated.status !== 'CANCELLED') {
      this.scheduleNextSimulationStep(updated.id);
    }
    return updated;
  }

  listOrders(user: UserProfile, limit = 20): Order[] {
    const rows = this.db
      .prepare(`SELECT * FROM orders WHERE user_id = ? ORDER BY created_at DESC LIMIT ?`)
      .all(user.id, limit) as unknown as OrderRow[];
    return rows.map((r) => this.mapOrder(r));
  }

  getOrder(user: UserProfile, orderId: string): Order {
    const row = this.db
      .prepare(`SELECT * FROM orders WHERE id = ?`)
      .get(orderId.trim().toUpperCase()) as OrderRow | undefined;
    if (!row) {
      throw new GuardrailError('NOT_FOUND', `Order ${orderId} not found.`);
    }
    if (row.user_id !== user.id) {
      throw new GuardrailError('FORBIDDEN', `Order ${orderId} does not belong to you.`);
    }
    return this.mapOrder(row);
  }

  cancelOrder(user: UserProfile, orderId: string, reason?: string): Order {
    const order = this.getOrder(user, orderId);
    if (order.status === 'CANCELLED') {
      throw new GuardrailError('ALREADY_CANCELLED', `Order ${order.id} is already cancelled.`);
    }
    if (order.status === 'DELIVERED') {
      throw new GuardrailError('CANNOT_CANCEL', `Order ${order.id} has already been delivered and cannot be cancelled.`);
    }

    const timer = this.timers.get(order.id);
    if (timer) {
      clearTimeout(timer);
      this.timers.delete(order.id);
    }

    const now = new Date().toISOString();
    const events: OrderEvent[] = [
      ...order.events,
      {
        status: 'CANCELLED',
        note: reason?.trim() ? `Cancelled: ${reason.trim()}` : STATUS_NOTES.CANCELLED,
        timestamp: now,
      },
    ];

    this.db
      .prepare(`UPDATE orders SET status = 'CANCELLED', events_json = ?, updated_at = ? WHERE id = ? AND user_id = ?`)
      .run(JSON.stringify(events), now, order.id, user.id);

    const updated = this.getOrder(user, order.id);
    this.orderEvents.emit(`order:${updated.id}`, updated);
    this.orderEvents.emit(`user:${user.id}`, updated);
    return updated;
  }

  // G2: Preference memory from past orders
  getUserPreferences(user: UserProfile): {
    total_orders: number;
    favorite_restaurants: Array<{ restaurant_id: string; restaurant_name: string; count: number }>;
    usual_dishes: Array<{ dish_id: string; name: string; restaurant_id: string; restaurant_name: string; count: number; unit_price: number }>;
    avg_spice_level: number | null;
  } {
    const orders = this.listOrders(user, 50).filter((o) => o.status !== 'CANCELLED');
    const restCounts = new Map<string, { name: string; count: number }>();
    const dishCounts = new Map<
      string,
      { name: string; restaurant_id: string; restaurant_name: string; count: number; unit_price: number }
    >();
    let spiceSum = 0;
    let spiceCount = 0;

    for (const o of orders) {
      const r = restCounts.get(o.restaurant_id);
      restCounts.set(o.restaurant_id, { name: o.restaurant_name, count: (r?.count ?? 0) + 1 });
      for (const item of o.items) {
        const d = dishCounts.get(item.dish_id);
        dishCounts.set(item.dish_id, {
          name: item.name,
          restaurant_id: item.restaurant_id,
          restaurant_name: item.restaurant_name,
          count: (d?.count ?? 0) + item.quantity,
          unit_price: item.unit_price,
        });
        spiceSum += item.spice_level * item.quantity;
        spiceCount += item.quantity;
      }
    }

    return {
      total_orders: orders.length,
      favorite_restaurants: [...restCounts.entries()]
        .map(([restaurant_id, v]) => ({ restaurant_id, restaurant_name: v.name, count: v.count }))
        .sort((a, b) => b.count - a.count)
        .slice(0, 3),
      usual_dishes: [...dishCounts.entries()]
        .map(([dish_id, v]) => ({ dish_id, ...v }))
        .sort((a, b) => b.count - a.count)
        .slice(0, 5),
      avg_spice_level: spiceCount > 0 ? Math.round((spiceSum / spiceCount) * 10) / 10 : null,
    };
  }

  // Bonus: Time-of-day suggestions respecting diet & allergens
  getTimeOfDaySuggestions(user: UserProfile, hourOverride?: number): {
    slot: string;
    greeting: string;
    dishes: Array<Dish & { eta_minutes: number; restaurant_cuisine: string }>;
  } {
    const hour = hourOverride ?? new Date().getHours();
    let slot = 'dinner';
    let greeting = 'Evening cravings? Here are top safe picks for dinner.';
    let cuisines: string[] = ['North Indian', 'Biryani', 'Chinese'];
    if (hour >= 6 && hour < 11) {
      slot = 'breakfast';
      greeting = 'Good morning! Quick breakfast picks matched to your profile.';
      cuisines = ['South Indian', 'Healthy'];
    } else if (hour >= 11 && hour < 16) {
      slot = 'lunch';
      greeting = 'Lunchtime! Fast, filling options under your budget.';
      cuisines = ['South Indian', 'North Indian', 'Biryani', 'Healthy'];
    } else if (hour >= 16 && hour < 19) {
      slot = 'snacks';
      greeting = 'Chai-time snacks & sweet bites picked safely for you.';
      cuisines = ['Street Food', 'Desserts', 'South Indian'];
    } else if (hour >= 22 || hour < 6) {
      slot = 'late-night';
      greeting = 'Late-night hunger? Only open kitchens with safe dishes.';
      cuisines = ['Biryani', 'Chinese', 'Street Food'];
    }

    const candidates = this.searchSafeDishes(user, {
      max_price: Math.min(user.budget, 450),
      open_only: true,
      limit: 30,
    });
    const preferred = candidates.filter((d) => cuisines.includes(d.restaurant_cuisine));
    const picks = (preferred.length >= 4 ? preferred : candidates).slice(0, 4);

    return { slot, greeting, dishes: picks };
  }

  // Bonus: Group orders via shareable code
  createGroupOrder(user: UserProfile, restaurantId: string): GroupOrder {
    const rest = this.getRestaurantById(restaurantId, user, true);
    if (!rest) throw new GuardrailError('NOT_FOUND', `Restaurant ${restaurantId} not found.`);
    if (!rest.is_open) throw new GuardrailError('RESTAURANT_CLOSED', `${rest.name} is currently closed.`);

    const code = `GRP-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    this.db
      .prepare(`INSERT INTO group_orders (code, host_user_id, restaurant_id, status, created_at) VALUES (?, ?, ?, 'OPEN', ?)`)
      .run(code, user.id, rest.id, new Date().toISOString());

    return this.getGroupOrder(code);
  }

  getGroupOrder(code: string): GroupOrder {
    const row = this.db
      .prepare(
        `SELECT g.*, u.name AS host_name, r.name AS restaurant_name, r.city AS city
         FROM group_orders g
         JOIN users u ON u.id = g.host_user_id
         JOIN restaurants r ON r.id = g.restaurant_id
         WHERE g.code = ?`,
      )
      .get(code.trim().toUpperCase()) as
      | {
          code: string;
          host_user_id: string;
          host_name: string;
          restaurant_id: string;
          restaurant_name: string;
          city: string;
          status: 'OPEN' | 'LOCKED' | 'PLACED';
          created_at: string;
        }
      | undefined;

    if (!row) throw new GuardrailError('NOT_FOUND', `Group order ${code} not found.`);

    const itemRows = this.db
      .prepare(
        `SELECT gi.id, gi.member_name, gi.dish_id, gi.quantity, d.name AS dish_name, d.price AS unit_price
         FROM group_order_items gi
         JOIN dishes d ON d.id = gi.dish_id
         WHERE gi.group_code = ?
         ORDER BY gi.id ASC`,
      )
      .all(row.code) as unknown as Array<{
      id: number;
      member_name: string;
      dish_id: string;
      quantity: number;
      dish_name: string;
      unit_price: number;
    }>;

    const items = itemRows.map((i) => ({
      ...i,
      line_total: i.unit_price * i.quantity,
    }));

    return {
      code: row.code,
      host_user_id: row.host_user_id,
      host_name: row.host_name,
      restaurant_id: row.restaurant_id,
      restaurant_name: row.restaurant_name,
      city: row.city,
      status: row.status,
      items,
      total: items.reduce((s, i) => s + i.line_total, 0),
      created_at: row.created_at,
    };
  }

  addGroupOrderItem(
    code: string,
    memberName: string,
    dishId: string,
    quantity = 1,
  ): GroupOrder {
    const group = this.getGroupOrder(code);
    if (group.status !== 'OPEN') {
      throw new GuardrailError('GROUP_CLOSED', `Group order ${group.code} is no longer accepting items.`);
    }
    const dish = this.getDishById(dishId);
    if (!dish || dish.restaurant_id !== group.restaurant_id) {
      throw new GuardrailError('INVALID_DISH', `Dish ${dishId} does not belong to ${group.restaurant_name}.`);
    }
    this.db
      .prepare(
        `INSERT INTO group_order_items (group_code, member_name, dish_id, quantity, added_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(group.code, memberName.trim() || 'Friend', dish.id, Math.max(1, Math.min(20, Math.floor(quantity))), new Date().toISOString());

    return this.getGroupOrder(group.code);
  }
}

export { isDietAllowed };
