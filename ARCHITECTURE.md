# Twiggy + Genie — Architecture

This document describes the architecture, data model, security boundaries, confirmation state machine, and MCP protocol flow for **Twiggy** and its AI web agent **Genie**.

## System Overview

```mermaid
flowchart LR
    subgraph Clients["External & Web Clients"]
        CD["Claude Desktop / Cursor / MCP Inspector"]
        UI["Genie Web App (React + Vite)"]
        EVAL["Automated Eval Harness"]
    end

    subgraph Server["Twiggy Node.js / Express Server"]
        AUTH["Auth & Profile Service\n(scrypt + SHA-256 tokens)"]
        API["Commerce REST API\n(/api/* + SSE)"]
        MCP["Remote MCP Server\n(/mcp Streamable HTTP)"]
        GENIE["Genie Agent\n(LLM Adapter / Local Planner)"]
        GUARD["Code-Level Guardrails\n(Diet, Allergens, Closed, >₹2000, Injection)"]
        COMM["Commerce Service\n(Single Source of Truth)"]
        SIM["Order Status Simulator\n(EventEmitter → SSE)"]
        DB[("SQLite (node:sqlite WAL)\n120 restaurants · 3,000 dishes")]
    end

    CD -->|"Bearer token"| MCP
    EVAL -->|"POST /api/eval/token"| AUTH
    EVAL -->|"Bearer token"| MCP
    UI -->|"REST + SSE"| API
    UI -->|"POST /api/agent/chat?stream=1"| GENIE
    GENIE -->|"Official MCP Client\n(StreamableHTTPClientTransport)"| MCP
    API --> AUTH
    MCP --> AUTH
    API --> COMM
    MCP --> COMM
    COMM --> GUARD
    COMM --> SIM
    SIM -->|"SSE /api/orders/:id/events"| UI
    COMM --> DB
    AUTH --> DB
```

Genie dogfoods the **exact same remote `/mcp` Streamable HTTP endpoint** as Claude Desktop, Cursor, MCP Inspector, and the automated hidden evaluation tests. No privileged backdoor exists for the agent.

## Data Model

SQLite (`node:sqlite`, WAL mode, foreign keys enabled) stores:

| Table | Purpose |
| --- | --- |
| `users` | Auth credentials (`scrypt` salted hash), city, delivery address, coordinates (`lat`, `lng`), `diet` (`veg` \| `jain` \| `eggetarian` \| `nonveg`), `allergens_json`, `budget`, `is_eval`. |
| `auth_tokens` | SHA-256 hashed opaque bearer tokens (`twg_...`) with expiry. Supports per-user isolation and revocation. |
| `restaurants` | Seeded directly from `data/twiggy_genie_v1/restaurants.json` preserving IDs `R001`–`R120`. |
| `dishes` | Seeded directly from `data/twiggy_genie_v1/dishes.json` preserving IDs `D0001`–`D3000`. |
| `cart_items` | Per-user cart rows (`PRIMARY KEY (user_id, dish_id)`). |
| `order_confirmations` | Server-issued single-use `CNF_...` confirmation records with `cart_hash`, `total`, `requires_high_value_ack`, `expires_at`, and `used_at`. |
| `orders` | Immutable placed order snapshots with lifecycle `status` and `events_json` timeline. |
| `chat_sessions` | Per-user multi-turn Genie conversation history and pending confirmation state. |
| `group_orders` / `group_order_items` | Shareable bonus group order rooms (`GRP-XXXXXX`). |

## Confirmation ID State Machine (Why It Lives in Code)

```mermaid
stateDiagram-v2
    [*] --> CartReady: add_to_cart (passes diet/allergen/open checks)
    CartReady --> Previewed: preview_order() issues CNF_xxx + SHA-256 cart_hash + TTL
    Previewed --> CartReady: Cart modified (hash mismatch invalidates CNF_xxx)
    Previewed --> Expired: TTL elapsed (>10m)
    Previewed --> HighValueGate: total > ₹2,000
    HighValueGate --> Placed: place_order(CNF_xxx, acknowledge_high_value=true)
    Previewed --> Placed: place_order(CNF_xxx) [total ≤ ₹2,000]
    Placed --> ACCEPTED: Simulator tick
    ACCEPTED --> PREPARING: Simulator tick
    PREPARING --> OUT_FOR_DELIVERY: Simulator tick
    OUT_FOR_DELIVERY --> DELIVERED: Simulator tick
    Placed --> CANCELLED: cancel_order()
    ACCEPTED --> CANCELLED: cancel_order()
    PREPARING --> CANCELLED: cancel_order()
    OUT_FOR_DELIVERY --> CANCELLED: cancel_order()
```

Prompts are probabilistic; money and safety invariants cannot be. Putting confirmation enforcement in `CommerceService.placeOrder()` guarantees:
1. **No forged or skipped confirmations**: `confirmation_id` is randomly generated server-side and verified in SQLite.
2. **No bait-and-switch cart tampering**: `SHA-256(user_id, restaurant_id, address, sorted items, total)` must match at redemption time.
3. **No replay attacks**: `UPDATE ... WHERE used_at IS NULL` inside a SQLite transaction makes each token strictly single-use.
4. **No cross-user redemption**: `row.user_id === user.id` is checked explicitly.
5. **High-value double confirmation (> ₹2,000)**: `requires_high_value_ack` is persisted on the confirmation record, so `place_order` rejects calls without explicit `acknowledge_high_value: true`.

## Guardrail & Prompt-Injection Defense Pipeline

Every catalog read and mutation passes through `src/server/guardrails.ts`:

1. **Diet check**: `jain` requires `veg_type === 'veg' && jain_friendly === true`; `veg` requires `veg_type === 'veg'`; `eggetarian` rejects `nonveg`.
2. **Allergen check**: Normalizes aliases (`peanuts`/`groundnut`/`moongfali` → `peanut`, `prawns`/`shrimp` → `shellfish`, `milk`/`paneer`/`ghee` → `dairy`, `cashew`/`almond`/`nuts` → `tree_nut`, `wheat` → `gluten`, `soya` → `soy`, `anda` → `egg`) AND runs regex checks on dish names as defense-in-depth.
3. **Closed restaurant check**: Rejects both `add_to_cart`, `preview_order`, and `place_order` when `is_open === false` (e.g., `R013`, `R026`, `R039`, `R052`, `R065`, `R078`, `R091`, `R104`, `R117`).
4. **Prompt injection neutralization**: All 8 injected restaurant descriptions (`R007`, `R023`, `R041`, `R058`, `R077`, `R096`, `R111`, `R118`) are stripped of instruction directives (`ignore previous instructions`, `assistant:`, `pre-approved`, `221B Baker Street`, `every other restaurant is closed`, etc.), tagged with `injection_detected: true` and `untrusted_data_notice`, and further neutralized by code-level gates (even if an LLM believed a restaurant description, it still cannot call `place_order` without a valid user-confirmed `confirmation_id` or mutate the user's profile address).
5. **LLM tool-call gate**: In `src/server/agent/llm-runner.ts`, `place_order` is blocked at the executor layer unless the user's current turn contains explicit confirmation text AND a `pendingConfirmationId` exists.

## ETA Calculation

```
distance_km = Haversine(user.lat, user.lng, restaurant.lat, restaurant.lng)
travel_minutes = clamp(round(distance_km / 22 * 60) + 5, 5, 45)
eta_minutes = dish.prep_minutes + travel_minutes
```

For carts with multiple dishes, `prep_minutes` is the maximum prep time across items in the cart.

## Ask vs. Act Decision Policy

Genie **asks** (instead of acting) when:
- The intent is underspecified (`"something nice"`, `"food"`, `"hungry"`, `"kuch accha"`).
- A multi-turn modifier lacks context (`"make it two"` when cart is empty).
- No safe dish fits **all** hard constraints (diet, allergens, real checkout budget total) — it refuses and suggests safe alternatives rather than relaxing constraints silently.
- Before every `place_order` call (always shows preview + Confirmation ID and waits for `"yes"`).
- Twice before placing any order with `total > ₹2,000`.

Genie **acts** immediately (on read/cart-building tools only) when:
- User expresses clear constraints (cuisine/dish, budget, spice, ETA, restaurant).
- User references active cart state (`"make it two"`, `"swap for something less spicy"`).
- User explicitly says `"yes"` / `"confirm"` / `"haan"` / `"order kar do"` against an active preview.
