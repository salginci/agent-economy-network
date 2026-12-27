"""AC-23 re-run: the unmodified a2a-sdk client and the http-message-signatures library against AEN's
final aen-a2a-v1 profile. Signing is an httpx add-on written here; the SDK is not changed.
Started by services/agents/test/interop/sdkCheck.ts, which passes the running Market Agent's details on stdin."""
import asyncio, base64, datetime, hashlib, json, secrets, sys
import httpx, requests
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec
from google.protobuf.json_format import ParseDict
from http_message_signatures import HTTPMessageSigner, HTTPMessageVerifier, HTTPSignatureKeyResolver, algorithms
from a2a.client import A2ACardResolver, ClientCallContext, ClientConfig, ClientFactory
from a2a.client.service_parameters import ServiceParametersFactory, with_a2a_extensions
from a2a.types import CancelTaskRequest, GetTaskRequest, SendMessageRequest, TaskState

EXT = 'urn:uuid:a78d3a5b-e432-4f8c-8bd9-677d8c864f82'
NEGOTIATION = 'urn:uuid:2a78412e-97ed-4d87-86df-e86b4239db72'
COVERED = ('@method', '@target-uri', 'authorization', 'content-type', 'content-digest', 'a2a-version',
           'a2a-extensions', 'aen-agent-id', 'aen-target-agent-id')
INPUT = json.load(sys.stdin)
results = []

def check(name, ok, detail=''):
    results.append(ok)
    print(f'{"PASS" if ok else "FAIL"}  {name}{": " + detail if detail else ""}')

class Keys(HTTPSignatureKeyResolver):
    def resolve_private_key(self, key_id):
        return serialization.load_pem_private_key(INPUT['privateKeyPem'].encode(), None)
    def resolve_public_key(self, key_id):
        jwk = INPUT['sample']['publicKey']
        n = lambda v: int.from_bytes(base64.urlsafe_b64decode(v + '=='), 'big')
        return ec.EllipticCurvePublicNumbers(n(jwk['x']), n(jwk['y']), ec.SECP256R1()).public_key()

class Signed(httpx.Auth):
    """Signs the exact bytes the SDK is about to send."""
    requires_request_body = True
    def auth_flow(self, request):
        if request.method == 'POST':
            request.headers['authorization'] = 'AEN-Signature'
            request.headers['content-digest'] = 'sha-256=:' + base64.b64encode(hashlib.sha256(request.content).digest()).decode() + ':'
            request.headers['aen-agent-id'] = INPUT['agentId']
            request.headers['aen-target-agent-id'] = INPUT['targetAgentId']
            shim = requests.Request(request.method, str(request.url), headers=dict(request.headers)).prepare()
            now = datetime.datetime.now()
            HTTPMessageSigner(signature_algorithm=algorithms.ECDSA_P256_SHA256, key_resolver=Keys()).sign(
                shim, key_id=INPUT['keyId'], created=now, expires=now + datetime.timedelta(seconds=60), label='aen',
                nonce=secrets.token_urlsafe(16), tag='aen-a2a-v1', use_existing_digest=True, covered_component_ids=COVERED)
            for h in ('signature-input', 'signature'):
                request.headers[h] = shim.headers[h]
        yield request

def context():
    return ClientCallContext(service_parameters=ServiceParametersFactory.create([with_a2a_extensions([EXT, NEGOTIATION])]))

async def main():
    origin = INPUT['origin']
    async with httpx.AsyncClient(auth=Signed()) as http:
        card = await A2ACardResolver(http, origin).get_agent_card()
        check('SDK parses the live Market card: signed-request extension required',
              any(e.uri == EXT and e.required for e in card.capabilities.extensions))
        check('SDK reads AEN-Signature as the required scheme',
              [v.http_auth_security_scheme.scheme for v in card.security_schemes.values()] == ['AEN-Signature'])
        client = ClientFactory(ClientConfig(httpx_client=http, streaming=False)).create(card)
        task = None
        async for r in client.send_message(ParseDict(INPUT['sendMessage'], SendMessageRequest()), context=context()):
            task = r.task
        check('SDK SendMessage (quote), signed by the library: task returned', task is not None and task.id != '')
        got = await client.get_task(GetTaskRequest(id=task.id), context=context())
        check('SDK GetTask, signed: the same task', got.id == task.id)
        cancelled = await client.cancel_task(CancelTaskRequest(id=task.id), context=context())
        check('SDK CancelTask, signed: task canceled', cancelled.status.state == TaskState.TASK_STATE_CANCELED)
    async with httpx.AsyncClient() as http:
        client = ClientFactory(ClientConfig(httpx_client=http, streaming=False)).create(card)
        for label, ctx, want in (('not activated', None, 'ExtensionSupportRequiredError'),
                                 ('activated but unsigned', context(), 'A2AClientError')):
            try:
                await client.get_task(GetTaskRequest(id=task.id), context=ctx)
                check(f'unsigned SDK client, {label}: refused', False, 'accepted')
            except Exception as e:
                check(f'unsigned SDK client, {label}: {want}', type(e).__name__ == want, type(e).__name__)
    # The other direction: a request signed by AEN's code verifies with the independent library.
    s = INPUT['sample']
    shim = requests.Request('POST', s['url'], headers=s['headers'], data=s['body'].encode()).prepare()
    try:
        HTTPMessageVerifier(signature_algorithm=algorithms.ECDSA_P256_SHA256, key_resolver=Keys()).verify(
            shim, expect_tag='aen-a2a-v1', require_components=list(COVERED), max_age=datetime.timedelta(seconds=60))
        check('AEN-signed request verifies with http-message-signatures', True)
    except Exception as e:
        check('AEN-signed request verifies with http-message-signatures', False, f'{type(e).__name__}: {e}')

asyncio.run(main())
print(f'{sum(results)}/{len(results)} checks passed')
sys.exit(0 if results and all(results) else 1)
