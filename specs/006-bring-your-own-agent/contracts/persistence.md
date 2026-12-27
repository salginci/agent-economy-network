# SDK persistence contract

Everything `@aen/agent-sdk` reads or writes on disk. `data/` is beside the settings file unless
`AEN_AGENT_DATA_DIR` names another directory.

## Interfaces

```ts
interface AgentSigner { publicKey: PublicJwk; sign(data: string): Promise<Uint8Array> } // 64 bytes r||s
interface KeyStore { load(): Promise<AgentSigner | undefined>; createIfAbsent(): Promise<AgentSigner> }
```

One store holds one agent's key. There is no delete, replace or export. A provider (KMS, HSM) implements
both interfaces; only the file store ships, and no provider has been built or tested.

## What is written

| Data | Written by | Where | Mode | Overwrite | Secret |
|---|---|---|---|---|---|
| Private key | `KeyStore.createIfAbsent` of `fileKeyStore` (called by `register`) | `data/keys/signing-key.pem` | file 0600, directory 0700 | Never | **Yes, unencrypted** PKCS#8 PEM |
| Private key, agent-managed path | `loadOrCreateKey`, `createKeyFile` (the AEN agents' `register`) | The configured path | file 0600, new directories 0700 | Never | **Yes, unencrypted** |
| Registration | `runLifecycleCommand` `register` | `data/registration.json` | file 0600, directory 0700 | Never | No: Agent ID, key ID, DNS record name and value |
| Registration lock | `register`, for its duration | `data/register.lock` | 0600 | Fails if present | No (empty) |
| Replay nonces | `openNonceStore` | The path given (`data/nonces.sqlite` with `agentHome`) | file 0600 | Rows added and expired | No, but integrity matters |

Read only, never written: the settings file, which holds the owner credential in plain text and must be 0600.
The SDK stores no session, order or message state.

## Creation and concurrency

- **Keys and registration** are written to a temporary file (0600, synced) and hard-linked into place: a
  reader sees a complete file or none, and an existing file or link is never replaced. A file system without
  hard links is refused with its error code. A crash can leave a temporary file: `.<random>.tmp.pem` holds a
  key and matches the repository's `*.pem` ignore rule.
- **Two processes creating a key** end with one; both use it.
- **Two registrations** of one data directory: the second is refused by the lock and sends nothing. If the
  Registry registers but the record cannot be written, the error gives the Agent ID to deactivate.
- **Replay store:** SQLite makes insert-if-absent atomic. One receiver per Agent ID is still required.

## Recovering an interrupted registration

A `register` process that is killed (Ctrl+C included) or loses power leaves `data/register.lock`. The lock
is never removed automatically, because a stale lock and a running registration look the same.

1. Make sure no `register` process for this data directory is still running.
2. Delete `data/register.lock`, and run `register` again. If it succeeds, you are done.
3. If it is refused with `PUBLIC_KEY_ALREADY_USED`, the Registry accepted the interrupted attempt and the
   local record was lost. With your owner credential in the `Authorization` header:
   - `GET <registry>/v1/owners/me/agents` and find the pending agent with your origin;
   - `DELETE <registry>/v1/agents/<agentId>` to deactivate it.
4. Delete `data/keys/signing-key.pem`, since a key can be registered only once, and run `register` again.
   Publish the new DNS record it prints.

Delete the key only after step 3, and only when there is no `data/registration.json`: the key of a
registered agent cannot be replaced. Keep the credential out of shell history. A leftover
`data/keys/.<random>.tmp.pem` is an unfinished key file and can be deleted.

## Paths

`fileKeyStore` uses a fixed file name, refuses a symbolic link as its directory or key, a file or directory of
another user, a directory writable by others and a group- or world-readable key. Links higher up the path are
followed. It does not contain the path you give it: that is the application's choice, and no Registry or
counterpart value is ever part of a path.

`loadOrCreateKey(path)` accepts any path and follows a symbolic link when **reading** (mounted secrets are
links); it checks the mode, not the owner or the directory.

## Errors and logs

Messages name files and settings, never their content. Key parse errors are replaced, the credential is held
in a type that prints as `[REDACTED]`, and a signer's own error is not passed on (`SIGNING_FAILED`). The SDK
writes no log; it prints what the lifecycle commands say: identifiers, status and the public DNS record. An
application's handler errors reach its own `onError` unchanged.

## Suitability

Unencrypted key files are suitable for a **local developer preview**. They are **not production-grade key
management**: there is no encryption at rest, hardware protection, access audit or rotation.

## Consumer responsibilities

- Choose the store, and protect the machine: anyone who can read the file, or runs as your user, can sign as
  your agent. Disk or volume encryption is yours to provide.
- Never put the key or settings file in version control, images, backups you do not control, or logs.
- On compromise or loss: deactivate (needs only the owner credential) and register a new agent.
- A provider store must keep provider credentials out of errors and logs and return the raw 64-byte form.
