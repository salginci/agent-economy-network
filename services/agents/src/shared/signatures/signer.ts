// SPDX-License-Identifier: Apache-2.0
// Signs each outgoing A2A request of one agent. A new nonce and new times every call (§12).
import { ConfigError, type AgentIdentityConfig } from '../config.js';
import { loadKeyFile } from './keyFile.js';
import { signRequest } from './httpSignature.js';

export interface RequestSigner {
  readonly agentId: string;
  readonly keyId: string;
  sign(request: {
    url: string;
    body: string;
    a2aExtensions: string;
    targetAgentId: string;
  }): Record<string, string>;
}

export function createRequestSigner(config: AgentIdentityConfig): RequestSigner {
  const { signingKeyPath, signingKeyId, agentId } = config;
  if (signingKeyPath === undefined || signingKeyId === undefined) {
    throw new ConfigError(
      'AEN_AGENT_SIGNING_KEY_PATH and AEN_AGENT_SIGNING_KEY_ID are required to send requests',
    );
  }
  const privateKey = loadKeyFile(signingKeyPath);
  return {
    agentId,
    keyId: signingKeyId,
    sign: (request) =>
      signRequest({
        method: 'POST',
        ...request,
        agentId,
        keyId: signingKeyId,
        privateKey,
        now: Math.floor(Date.now() / 1000),
      }),
  };
}
