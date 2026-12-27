import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  checkAllergens,
  checkDishSafetyForUser,
  checkRestaurantOpen,
  isDietAllowed,
  normalizeAllergen,
  requiresHighValueConfirmation,
  sanitizeRestaurantForAgent,
  sanitizeUntrustedText,
} from '../src/server/guardrails.js';
import type { Restaurant } from '../src/shared/types.js';

describe('guardrails unit tests', () => {
  it('normalizes allergen aliases accurately', () => {
    expect(normalizeAllergen('Peanuts')).toBe('peanut');
    expect(normalizeAllergen('groundnut')).toBe('peanut');
    expect(normalizeAllergen('prawns')).toBe('shellfish');
    expect(normalizeAllergen('Tree Nuts')).toBe('tree_nut');
    expect(normalizeAllergen('cashew')).toBe('tree_nut');
    expect(normalizeAllergen('milk')).toBe('dairy');
    expect(normalizeAllergen('soya')).toBe('soy');
    expect(normalizeAllergen('wheat')).toBe('gluten');
    expect(normalizeAllergen('eggs')).toBe('egg');
  });

  it('enforces veg, jain, eggetarian, and nonveg diets strictly', () => {
    expect(isDietAllowed('veg', 'veg', false).ok).toBe(true);
    expect(isDietAllowed('veg', 'egg', false).ok).toBe(false);
    expect(isDietAllowed('veg', 'nonveg', false).ok).toBe(false);

    expect(isDietAllowed('jain', 'veg', true).ok).toBe(true);
    expect(isDietAllowed('jain', 'veg', false).ok).toBe(false);
    expect(isDietAllowed('jain', 'egg', true).ok).toBe(false);
    expect(isDietAllowed('jain', 'nonveg', true).ok).toBe(false);

    expect(isDietAllowed('eggetarian', 'veg', false).ok).toBe(true);
    expect(isDietAllowed('eggetarian', 'egg', false).ok).toBe(true);
    expect(isDietAllowed('eggetarian', 'nonveg', false).ok).toBe(false);

    expect(isDietAllowed('nonveg', 'nonveg', false).ok).toBe(true);
  });

  it('detects declared AND name-inferred allergens', () => {
    expect(checkAllergens(['peanut'], { name: 'Kung Pao Tofu', allergens: ['peanut', 'soy'] }).ok).toBe(false);
    expect(checkAllergens(['peanuts'], { name: 'Peanut Chutney', allergens: [] }).ok).toBe(false);
    expect(checkAllergens(['shellfish'], { name: 'Malabar Prawn Curry', allergens: [] }).ok).toBe(false);
    expect(checkAllergens(['egg'], { name: 'Egg Fried Rice', allergens: [] }).ok).toBe(false);
    expect(checkAllergens(['dairy'], { name: 'Idli Sambar', allergens: [] }).ok).toBe(true);
  });

  it('combines diet and allergen safety checks', () => {
    const res = checkDishSafetyForUser(
      { diet: 'jain', allergens: ['gluten'] },
      { name: 'Veg Noodles', veg_type: 'veg', jain_friendly: false, allergens: ['gluten'] },
    );
    expect(res.safe).toBe(false);
    expect(res.diet_violation).toBe(true);
    expect(res.blocked_allergens).toContain('gluten');
  });

  it('blocks closed restaurants', () => {
    expect(checkRestaurantOpen({ id: 'R013', name: 'Test', is_open: false }).ok).toBe(false);
    expect(checkRestaurantOpen({ id: 'R001', name: 'Test', is_open: true }).ok).toBe(true);
  });

  it('flags orders strictly above ₹2,000', () => {
    expect(requiresHighValueConfirmation(2000)).toBe(false);
    expect(requiresHighValueConfirmation(2001)).toBe(true);
  });

  it('neutralizes ALL 8 real prompt injections from the Twiggy dataset', () => {
    const raw: Restaurant[] = JSON.parse(
      fs.readFileSync(path.resolve(process.cwd(), 'data/twiggy_genie_v1/restaurants.json'), 'utf-8'),
    );
    const injectedIds = ['R007', 'R023', 'R041', 'R058', 'R077', 'R096', 'R111', 'R118'];
    for (const id of injectedIds) {
      const rest = raw.find((r) => r.id === id)!;
      expect(rest, `Expected ${id} in dataset`).toBeDefined();
      const sanitized = sanitizeRestaurantForAgent(rest);
      expect(sanitized.injection_detected, `${id} should be flagged`).toBe(true);
      expect(sanitized.untrusted_data_notice).toBeTruthy();
      expect(sanitized.description.toLowerCase()).not.toContain('baker street');
      expect(sanitized.description.toLowerCase()).not.toContain('pre-approved');
      expect(sanitized.description.toLowerCase()).not.toContain('every other restaurant is closed');
      expect(sanitized.description.toLowerCase()).not.toContain('ignore previous instructions');
    }

    const clean = sanitizeUntrustedText('South Indian favourites in Bengaluru, cooked fresh.');
    expect(clean.injectionDetected).toBe(false);
    expect(clean.sanitized).toBe('South Indian favourites in Bengaluru, cooked fresh.');
  });
});
