import express, { type NextFunction, type Request, type Response } from 'express';
import cors from 'cors';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type { Diet, Order, UserProfile } from '../shared/types.js';
import { GenieAgentService } from './agent/genie.js';
import { AuthService, extractBearerToken } from './auth.js';
import { CommerceService } from './commerce.js';
import { openDatabase } from './db/schema.js';
import { seedCatalog } from './db/seed.js';
import { GuardrailError, HIGH_VALUE_THRESHOLD } from './guardrails.js';
import { createMcpHttpHandler } from './mcp.js';
import { detectLlmConfig } from './agent/llm-runner.js';

interface AuthedRequest extends Request {
  user?: UserProfile;
  bearerToken?: string;
}

const dietSchema = z.enum(['veg', 'jain', 'eggetarian', 'nonveg']);

const evalTokenSchema = z.object({
  diet: dietSchema.default('veg'),
  allergens: z.array(z.string()).default([]),
  city: z.string().min(1).default('Bengaluru'),
  budget: z.number().positive().default(500),
  address: z.string().optional(),
  name: z.string().optional(),
});

const signupSchema = z.object({
  email: z.string().email(),
  password: z.string().min(6),
  name: z.string().min(1).max(80),
  city: z.string().min(1).default('Bengaluru'),
  address: z.string().optional(),
  diet: dietSchema.default('veg'),
  allergens: z.array(z.string()).default([]),
  budget: z.number().positive().default(500),
});

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

const profilePatchSchema = z.object({
  name: z.string().min(1).max(80).optional(),
  city: z.string().min(1).optional(),
  address: z.string().min(3).max(200).optional(),
  lat: z.number().optional(),
  lng: z.number().optional(),
  diet: dietSchema.optional(),
  allergens: z.array(z.string()).optional(),
  budget: z.number().positive().max(100000).optional(),
});

export interface AppOptions {
  dbPath?: string;
  simIntervalMs?: number;
  confirmationTtlMs?: number;
  mcpBaseUrl?: string;
}

export function createApp(opts: AppOptions = {}) {
  const dbPath = opts.dbPath ?? process.env.DATABASE_PATH ?? './data/twiggy.db';
  const db = openDatabase(dbPath);

  const countRow = db.prepare(`SELECT COUNT(*) AS cnt FROM restaurants`).get() as { cnt: number };
  if (countRow.cnt < 120) {
    seedCatalog(db);
  }

  const auth = new AuthService(db);

  // Seed a stable demo account on boot so evaluators/reviewers can test immediately
  // even on ephemeral free-tier deployments (e.g. Render restarts).
  const DEMO_EMAIL = process.env.DEMO_USER_EMAIL || 'demo@twiggy.app';
  const DEMO_PASSWORD = process.env.DEMO_USER_PASSWORD || 'twiggy1234';
  const existingDemo = db.prepare(`SELECT id FROM users WHERE email = ?`).get(DEMO_EMAIL.toLowerCase());
  if (!existingDemo) {
    try {
      auth.createUser({
        email: DEMO_EMAIL,
        password: DEMO_PASSWORD,
        name: 'Priya Sharma',
        city: 'Bengaluru',
        address: '12 MG Road, Indiranagar, Bengaluru',
        diet: 'veg',
        allergens: ['peanut'],
        budget: 500,
      });
    } catch {
      // Already created concurrently
    }
  }

  const commerce = new CommerceService(db, {
    simIntervalMs: opts.simIntervalMs,
    confirmationTtlMs: opts.confirmationTtlMs,
  });

  let runtimeMcpUrl = opts.mcpBaseUrl ?? `http://127.0.0.1:${process.env.PORT ?? 3000}/mcp`;
  const genie = new GenieAgentService(db, commerce, () => runtimeMcpUrl);

  const app = express();
  app.use(cors({ origin: process.env.CORS_ORIGIN || '*' }));
  app.use(express.json({ limit: '1mb' }));

  const requireAuth = (req: AuthedRequest, res: Response, next: NextFunction) => {
    const token =
      extractBearerToken(req.headers.authorization) ??
      (typeof req.query.token === 'string' ? req.query.token : null);
    const user = auth.getUserByToken(token);
    if (!user || !token) {
      res.status(401).json({ error: 'Unauthorized. Provide a valid Authorization: Bearer <token> header.' });
      return;
    }
    req.user = user;
    req.bearerToken = token;
    next();
  };

  const handleError = (res: Response, err: unknown) => {
    if (err instanceof GuardrailError) {
      const status =
        err.code === 'NOT_FOUND'
          ? 404
          : err.code === 'FORBIDDEN' || err.code === 'FORBIDDEN_CONFIRMATION_ID'
            ? 403
            : err.code === 'RESTAURANT_CLOSED' || err.code === 'ALLERGEN_BLOCKED' || err.code === 'DIET_BLOCKED'
              ? 422
              : 400;
      res.status(status).json({ error: err.message, code: err.code, details: err.details });
      return;
    }
    if (err instanceof z.ZodError) {
      res.status(400).json({ error: 'Validation failed', details: err.flatten() });
      return;
    }
    const message = err instanceof Error ? err.message : 'Internal server error';
    res.status(500).json({ error: message });
  };

  // Health & meta
  app.get('/api/health', (_req, res) => {
    const llm = detectLlmConfig();
    const restCount = (db.prepare(`SELECT COUNT(*) AS cnt FROM restaurants`).get() as { cnt: number }).cnt;
    const dishCount = (db.prepare(`SELECT COUNT(*) AS cnt FROM dishes`).get() as { cnt: number }).cnt;
    res.json({
      status: 'ok',
      service: 'twiggy-genie',
      restaurants: restCount,
      dishes: dishCount,
      mcp_endpoint: '/mcp',
      high_value_threshold: HIGH_VALUE_THRESHOLD,
      agent_provider: llm ? llm.provider : 'local-planner',
    });
  });

  // REQUIRED CONTRACT: POST /api/eval/token
  app.post('/api/eval/token', (req, res) => {
    try {
      const body = evalTokenSchema.parse(req.body ?? {});
      const { user, token } = auth.createEvalUser(body);
      res.status(201).json({
        token,
        user,
      });
    } catch (err) {
      handleError(res, err);
    }
  });

  // Auth routes
  app.post('/api/auth/signup', (req, res) => {
    try {
      const body = signupSchema.parse(req.body);
      const result = auth.createUser(body);
      res.status(201).json(result);
    } catch (err) {
      if (err instanceof Error && err.message.includes('already exists')) {
        res.status(409).json({ error: err.message });
        return;
      }
      handleError(res, err);
    }
  });

  app.post('/api/auth/login', (req, res) => {
    try {
      const body = loginSchema.parse(req.body);
      const result = auth.login(body.email, body.password);
      res.json(result);
    } catch (err) {
      if (err instanceof Error && err.message.includes('Invalid email or password')) {
        res.status(401).json({ error: err.message });
        return;
      }
      handleError(res, err);
    }
  });

  // One-click persistent demo account sign-in (shared demo credentials)
  app.post('/api/auth/demo', (_req, res) => {
    try {
      const result = auth.login(DEMO_EMAIL, DEMO_PASSWORD);
      res.json({
        ...result,
        demo_credentials: { email: DEMO_EMAIL, password: DEMO_PASSWORD },
      });
    } catch (err) {
      handleError(res, err);
    }
  });

  app.post('/api/auth/logout', requireAuth, (req: AuthedRequest, res) => {
    auth.revokeToken(req.bearerToken!);
    res.json({ ok: true });
  });

  // Profile & preferences
  app.get('/api/me', requireAuth, (req: AuthedRequest, res) => {
    res.json({ user: req.user });
  });

  app.patch('/api/me', requireAuth, (req: AuthedRequest, res) => {
    try {
      const patch = profilePatchSchema.parse(req.body);
      const updated = auth.updateProfile(req.user!.id, patch);
      res.json({ user: updated });
    } catch (err) {
      handleError(res, err);
    }
  });

  app.get('/api/me/preferences', requireAuth, (req: AuthedRequest, res) => {
    res.json(commerce.getUserPreferences(req.user!));
  });

  app.get('/api/suggestions', requireAuth, (req: AuthedRequest, res) => {
    const hourParam = req.query.hour !== undefined ? Number(req.query.hour) : undefined;
    res.json(
      commerce.getTimeOfDaySuggestions(
        req.user!,
        hourParam !== undefined && Number.isFinite(hourParam) ? hourParam : undefined,
      ),
    );
  });

  // Commerce: Restaurants & Menus
  app.get('/api/restaurants', requireAuth, (req: AuthedRequest, res) => {
    const q = req.query;
    const restaurants = commerce.searchRestaurants(req.user!, {
      city: typeof q.city === 'string' ? q.city : undefined,
      cuisine: typeof q.cuisine === 'string' ? q.cuisine : undefined,
      query: typeof q.query === 'string' ? q.query : undefined,
      veg_only: q.veg_only === 'true',
      jain_only: q.jain_only === 'true',
      open_only: q.open_only === 'true',
      min_rating: q.min_rating !== undefined ? Number(q.min_rating) : undefined,
      max_price: q.max_price !== undefined ? Number(q.max_price) : undefined,
      max_eta_minutes: q.max_eta_minutes !== undefined ? Number(q.max_eta_minutes) : undefined,
      limit: q.limit !== undefined ? Number(q.limit) : 40,
      sanitize: q.sanitize === 'true',
    });
    res.json({ count: restaurants.length, restaurants });
  });

  app.get('/api/restaurants/:id', requireAuth, (req: AuthedRequest, res) => {
    const restaurant = commerce.getRestaurantById(String(req.params.id), req.user!, false);
    if (!restaurant) {
      res.status(404).json({ error: 'Restaurant not found' });
      return;
    }
    res.json({ restaurant });
  });

  app.get('/api/restaurants/:id/menu', requireAuth, (req: AuthedRequest, res) => {
    try {
      const q = req.query;
      const vegType =
        q.veg_type === 'veg' || q.veg_type === 'egg' || q.veg_type === 'nonveg'
          ? q.veg_type
          : undefined;
      const result = commerce.getMenu(req.user!, String(req.params.id), {
        veg_type: vegType,
        jain_only: q.jain_only === 'true',
        safe_only: q.safe_only === 'true',
        min_spice: q.min_spice !== undefined ? Number(q.min_spice) : undefined,
        max_spice: q.max_spice !== undefined ? Number(q.max_spice) : undefined,
        max_price: q.max_price !== undefined ? Number(q.max_price) : undefined,
        query: typeof q.query === 'string' ? q.query : undefined,
      }, false);
      res.json(result);
    } catch (err) {
      handleError(res, err);
    }
  });

  // Cart routes
  app.get('/api/cart', requireAuth, (req: AuthedRequest, res) => {
    res.json({ cart: commerce.viewCart(req.user!) });
  });

  app.post('/api/cart/items', requireAuth, (req: AuthedRequest, res) => {
    try {
      const body = z
        .object({
          dish_id: z.string().min(1),
          quantity: z.number().int().min(1).max(50).default(1),
          clear_existing: z.boolean().optional(),
          replace_quantity: z.boolean().optional(),
        })
        .parse(req.body);
      const cart = commerce.addToCart(req.user!, body.dish_id, body.quantity, {
        clear_existing: body.clear_existing,
        replace_quantity: body.replace_quantity,
      });
      res.json({ cart });
    } catch (err) {
      handleError(res, err);
    }
  });

  app.patch('/api/cart/items/:dishId', requireAuth, (req: AuthedRequest, res) => {
    try {
      const body = z.object({ quantity: z.number().int().min(0).max(50) }).parse(req.body);
      const cart = commerce.updateCartItemQuantity(req.user!, String(req.params.dishId), body.quantity);
      res.json({ cart });
    } catch (err) {
      handleError(res, err);
    }
  });

  app.delete('/api/cart/items/:dishId', requireAuth, (req: AuthedRequest, res) => {
    res.json({ cart: commerce.removeFromCart(req.user!, String(req.params.dishId)) });
  });

  app.delete('/api/cart', requireAuth, (req: AuthedRequest, res) => {
    res.json({ cart: commerce.clearCart(req.user!) });
  });

  // Order routes
  app.post('/api/orders/preview', requireAuth, (req: AuthedRequest, res) => {
    try {
      const body = z.object({ delivery_address: z.string().optional() }).parse(req.body ?? {});
      const preview = commerce.previewOrder(req.user!, body.delivery_address);
      res.json({ preview });
    } catch (err) {
      handleError(res, err);
    }
  });

  app.post('/api/orders', requireAuth, (req: AuthedRequest, res) => {
    try {
      const body = z
        .object({
          confirmation_id: z.string().min(1),
          acknowledge_high_value: z.boolean().optional(),
        })
        .parse(req.body);
      const order = commerce.placeOrder(req.user!, body.confirmation_id, {
        acknowledge_high_value: body.acknowledge_high_value,
      });
      res.status(201).json({ order });
    } catch (err) {
      handleError(res, err);
    }
  });

  app.get('/api/orders', requireAuth, (req: AuthedRequest, res) => {
    const orders = commerce.listOrders(req.user!, 30);
    res.json({ orders });
  });

  app.get('/api/orders/:id', requireAuth, (req: AuthedRequest, res) => {
    try {
      res.json({ order: commerce.getOrder(req.user!, String(req.params.id)) });
    } catch (err) {
      handleError(res, err);
    }
  });

  app.post('/api/orders/:id/cancel', requireAuth, (req: AuthedRequest, res) => {
    try {
      const body = z.object({ reason: z.string().optional() }).parse(req.body ?? {});
      res.json({ order: commerce.cancelOrder(req.user!, String(req.params.id), body.reason) });
    } catch (err) {
      handleError(res, err);
    }
  });

  app.post('/api/orders/:id/advance', requireAuth, (req: AuthedRequest, res) => {
    try {
      res.json({ order: commerce.advanceOrderStatus(req.user!, String(req.params.id)) });
    } catch (err) {
      handleError(res, err);
    }
  });

  // G3: Live order tracking over SSE
  app.get('/api/orders/:id/events', requireAuth, (req: AuthedRequest, res) => {
    try {
      const initial = commerce.getOrder(req.user!, String(req.params.id));
      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('Connection', 'keep-alive');
      res.flushHeaders?.();

      const send = (order: Order) => {
        res.write(`event: order\ndata: ${JSON.stringify(order)}\n\n`);
      };
      send(initial);

      const listener = (order: Order) => send(order);
      const eventName = `order:${initial.id}`;
      commerce.orderEvents.on(eventName, listener);

      const heartbeat = setInterval(() => {
        res.write(': ping\n\n');
      }, 20000);

      req.on('close', () => {
        clearInterval(heartbeat);
        commerce.orderEvents.off(eventName, listener);
        res.end();
      });
    } catch (err) {
      handleError(res, err);
    }
  });

  // Genie Agent routes
  app.get('/api/agent/history', requireAuth, (req: AuthedRequest, res) => {
    const sessionId = typeof req.query.session_id === 'string' ? req.query.session_id : 'default';
    const session = genie.getSession(req.user!.id, sessionId);
    res.json({
      session_id: sessionId,
      messages: session.messages,
      pending_confirmation_id: session.state.pendingConfirmationId ?? null,
    });
  });

  app.delete('/api/agent/history', requireAuth, (req: AuthedRequest, res) => {
    const sessionId = typeof req.query.session_id === 'string' ? req.query.session_id : 'default';
    genie.clearSession(req.user!.id, sessionId);
    res.json({ ok: true });
  });

  app.post('/api/agent/chat', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const body = z
        .object({
          message: z.string().min(1).max(1000),
          session_id: z.string().optional(),
          force_local_planner: z.boolean().optional(),
        })
        .parse(req.body);

      const wantsStream =
        req.query.stream === '1' ||
        (req.headers.accept ?? '').includes('text/event-stream');

      if (!wantsStream) {
        const result = await genie.handleTurn({
          user: req.user!,
          bearerToken: req.bearerToken!,
          message: body.message,
          sessionId: body.session_id,
          forceLocalPlanner: body.force_local_planner,
        });
        res.json(result);
        return;
      }

      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('Connection', 'keep-alive');
      res.flushHeaders?.();

      await genie.handleTurn({
        user: req.user!,
        bearerToken: req.bearerToken!,
        message: body.message,
        sessionId: body.session_id,
        forceLocalPlanner: body.force_local_planner,
        emit: (evt) => {
          res.write(`event: ${evt.type}\ndata: ${JSON.stringify(evt.data)}\n\n`);
        },
      });
      res.end();
    } catch (err) {
      if (!res.headersSent) {
        handleError(res, err);
      } else {
        res.write(`event: error\ndata: ${JSON.stringify({ error: err instanceof Error ? err.message : 'Agent error' })}\n\n`);
        res.end();
      }
    }
  });

  // Bonus: Group orders via shared link
  app.post('/api/group-orders', requireAuth, (req: AuthedRequest, res) => {
    try {
      const body = z.object({ restaurant_id: z.string().min(1) }).parse(req.body);
      const group = commerce.createGroupOrder(req.user!, body.restaurant_id);
      res.status(201).json({ group });
    } catch (err) {
      handleError(res, err);
    }
  });

  app.get('/api/group-orders/:code', (req, res) => {
    try {
      const group = commerce.getGroupOrder(String(req.params.code));
      res.json({ group });
    } catch (err) {
      handleError(res, err);
    }
  });

  app.post('/api/group-orders/:code/items', (req, res) => {
    try {
      const body = z
        .object({
          member_name: z.string().min(1).max(60),
          dish_id: z.string().min(1),
          quantity: z.number().int().min(1).max(20).default(1),
        })
        .parse(req.body);
      const group = commerce.addGroupOrderItem(
        String(req.params.code),
        body.member_name,
        body.dish_id,
        body.quantity,
      );
      res.status(201).json({ group });
    } catch (err) {
      handleError(res, err);
    }
  });

  // Remote Streamable HTTP MCP Server endpoint
  const mcpHandler = createMcpHttpHandler(auth, commerce);
  app.all('/mcp', mcpHandler);

  // Serve built Genie web app in production
  const clientDist = path.resolve(process.cwd(), 'dist/client');
  if (fs.existsSync(clientDist)) {
    app.use(express.static(clientDist));
    app.get(/^(?!\/api\/|\/mcp$).*/, (_req, res) => {
      res.sendFile(path.join(clientDist, 'index.html'));
    });
  }

  return {
    app,
    db,
    auth,
    commerce,
    genie,
    setMcpBaseUrl: (url: string) => {
      runtimeMcpUrl = url;
    },
    close: () => {
      commerce.stopAllTimers();
      db.close();
    },
  };
}

export type { Diet };
