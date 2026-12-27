# Data model: Feature 008

No Registry, database or protocol schema changes.

## Items file (owner configuration)

```json
{
  "forSale": [{ "productId": "laptop-old", "name": "Used laptop, 2023, good condition", "unit": "item",
                "tag": "laptops-used", "listCents": 45000, "floorCents": 35000, "stock": 1 }],
  "wanted":  [{ "productId": "laptop-new", "tag": "laptops-new", "quantity": 1,
                "targetCents": 110000, "maxCents": 130000 }]
}
```

Entries are `ForSaleItem` (`productId`, `name`, `unit`, `tag`, `listCents`, `floorCents`, `stock`) and
`WantedItem` (`productId`, `tag`, `quantity`, `targetCents`, `maxCents`). Every field is required. `name` 1-200
characters; `unit` 1-32; `tag` 1-64 lowercase letters, digits and hyphens; amounts at most 1,000,000,000,000 cents (the contract's bound); `stock` a non-negative integer.

| Rule | Requirement |
|---|---|
| Unknown fields, wrong types, non-integer or non-positive cents | Refuse to start |
| `productId` matches `^[A-Za-z0-9._-]{1,64}$`, unique within a list | |
| `floorCents <= listCents`; `targetCents <= maxCents` | Refuse to start |
| `quantity` is 1 in this phase | |
| File missing, unreadable, or the item absent | Nothing is traded (FR-016) |
| Read | Once at start of `serve`, and at each `buy` run |

## Capabilities derived from the file

| Condition | Card skills |
|---|---|
| `forSale` not empty | `commerce-negotiation` (required extensions, tags of the items), `sell`, `manage-orders` |
| `wanted` not empty | `buy`, `manage-orders` |

The assistant has both: `buy`, `sell`, `manage-orders`, `commerce-negotiation`. The Registry takes them at
activation; editing the file later changes what the agent does, not what the Registry advertises.

## Transaction (in memory)

| Side | Held by | Fields |
|---|---|---|
| Buyer | `Session` in the `buy` run | seller Agent ID, negotiation ID, offer, counteroffer, outcome |
| Seller | handlers in `serve` | verified caller ID, negotiation ID, task ID, context ID, current payload, order |

Seller states: `OFFER` → `OFFER` (counter) → `AGREED` | `NO_AGREEMENT` | `REJECTED` | `EXPIRED` | `CANCELED`;
after `AGREED`: no order → `PLACED` → `CANCELED`. Stock decreases at `PLACED` and returns at `CANCELED`.
An agreement reserves nothing (existing contract).

## Bargaining rules (demo strategy, deterministic)

| Side | Rule |
|---|---|
| Buyer | Accept an offer ≤ `WantedItem.targetCents`. Otherwise, if not final, counter the midpoint of target and offer, capped at `WantedItem.maxCents`. If final, accept when ≤ `maxCents`, else decline |
| Seller | First offer is `ForSaleItem.listCents`. Accept a counter ≥ `floorCents` that is within 1000 cents of the open offer. Otherwise offer the midpoint, never below `floorCents`; the offer after the third counter is final (existing contract) |
| Seller, unknown item, `quantity` ≠ 1, or `stock` 0 | Outcome `REJECTED`, `PRODUCT_NOT_AVAILABLE` |
| Seller, order with no stock | `REFUSED`, `INSUFFICIENT_STOCK` |

Every amount above is in cents, rounded to an integer that stays on the permitted side of the limit. An order
below the floor cannot arise, because agreements are never below it and the items file is read once.

## Limit checks

| Commitment | Condition | If not |
|---|---|---|
| Buyer counteroffer | unit price ≤ `maxCents` | Do not send |
| Buyer acceptance | offered unit price ≤ `maxCents` | Decline |
| Buyer order | agreed unit price ≤ `maxCents` | Do not order |
| Seller offer | unit price ≥ `floorCents` | Never produced |
| Seller agreement (accept or counter) | price ≥ `floorCents` | Not agreed; offer at or above the floor |
| Seller order confirmation | agreed price ≥ `floorCents` and stock ≥ 1 | Do not place the order |
