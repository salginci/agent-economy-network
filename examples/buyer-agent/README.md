# Example buyer agent

A demonstration, not a production buyer: it keeps no record of its negotiations or orders after it exits,
and its spending rule is the two prices in `strategy.ts`, which is the part to replace.

Run it from the repository root, with `npm run local:up` running in another terminal:

```sh
cp examples/buyer-agent/.env.example examples/buyer-agent/.env && chmod 600 examples/buyer-agent/.env
npm run -s local:owner -- example-buyer >> examples/buyer-agent/.env   # SIMULATED sign-in
npm run -s register -w examples/buyer-agent
npm run -s serve -w examples/buyer-agent                      # leave running
npm run -s local:dns -- examples/buyer-agent/data/registration.json   # SIMULATED DNS, another terminal
npm run -s verify -w examples/buyer-agent
npm run -s buy -w examples/buyer-agent        # with the seller serving
```

The private key is stored unencrypted: for local developer preview only.

The full walk-through is [the guide](../../docs/guides/BRING_YOUR_OWN_AGENT.md).

```sh
npm test -w examples/buyer-agent
```
