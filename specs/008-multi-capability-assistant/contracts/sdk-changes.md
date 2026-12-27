# Contract: SDK changes (additive)

All existing calls keep their behaviour and output.

```ts
// negotiation/contract.ts
export const NEGOTIATION_SKILL_ID = 'grocery-price-negotiation';      // unchanged
export const COMMERCE_NEGOTIATION_SKILL_ID = 'commerce-negotiation';  // new
export type NegotiationSkillId =
  typeof NEGOTIATION_SKILL_ID | typeof COMMERCE_NEGOTIATION_SKILL_ID;

// card.ts
export interface SellerSkill {
  readonly id?: NegotiationSkillId; // new; default NEGOTIATION_SKILL_ID
  readonly name: string;
  readonly description: string;
  readonly tags: readonly string[];
}

// selection.ts
export interface SelectionOptions {
  readonly skillId?: NegotiationSkillId; // new; default NEGOTIATION_SKILL_ID
  // agentId, choose, tag, liveCardCheck: unchanged
}
```

| Behaviour | Rule |
|---|---|
| `buildSellerCard` without `id` | Output identical to today |
| `selectSeller` without `skillId` | Searches and qualifies only the old identifier, as today |
| `selectSeller` with `skillId` | Searches and qualifies only that identifier; an explicit `agentId` needs it too |
| `agentStatus` | An agent with either identifier counts as a seller (`canReceive`) |

Extra capability skills (`buy`, `sell`, `manage-orders`) are appended to the card object by the example. No
card-composition API in this phase (Phase 2). No Registry API change.
