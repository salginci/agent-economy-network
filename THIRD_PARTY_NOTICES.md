# Third-party notices

AEN's original code and documentation are licensed under the [Apache License 2.0](LICENSE). The files below
come from others and keep their own terms. Installed npm dependencies are not copied into this repository;
each carries its own license.

## A2A Protocol (Apache License 2.0)

`packages/protocol/src/a2a/schema/agent-card-v1.0.1.json`: the A2A v1.0.1 JSON Schema artifact published by
the [A2A project](https://github.com/a2aproject/A2A). Source, version and checksum are in the adjacent
`.meta.json`. The license text is the same as [LICENSE](LICENSE).

## IANA registries

Snapshots of public IANA registries. Sources and checksums are in the adjacent `.meta.json` files.

- `packages/protocol/src/egress/data/*.csv`
- `services/registry/src/domain/origin/data/special-use-domain.csv`

## Spec Kit (MIT)

The development-workflow scaffolding in `.specify/`, `.claude/skills/speckit-*` and
`.agents/skills/speckit-*` comes from [GitHub Spec Kit](https://github.com/github/spec-kit). Files such as
`.specify/memory/constitution.md` hold AEN's own content in that structure.

```
MIT License

Copyright GitHub, Inc.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
