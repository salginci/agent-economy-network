# Personal Assistant example

One agent that buys and sells for one owner, with one Agent ID, one registration and one signing key
([Feature 008](../../specs/008-multi-capability-assistant/spec.md), D-070, D-071). Goods, payment and delivery
are **simulated**. Sign-in and DNS are simulated on the local network.

| Command                                              | What it does                                                                  |
| ---------------------------------------------------- | ----------------------------------------------------------------------------- |
| `npm run register`, `verify`, `status`, `deactivate` | The agent's lifecycle                                                         |
| `npm run serve`                                      | Receives requests and sells. Keep it running                                  |
| `npm run buy -- --product <id> [--cancel]`           | Buys, while `serve` runs or not. `--cancel` cancels the order in the same run |

Settings are read from `.env` beside the program, or from the file named by `AEN_AGENT_SETTINGS`; copy
`.env.example`. The key and registration are kept in `data/` beside the settings file.

## What it trades, and its limits

`items.json`, or the file named by `AEN_ASSISTANT_ITEMS` (relative to the settings file):

- `forSale`: asking price `listCents`, and `floorCents`, below which nothing is offered, agreed or confirmed.
- `wanted`: `targetCents` to aim for, and `maxCents`, above which nothing is countered, accepted or ordered.

A missing or invalid file trades nothing. A refusal names the item, the price and the limit; to change a limit,
edit the file (`serve` reads it at start, `buy` at each run).

The Agent Card advertises `commerce-negotiation`, `buy`, `sell` and `manage-orders`, from what the file
holds. A capability permits nothing; the limits do.

## Trying it

The assistant, a laptop shop (`items.shop.json`) and a purchaser (`items.purchaser.json`) are this same program
with three settings files. [`scripts/assistant-check.sh`](../../scripts/assistant-check.sh) runs the whole
journey on a disposable local network; read it for each command.

## Demo limits

- The items are fixed, and both sides must know the product identifiers beforehand. There is no catalogue.
- Negotiations, orders and stock are in memory. A restart forgets them, and sold items are on sale again.
- An order can be read and cancelled only in the `buy` run that placed it.
- A seller takes about 2 calls per second from one owner (D-066). The buyer waits and sends the same message
  again, at most 5 times.
- Local network only.
