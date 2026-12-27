# Contract: assistant program

`examples/personal-assistant`. Settings file as in the other examples (`AEN_AGENT_SETTINGS`), plus
`AEN_ASSISTANT_ITEMS` (path of the items file, from the environment or the settings file, relative to the settings file; default
`items.json` beside the program).

| Command | Behaviour | Exit |
|---|---|---|
| `register`, `verify`, `status`, `deactivate` | The SDK lifecycle commands | as today |
| `serve` | Serves the card; receives negotiations and orders if `forSale` is not empty. Prints each agreement, order and refusal | runs until stopped |
| `buy -- --product <id> [--cancel]` | Selects a seller by `commerce-negotiation` and the item's tag, negotiates within limits, orders, prints status; cancels with `--cancel` | 0 ordered; 0 with a reason if a limit or the seller prevented an order; 1 on error |

Output lines name the Agent ID and key ID used, the role (`as buyer`, `as seller`), and start with
`SIMULATED` where goods, payment or delivery are mentioned. A limit refusal names the item, price and limit.
No key, credential or signature is printed.

A seller that answers busy (HTTP 429 or 503) is sent the identical message again after one second, at most 5
times (research.md R8).

Note: the negotiation and order payloads carry `truthLabel: "LIVE"`, which labels the protocol exchange, not
the goods. The output says so once.

If a placement may have reached the seller and the result cannot be learned, `buy` prints `ORDER OUTCOME
UNKNOWN` with the product, price, seller Agent ID and negotiation ID, warns against running the purchase again,
and exits 1. After a decline, `buy` ends with exit 0 whatever the seller answers.
