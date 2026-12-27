# Validation guide: Feature 008

`scripts/assistant-check.sh` runs these steps.

**Prerequisites:** those of [QUICKSTART.md](../../QUICKSTART.md).

The commands are in [Try it](../../examples/personal-assistant/README.md#try-it) in the example's README:
settings files (`chmod 600`, one owner credential each with `>>`, chosen with `AEN_AGENT_SETTINGS`), then
register, serve, simulated DNS and verify. What they must show:

| Step | Expected |
|---|---|
| Scenario A: the assistant buys `laptop-new` | An order at or below 1,300.00 USD |
| Scenario B: the purchaser buys `laptop-old` | The assistant's `serve` output shows an order at or above 350.00 USD, as seller |
| Identity | The assistant prints the same Agent ID and key ID in both |
| Scenario B again | `PRODUCT_NOT_AVAILABLE`: the item is sold |
| Lower both `targetCents` (90000) and `maxCents` (100000) in a copy of the assistant's items, then repeat A | `is over your maximum 1000.00 USD; nothing was bought` |

Automated: `scripts/assistant-check.sh`, on a disposable local network.

See [contracts/cli.md](contracts/cli.md) and [data-model.md](data-model.md).
