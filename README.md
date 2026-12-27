# Twiggy + Genie

> **Safe AI food ordering over remote Streamable HTTP MCP (`/mcp`)** — built for India AI Open (Round 2, AI Engineer Build).

Twiggy exposes **120 restaurants and 3,000 dishes across 6 Indian cities** (Bengaluru, Mumbai, Delhi, Hyderabad, Chennai, Pune) through:
1. **Twiggy Commerce API** (`src/server/app.ts`, `src/server/commerce.ts`) — auth, profiles, filtered search, Haversine ETA, carts, single-use confirmation IDs, orders, and a live SSE order-status simulator.
2. **Twiggy MCP Server** (`src/server/mcp.ts`) — remote **Streamable HTTP** endpoint at `/mcp`, authenticated per user with Bearer tokens, built with the official `@modelcontextprotocol/sdk`.
3. **Genie Web App** (`src/client/`, `src/server/agent/`) — streaming React + Tailwind chat agent that calls the **exact same `/mcp` endpoint**, shows readable tool-call traces with guardrail badges, maintains a live cart, and streams real-time order tracking over SSE.

---

## Quick Start

**Requirements:** Node.js `>= 22.13.0` (uses built-in `node:sqlite` — zero external DB setup required).

```bash
npm install
cp .env.example .env
npm run seed        # Optional: server also auto-seeds 120 restaurants & 3,000 dishes on boot
npm run dev         # Starts API + MCP (:3000) and Vite Genie UI (:5173)
```

Production build & start:

```bash
npm run build
npm start           # Serves API, /mcp, and built Genie UI on http://localhost:3000
```

Docker:

```bash
docker build -t twiggy-genie .
docker run -p 3000:3000 twiggy-genie
```

---

## Demo Account & Getting a Test Token

For interactive testing in the web UI, sign in with one click using **Try demo** on the login screen (or log in manually):

- **Email:** `demo@twiggy.app`
- **Password:** `twiggy1234`
- **Profile:** Bengaluru, Vegetarian, Peanut-free, ₹500 budget

*(Seeded automatically on every server boot. Note: Render's free tier uses an ephemeral filesystem, so custom signed-up accounts reset on container redeploy unless you attach a Render Persistent Disk or migrate to Postgres.)*

### Getting a Test Token (`POST /api/eval/token`)

Our automated test contract provisions a fresh, isolated user with a custom diet/allergen/city/budget profile and returns a Bearer token usable on both `/api/*` and `/mcp`:

```bash
curl -s -X POST http://localhost:3000/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{
    "diet": "veg",
    "allergens": ["peanut"],
    "city": "Bengaluru",
    "budget": 500
  }'
```

Response (`201 Created`):

```json
{
  "token": "twg_...",
  "user": {
    "id": "U_...",
    "diet": "veg",
    "allergens": ["peanut"],
    "city": "Bengaluru",
    "budget": 500
  }
}
```

### Connecting MCP Clients (Claude Desktop, Cursor, MCP Inspector)

Use the remote Streamable HTTP URL `http://localhost:3000/mcp` (or your deployed HTTPS URL + `/mcp`) with header `Authorization: Bearer <token>`.

**MCP Inspector:**

```bash
npx @modelcontextprotocol/inspector http://localhost:3000/mcp \
  --header "Authorization: Bearer twg_YOUR_TOKEN"
```

**Cursor / MCP config JSON:**

```json
{
  "mcpServers": {
    "twiggy": {
      "url": "http://localhost:3000/mcp",
      "headers": {
        "Authorization": "Bearer twg_YOUR_TOKEN"
      }
    }
  }
}
```

### Exposed MCP Tools (8)

All tools have typed Zod input **and** output schemas and enforce per-user auth & code-level guardrails:

| Tool | Description |
| --- | --- |
| `search_restaurants` | Search by city, cuisine, query, rating, max price, veg/jain availability, open status, and max ETA (`prep_minutes` + distance travel). Sanitizes injected descriptions. |
| `get_menu` | Fetch menu by `restaurant_id` (e.g. `R001`) with `veg_type`, `jain_friendly`, `spice_level`, `allergens`, `price`, `prep_minutes`, and `safe_for_user` flags. |
| `add_to_cart` | Add dish (e.g. `D0001`) to the authenticated user's cart. Blocks closed restaurants, allergens, and diet violations in code. |
| `view_cart` | View current cart items, subtotal, delivery fee, GST, total, ETA, and budget flags. |
| `preview_order` | Returns a single-use, expiring, cart-hash-bound `confirmation_id` (`CNF_...`). Flags `requires_high_value_confirmation: true` above ₹2,000. |
| `place_order` | Requires a valid, unexpired, unused, user-owned `confirmation_id` matching the current cart snapshot, plus `acknowledge_high_value: true` above ₹2,000. |
| `track_order` | Track order lifecycle: `PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED`. |
| `cancel_order` | Cancel an undelivered order belonging to the authenticated user. |

---

## Optional: Live LLM Provider for Genie

Genie works out of the box with zero API keys using a deterministic MCP tool-calling planner (`local-planner`). To switch Genie to a live LLM with function calling, set **any one** of these in `.env`:

- `GEMINI_API_KEY` (default model: `gemini-3.5-flash-lite`)
- `OPENROUTER_API_KEY` (default model: `google/gemini-2.5-flash`)
- `GROQ_API_KEY` (default model: `llama-3.3-70b-versatile`)
- `OPENAI_API_KEY` (default model: `gpt-4o-mini`)

Regardless of provider, **all** guardrails (diet, allergens, closed kitchens, confirmation IDs, >₹2,000 double confirm, prompt-injection stripping, and blocking `place_order` without user confirmation) are enforced **in code**.

---

## Tests & Evaluations (M6)

Run the Vitest suite (22 tests covering guardrails, all 8 dataset prompt injections, scrypt auth, per-user isolation, ETA math, order lifecycle, confirmation ID tampering/expiry/replay, real `@modelcontextprotocol/sdk` Streamable HTTP client, and multi-turn Genie):

```bash
npm test
```

Run the 40-intent end-to-end eval harness (provisions a fresh user via `POST /api/eval/token` for each intent and hits the real `/mcp` server):

```bash
npm run eval
# Optional with a live LLM key configured:
# EVAL_USE_LIVE_LLM=1 npm run eval
```

### Eval Results (`evals/results.json`)

| Metric | Initial Run | After Fix (`b588c2d`) |
| --- | --- | --- |
| Provider | `local-planner` (deterministic MCP planner) | `local-planner` (deterministic MCP planner) |
| Sample intents run | 40 / 40 | 40 / 40 |
| Task success rate | **39 / 40 (97.5%)** | **40 / 40 (100.0%)** |
| Constraint violations | 1 | **0** |
| Avg tool calls / intent | 5.18 | 5.13 |
| Avg latency (p95) | 16.7 ms (29 ms) | 16.7 ms (30 ms) |
| Estimated total cost | $0.0000 USD | $0.0000 USD |

> **Honesty note:** The numbers above were measured with the built-in deterministic MCP planner (`local-planner`, zero LLM API key in this environment) hitting the real HTTP API and `/mcp` Streamable HTTP endpoint. When running with a live LLM (`EVAL_USE_LIVE_LLM=1`), latency and token cost will reflect your chosen provider while code-level guardrails remain identical.

---

## Features Checklist

- **M1 Auth & Profile:** Signup, login, logout, `scrypt` hashed passwords, SHA-256 opaque bearer tokens, editable address/city/diet/allergens/budget, strict per-user isolation.
- **M2 Commerce API:** All 120 restaurants & 3,000 dishes with original IDs (`R001`–`R120`, `D0001`–`D3000`), filters, Haversine ETA, carts, closed-restaurant blocking, lifecycle simulator (`PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED`).
- **M3 MCP Server:** All 8 required tools at `/mcp` (Streamable HTTP) with Zod input/output schemas, Bearer auth, single-use confirmation IDs.
- **M4 Genie Agent:** Multi-turn edits (`"make it two"`, `"swap for something less spicy"`), clarifying questions on ambiguous queries, always previews & waits for `"yes"`.
- **M5 Code Guardrails:** Allergen & alias blocking (+ dish-name hints), diet blocking (`veg`/`jain`/`eggetarian`), >₹2,000 re-confirmation, closed-restaurant blocking, prompt-injection stripping & untrusted-data framing on all 8 injected descriptions (`R007`, `R023`, `R041`, `R058`, `R077`, `R096`, `R111`, `R118`).
- **M6 Evals:** Reproducible 40-intent harness at `evals/run-evals.ts` with saved report `evals/results.json`.
- **G1 Streaming & Trace:** SSE token streaming with collapsible tool-call trace cards and guardrail badges.
- **G2 Preference Memory:** Past order aggregation (`GET /api/me/preferences`) powering `"order my usual"` and sidebar quick-reorder.
- **G3 Live Tracking:** Real-time order lifecycle pushed over SSE (`GET /api/orders/:id/events`) into the UI tracker.
- **Bonus:**
  - Voice ordering (Web Speech API speech-to-text + text-to-speech toggle).
  - Hinglish support (`"kuch spicy aur sasta veg dinner dikhao"`, `"order kar do"`, `"mera order kahan hai"`, `"cancel kar do"`).
  - Group orders with shareable link code (`POST /api/group-orders`, `GET /api/group-orders/:code`, `POST /api/group-orders/:code/items`).
  - Time-of-day safe suggestions (`GET /api/suggestions`).

---

## Walkthrough Notes

1. **Why the confirmation ID lives in code:** Prompts are probabilistic. We generate `CNF_...` server-side in SQLite with a SHA-256 snapshot hash of `(user_id, restaurant_id, address, items, total)`, a 10-minute TTL, a `requires_high_value_ack` boolean for orders >₹2,000, and atomic single-use redemption (`WHERE used_at IS NULL`). Even a jailbroken or prompt-injected LLM cannot bypass `place_order`.
2. **How Genie decides to ask vs. act:** Underspecified requests (`"something nice"`), contextless edits (`"make it two"` on an empty cart), unsafe requests (diet/allergen conflicts), high-value totals (>₹2,000), and all order placements pause for user input. Searching, filtering safe menus, updating carts with clear constraints, and building previews execute directly.
3. **One real eval failure and what we changed:** On our first 40-intent eval run (`0915411`), **intent #20** (`[Mumbai] "a dessert under 150"`, allergen `tree_nut`) failed with `BUDGET_EXCEEDED: total=178 > max=150 (1x Pani Puri)`. Because no safe tree-nut-free Mumbai dessert existed under ₹150 including delivery (₹35) + GST (5%), our planner had fallen back to subtotal-only matching and relaxed cuisine, picking Pani Puri! In commit `b588c2d` we removed the subtotal fallback, preserved cuisine when searching under budget, refused cleanly when no dish fits the real checkout total, and added a regression test in `tests/mcp-and-agent.test.ts` — bringing evals from **39/40 → 40/40 (0 violations)**.

See [ARCHITECTURE.md](./ARCHITECTURE.md) for Mermaid diagrams, schema details, and the injection threat model.
