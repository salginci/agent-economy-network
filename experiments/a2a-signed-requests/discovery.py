"""What can a client learn, and how does it fail? Run once per server variant (see run.sh)."""
import asyncio, json, sys, httpx, http_sfv
port, variant, keyfile = int(sys.argv[1]), sys.argv[2], sys.argv[3]
import sdk_side as s
s.load_keys(keyfile)
failed = []
def expect(ok, what):
    if not ok: failed.append(what); print(f'FAIL  {what}')
from google.protobuf.json_format import MessageToDict
from a2a.client import A2ACardResolver, AuthInterceptor, ClientCallContext, ClientConfig, ClientFactory, CredentialService
from a2a.client.service_parameters import ServiceParametersFactory, with_a2a_extensions
from a2a.types import Message, Part, Role, SendMessageRequest
BASE = f'http://127.0.0.1:{port}'
SUPPORTED = {s.EXT}

class AnyCredential(CredentialService):
    async def get_credentials(self, name, context): return 'some-static-value'

async def attempt(label, want, http, card, ctx=None, interceptors=None):
    sent = []
    async def record(r): sent.append(r)
    http.event_hooks['request'] = [record]
    client = ClientFactory(ClientConfig(httpx_client=http, streaming=False)).create(card, interceptors=interceptors)
    try:
        async for r in client.send_message(SendMessageRequest(message=Message(message_id=label, role=Role.ROLE_USER, parts=[Part(text='hi')])), context=ctx):
            outcome = f'response {r.message.parts[0].text}'
    except Exception as e:
        outcome = f'{type(e).__name__}: {str(e).splitlines()[0][:110]}'
    auth = sent[-1].headers.get('authorization') if sent else None
    expect(outcome.startswith(want), f'{label}: expected {want}')
    print(f'  {label}: sent={len(sent)} authorization={auth!r}\n      -> {outcome}')

async def main():
    async with httpx.AsyncClient() as http:
        card = await A2ACardResolver(http, BASE).get_agent_card()
        ext = [e for e in card.capabilities.extensions if e.required]
        print(f'  card (fetched unauthenticated): required extensions={[e.uri.rsplit("/", 2)[-2] for e in ext]}, '
              f'schemes={[v.http_auth_security_scheme.scheme for v in card.security_schemes.values()]}, requirements={len(card.security_requirements)}')
        refusal = 'A2AClientError' if variant == 'ext-auth-first' else 'ExtensionSupportRequiredError'
        await attempt('unmodified SDK client', refusal, http, card)
        if variant.startswith('scheme'):
            await attempt('unmodified SDK client + AuthInterceptor with a credential', refusal, http, card, interceptors=[AuthInterceptor(AnyCredential())])
    # A client with an AEN add-on: it takes every signing parameter from the card, never its trust anchors.
    params = MessageToDict(ext[0].params)
    if ext[0].uri not in SUPPORTED: return print('  add-on client: unsupported required extension, nothing sent')
    extra = {'Authorization': 'AEN-Signature'} if card.security_schemes else {}
    async with httpx.AsyncClient(auth=s.SignedAuth(covered=params['coveredComponents'], target=params['agentId']), headers=extra) as http:
        ctx = ClientCallContext(service_parameters=ServiceParametersFactory.create([with_a2a_extensions([ext[0].uri])]))
        await attempt('add-on client, parameters read from the card', 'response ok-from-aen', http, card, ctx=ctx)

async def challenge():
    async with httpx.AsyncClient() as http:
        r = await http.post(f'{BASE}/a2a/jsonrpc', content=b'{"jsonrpc":"2.0","id":1,"method":"SendMessage","params":{}}',
                            headers={'content-type': 'application/json', 'a2a-version': '1.0', 'a2a-extensions': s.EXT})
        expect(r.status_code == 401 and r.headers.get('www-authenticate') == 'AEN-Signature', 'challenge')
        d = http_sfv.Dictionary(); d.parse(r.headers['accept-signature'].encode())
        print(f'  activated but unsigned: {r.status_code} WWW-Authenticate={r.headers["www-authenticate"]!r}; '
              f'Accept-Signature parses (RFC 8941), covers {[str(i.value) for i in d["aen"]]}')

asyncio.run(main()); asyncio.run(challenge())
sys.exit(1 if failed else 0)
