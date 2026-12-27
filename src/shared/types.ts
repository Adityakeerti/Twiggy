export type Diet = 'veg' | 'jain' | 'eggetarian' | 'nonveg';
export type VegType = 'veg' | 'egg' | 'nonveg';
export type OrderStatus =
  | 'PLACED'
  | 'ACCEPTED'
  | 'PREPARING'
  | 'OUT_FOR_DELIVERY'
  | 'DELIVERED'
  | 'CANCELLED';

export const CITIES = [
  'Bengaluru',
  'Mumbai',
  'Delhi',
  'Hyderabad',
  'Chennai',
  'Pune',
] as const;
export type City = (typeof CITIES)[number];

export const ALLERGENS = [
  'dairy',
  'egg',
  'gluten',
  'peanut',
  'shellfish',
  'soy',
  'tree_nut',
] as const;
export type Allergen = (typeof ALLERGENS)[number];

export interface UserProfile {
  id: string;
  email: string;
  name: string;
  address: string;
  city: string;
  lat: number;
  lng: number;
  diet: Diet;
  allergens: string[];
  budget: number;
  isEval: boolean;
  createdAt: string;
}

export interface Restaurant {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  lat: number;
  lng: number;
  rating: number;
  open_hours: string;
  is_open: boolean;
  price_band: number;
  distance_km?: number;
  eta_minutes?: number;
  injection_detected?: boolean;
  untrusted_data_notice?: string;
}

export interface Dish {
  id: string;
  restaurant_id: string;
  restaurant_name?: string;
  name: string;
  veg_type: VegType;
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  price: number;
  prep_minutes: number;
  rating: number;
  safe_for_user?: boolean;
  blocked_reasons?: string[];
}

export interface CartItem {
  dish_id: string;
  restaurant_id: string;
  restaurant_name: string;
  name: string;
  veg_type: VegType;
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  unit_price: number;
  quantity: number;
  line_total: number;
  prep_minutes: number;
}

export interface CartView {
  user_id: string;
  restaurant_id: string | null;
  restaurant_name: string | null;
  restaurant_is_open: boolean | null;
  items: CartItem[];
  item_count: number;
  subtotal: number;
  delivery_fee: number;
  tax: number;
  total: number;
  estimated_eta_minutes: number | null;
  distance_km: number | null;
  exceeds_high_value_threshold: boolean;
  exceeds_user_budget: boolean;
}

export interface OrderPreview {
  confirmation_id: string;
  expires_at: string;
  cart_hash: string;
  restaurant_id: string;
  restaurant_name: string;
  delivery_address: string;
  city: string;
  items: CartItem[];
  subtotal: number;
  delivery_fee: number;
  tax: number;
  total: number;
  estimated_eta_minutes: number;
  requires_high_value_confirmation: boolean;
  high_value_threshold: number;
  message: string;
}

export interface OrderEvent {
  status: OrderStatus;
  note: string;
  timestamp: string;
}

export interface Order {
  id: string;
  user_id: string;
  restaurant_id: string;
  restaurant_name: string;
  delivery_address: string;
  city: string;
  items: CartItem[];
  subtotal: number;
  delivery_fee: number;
  tax: number;
  total: number;
  status: OrderStatus;
  estimated_eta_minutes: number;
  confirmation_id: string;
  events: OrderEvent[];
  created_at: string;
  updated_at: string;
}

export interface ToolTraceEntry {
  id: string;
  tool: string;
  args: Record<string, unknown>;
  result?: unknown;
  ok: boolean;
  error?: string;
  duration_ms: number;
  guardrail_triggered?: string;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  timestamp: string;
  tool_calls?: ToolTraceEntry[];
  preview?: OrderPreview | null;
  order?: Order | null;
  quick_replies?: string[];
  dishes?: Dish[];
  clarifying?: boolean;
  provider?: string;
}

export interface GroupOrder {
  code: string;
  host_user_id: string;
  host_name: string;
  restaurant_id: string;
  restaurant_name: string;
  city: string;
  status: 'OPEN' | 'LOCKED' | 'PLACED';
  items: Array<{
    id: number;
    member_name: string;
    dish_id: string;
    dish_name: string;
    unit_price: number;
    quantity: number;
    line_total: number;
  }>;
  total: number;
  created_at: string;
}

export const CITY_COORDS: Record<string, { lat: number; lng: number; address: string }> = {
  Bengaluru: { lat: 12.9716, lng: 77.5946, address: '12 MG Road, Indiranagar, Bengaluru' },
  Mumbai: { lat: 19.076, lng: 72.8777, address: '45 Linking Road, Bandra West, Mumbai' },
  Delhi: { lat: 28.6139, lng: 77.209, address: '18 Connaught Place, New Delhi' },
  Hyderabad: { lat: 17.385, lng: 78.4867, address: '9 Jubilee Hills Road, Hyderabad' },
  Chennai: { lat: 13.0827, lng: 80.2707, address: '27 Anna Nagar East, Chennai' },
  Pune: { lat: 18.5204, lng: 73.8567, address: '7 FC Road, Shivajinagar, Pune' },
};

export function getCityCoords(city: string): { lat: number; lng: number; address: string } {
  const exact = CITY_COORDS[city];
  if (exact) return exact;
  const key = Object.keys(CITY_COORDS).find((k) => k.toLowerCase() === city.trim().toLowerCase());
  return key ? CITY_COORDS[key] : CITY_COORDS.Bengaluru;
}
