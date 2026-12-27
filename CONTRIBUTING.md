# Contributing to AEN

AEN is a research-driven live demonstration project. Contributions should make the demonstration more interoperable, observable, understandable, and technically credible.

## Before contributing

- Read the [Project Charter](docs/vision/PROJECT_CHARTER.md) and [Design Principles](docs/vision/DESIGN_PRINCIPLES.md).
- Check [TODO.md](TODO.md) and existing issues.
- Keep live, simulated, exploratory, and future capabilities clearly distinguished.

## Guidelines

- Prefer small, focused pull requests.
- Explain which scenario or problem a change addresses.
- Document protocol boundaries, assumptions, and provider dependencies.
- Never present mocked behavior as a live integration.
- Never commit private keys, seed phrases, wallet credentials, API tokens, or personal data.
- For blockchain experiments, state the network, asset, and whether funds are testnet or mainnet.
- Keep provider-specific implementations behind adapters where practical.

For changes affecting identity, wallet ownership, authorization, or payments, update the relevant architecture notes or decision record.

## License

Contributions are accepted under the [Apache License 2.0](LICENSE), as its section 5 provides. Start new
source files with `SPDX-License-Identifier: Apache-2.0` in a comment. Do not copy in material under other
terms without recording it in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
