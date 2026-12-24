# Example seller agent

**Not production-ready.** Products, stock, negotiations, orders and answered messages are held **in memory**.
A restart forgets them all: a buyer can no longer query or cancel an order it placed, and stock returns to
its starting value. A retried message that the old process already applied is not recognised. A real seller
must keep these in a database and commit each change together with the answer it sends.

Run it from the repository root, with `npm run local:up` running in another terminal:

```sh
cp examples/seller-agent/.env.example examples/seller-agent/.env && chmod 600 examples/seller-agent/.env
npm run -s local:owner -- example-seller >> examples/seller-agent/.env   # SIMULATED sign-in
npm run -s register -w examples/seller-agent
npm run -s serve -w examples/seller-agent                      # leave running
npm run -s local:dns -- examples/seller-agent/data/registration.json   # SIMULATED DNS, another terminal
npm run -s verify -w examples/seller-agent
```

The private key is stored unencrypted: for local developer preview only.

The full walk-through is [the guide](../../docs/guides/BRING_YOUR_OWN_AGENT.md). `shop.ts` is the part to replace.
Run **one instance per Agent ID**: receiver limits and replay protection are local to the process.

```sh
npm test -w examples/seller-agent
```
