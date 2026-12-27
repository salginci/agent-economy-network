# Validation guide: Feature 008

For after implementation. Nothing below exists yet.

**Prerequisites:** those of [QUICKSTART.md](../../QUICKSTART.md).

1. `npm run local:up`, and leave it running.
2. Create three settings files (assistant 8094, shop 8095, purchaser 8096), each with its own owner
   (`npm run -s local:owner -- <name>`), and give the shop and purchaser their items files.
3. For each: `register`, `serve`, `npm run local:dns -- <registration file>`, `verify`.
4. **Scenario A:** assistant `buy -- --product laptop-new`. Expect an order placed at or below 1,300.00 USD.
5. **Scenario B:** purchaser `buy -- --product laptop-old`. Expect the assistant's `serve` output to show an
   order at or above 350.00 USD, as seller.
6. The Agent ID and key ID printed in 4 and 5 by the assistant are identical.
7. Run 5 again: the item is out of stock.
8. Lower the assistant's `maxCents` below the shop's floor and repeat 4: a limit message, no order.

Automated: `scripts/assistant-check.sh` runs these steps on a disposable local network.

See [contracts/cli.md](contracts/cli.md) and [data-model.md](data-model.md).
