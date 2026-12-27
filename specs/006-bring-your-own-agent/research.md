# Research

| Question | Decision | Rationale | Alternatives |
|---|---|---|---|
| How to free the SDK from `@aen/registry`? | Move shared, server-free modules to `@aen/protocol`; the Registry re-exports them | One implementation; Registry tests keep their imports | Copy into the SDK (two SSRF guards); bundle Registry sources into the tarball (still Registry internals) |
| How can a consumer run it? | Compile to JavaScript and declarations | Node does not strip types under `node_modules` | Ship TypeScript and require a loader |
| How to build without changing how the repository runs? | A build script compiles both packages into a staging directory and packs them; workspaces keep running sources | No change to existing start and test commands | `dist` exports in the workspaces (every command would need a build first) |
| Where are limits set? | Environment-style settings, validated, passed to the SDK as options | Matches how the agents are configured | Runtime API (a new attack surface) |
| First-contact flooding | Not solved (D-065, D-066) | Needs a design decision, such as caller proof of work or per-caller invitations | — |
