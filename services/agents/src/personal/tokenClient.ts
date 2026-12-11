// Personal Agent token client (Feature 002 T038; C-012, D-036). Requests agent tokens from the
// configured issuer with the buyer owner's credential, keeps them in memory only (as Secret values),
// reuses a token until fewer than 30 s of its lifetime remain, and maps failures to bounded reasons.
import { Secret } from '../shared/config.js';
import { jsonBody, type Egress } from '../shared/egress.js';
import { ownerAuthorization } from '../shared/registryClient.js';

export const REFRESH_MARGIN_MS = 30_000;

export type TokenResult =
  | { readonly ok: true; readonly token: Secret; readonly expiresAt: Date }
  | { readonly ok: false; readonly reason: 'TOKEN_REFUSED' | 'ISSUER_UNAVAILABLE' };

export interface TokenClientOptions {
  readonly issuerUrl: string;
  readonly egress: Egress;
  readonly agentId: string;
  readonly ownerCredential: Secret;
  readonly now?: () => Date;
}

export class TokenClient {
  private readonly cache = new Map<string, { token: Secret; expiresAt: Date }>();
  private readonly now: () => Date;

  public constructor(private readonly options: TokenClientOptions) {
    this.now = options.now ?? (() => new Date());
  }

  public async getToken(audienceAgentId: string): Promise<TokenResult> {
    const cached = this.cache.get(audienceAgentId);
    if (
      cached !== undefined &&
      cached.expiresAt.getTime() - this.now().getTime() > REFRESH_MARGIN_MS
    ) {
      return { ok: true, ...cached };
    }
    this.cache.delete(audienceAgentId);
    let response;
    try {
      response = await this.options.egress.request({
        method: 'POST',
        url: `${this.options.issuerUrl}/v1/agent-tokens`,
        headers: { authorization: ownerAuthorization(this.options.ownerCredential) },
        body: JSON.stringify({ agentId: this.options.agentId, audienceAgentId }),
      });
    } catch {
      return { ok: false, reason: 'ISSUER_UNAVAILABLE' };
    }
    if ([400, 401, 403].includes(response.statusCode))
      return { ok: false, reason: 'TOKEN_REFUSED' };
    if (response.statusCode !== 200) return { ok: false, reason: 'ISSUER_UNAVAILABLE' };
    const body = jsonBody(response) as { token?: unknown; expiresAt?: unknown } | undefined;
    const expiresAt = typeof body?.expiresAt === 'string' ? new Date(body.expiresAt) : undefined;
    if (
      typeof body?.token !== 'string' ||
      expiresAt === undefined ||
      Number.isNaN(expiresAt.getTime())
    ) {
      return { ok: false, reason: 'ISSUER_UNAVAILABLE' };
    }
    const entry = { token: new Secret(body.token), expiresAt };
    this.cache.set(audienceAgentId, entry);
    return { ok: true, ...entry };
  }
}
