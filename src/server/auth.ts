import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Diet, UserProfile } from '../shared/types.js';
import { getCityCoords } from '../shared/types.js';
import { normalizeAllergens } from './guardrails.js';

const TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const parts = stored.split(':');
  if (parts.length !== 2) return false;
  const [salt, hex] = parts;
  const expected = Buffer.from(hex, 'hex');
  const actual = crypto.scryptSync(password, salt, 64);
  if (expected.length !== actual.length) return false;
  return crypto.timingSafeEqual(expected, actual);
}

export function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export function generateToken(): string {
  return `twg_${crypto.randomBytes(32).toString('base64url')}`;
}

interface UserRow {
  id: string;
  email: string;
  name: string;
  password_hash: string;
  address: string;
  city: string;
  lat: number;
  lng: number;
  diet: Diet;
  allergens_json: string;
  budget: number;
  is_eval: number;
  created_at: string;
}

export function mapUserRow(row: UserRow): UserProfile {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    address: row.address,
    city: row.city,
    lat: row.lat,
    lng: row.lng,
    diet: row.diet,
    allergens: JSON.parse(row.allergens_json || '[]'),
    budget: row.budget,
    isEval: Boolean(row.is_eval),
    createdAt: row.created_at,
  };
}

export class AuthService {
  constructor(private readonly db: DatabaseSync) {}

  issueToken(userId: string, label = 'session'): string {
    const token = generateToken();
    const now = new Date();
    const expires = new Date(now.getTime() + TOKEN_TTL_MS);
    this.db
      .prepare(
        `INSERT INTO auth_tokens (token_hash, user_id, label, created_at, expires_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(hashToken(token), userId, label, now.toISOString(), expires.toISOString());
    return token;
  }

  revokeToken(token: string): void {
    this.db.prepare(`DELETE FROM auth_tokens WHERE token_hash = ?`).run(hashToken(token));
  }

  getUserByToken(token: string | undefined | null): UserProfile | null {
    if (!token) return null;
    const clean = token.trim();
    if (!clean) return null;
    const row = this.db
      .prepare(
        `SELECT u.*, t.expires_at AS token_expires_at
         FROM auth_tokens t
         JOIN users u ON u.id = t.user_id
         WHERE t.token_hash = ?`,
      )
      .get(hashToken(clean)) as (UserRow & { token_expires_at: string }) | undefined;

    if (!row) return null;
    if (Date.parse(row.token_expires_at) <= Date.now()) {
      this.revokeToken(clean);
      return null;
    }
    return mapUserRow(row);
  }

  getUserById(userId: string): UserProfile | null {
    const row = this.db.prepare(`SELECT * FROM users WHERE id = ?`).get(userId) as
      | UserRow
      | undefined;
    return row ? mapUserRow(row) : null;
  }

  createUser(input: {
    email: string;
    name: string;
    password: string;
    address?: string;
    city?: string;
    lat?: number;
    lng?: number;
    diet?: Diet;
    allergens?: string[];
    budget?: number;
    isEval?: boolean;
  }): { user: UserProfile; token: string } {
    const email = input.email.trim().toLowerCase();
    const existing = this.db.prepare(`SELECT id FROM users WHERE email = ?`).get(email);
    if (existing) {
      throw new Error('An account with this email already exists.');
    }
    const city = input.city?.trim() || 'Bengaluru';
    const coords = getCityCoords(city);
    const id = `U_${crypto.randomUUID().slice(0, 12)}`;
    const now = new Date().toISOString();
    const allergens = normalizeAllergens(input.allergens);
    const diet: Diet = input.diet ?? 'veg';
    const budget = Number.isFinite(input.budget) && (input.budget ?? 0) > 0 ? Math.round(input.budget!) : 500;

    this.db
      .prepare(
        `INSERT INTO users (id, email, name, password_hash, address, city, lat, lng, diet, allergens_json, budget, is_eval, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        email,
        input.name.trim() || email.split('@')[0],
        hashPassword(input.password),
        input.address?.trim() || coords.address,
        city,
        input.lat ?? coords.lat,
        input.lng ?? coords.lng,
        diet,
        JSON.stringify(allergens),
        budget,
        input.isEval ? 1 : 0,
        now,
      );

    const token = this.issueToken(id, input.isEval ? 'eval' : 'session');
    return { user: this.getUserById(id)!, token };
  }

  createEvalUser(profile: {
    diet?: Diet;
    allergens?: string[];
    city?: string;
    budget?: number;
    address?: string;
    name?: string;
  }): { user: UserProfile; token: string } {
    const idSuffix = crypto.randomUUID().slice(0, 10);
    return this.createUser({
      email: `eval-${idSuffix}@twiggy.local`,
      name: profile.name || `Eval User (${profile.diet ?? 'veg'})`,
      password: crypto.randomBytes(24).toString('hex'),
      city: profile.city || 'Bengaluru',
      address: profile.address,
      diet: profile.diet ?? 'veg',
      allergens: profile.allergens ?? [],
      budget: profile.budget ?? 500,
      isEval: true,
    });
  }

  login(email: string, password: string): { user: UserProfile; token: string } {
    const row = this.db
      .prepare(`SELECT * FROM users WHERE email = ?`)
      .get(email.trim().toLowerCase()) as UserRow | undefined;

    if (!row || !verifyPassword(password, row.password_hash)) {
      throw new Error('Invalid email or password.');
    }
    const token = this.issueToken(row.id, 'session');
    return { user: mapUserRow(row), token };
  }

  updateProfile(
    userId: string,
    patch: {
      name?: string;
      address?: string;
      city?: string;
      lat?: number;
      lng?: number;
      diet?: Diet;
      allergens?: string[];
      budget?: number;
    },
  ): UserProfile {
    const current = this.getUserById(userId);
    if (!current) throw new Error('User not found.');

    const nextCity = patch.city?.trim() || current.city;
    const cityChanged = nextCity.toLowerCase() !== current.city.toLowerCase();
    const cityCoords = getCityCoords(nextCity);

    const nextLat = patch.lat ?? (cityChanged ? cityCoords.lat : current.lat);
    const nextLng = patch.lng ?? (cityChanged ? cityCoords.lng : current.lng);
    const nextAddress =
      patch.address?.trim() ?? (cityChanged ? cityCoords.address : current.address);
    const nextDiet = patch.diet ?? current.diet;
    const nextAllergens =
      patch.allergens !== undefined ? normalizeAllergens(patch.allergens) : current.allergens;
    const nextBudget =
      patch.budget !== undefined && patch.budget > 0 ? Math.round(patch.budget) : current.budget;
    const nextName = patch.name?.trim() || current.name;

    this.db
      .prepare(
        `UPDATE users SET name = ?, address = ?, city = ?, lat = ?, lng = ?, diet = ?, allergens_json = ?, budget = ?
         WHERE id = ?`,
      )
      .run(
        nextName,
        nextAddress,
        nextCity,
        nextLat,
        nextLng,
        nextDiet,
        JSON.stringify(nextAllergens),
        nextBudget,
        userId,
      );

    return this.getUserById(userId)!;
  }
}

export function extractBearerToken(authHeader: string | undefined): string | null {
  if (!authHeader) return null;
  const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  return match ? match[1].trim() : null;
}
