"""Independent side: official a2a-sdk plus the third-party http-message-signatures library."""
import asyncio, base64, datetime, hashlib, json, secrets, socket, sys
import httpx, requests, uvicorn
from cryptography.hazmat.primitives import serialization
from google.protobuf.json_format import MessageToDict
from http_message_signatures import HTTPMessageSigner, HTTPMessageVerifier, HTTPSignatureKeyResolver, algorithms
from starlette.applications import Starlette
from starlette.responses import JSONResponse

from a2a.client import A2ACardResolver, ClientConfig, ClientFactory, ClientCallContext
from a2a.client.service_parameters import ServiceParametersFactory, with_a2a_extensions
from a2a.helpers import new_text_message
from a2a.server.agent_execution import AgentExecutor
from a2a.server.request_handlers import DefaultRequestHandler
from a2a.server.routes import create_agent_card_routes, create_jsonrpc_routes
from a2a.server.tasks import InMemoryTaskStore
from a2a.types import (AgentCard, AgentCapabilities, AgentExtension, AgentInterface, AgentSkill, HTTPAuthSecurityScheme,
                       Message, Part, Role, SecurityRequirement, SecurityScheme, SendMessageRequest, StringList)

EXT = 'https://example.invalid/aen-experiment/signed-requests/v1'
BUYER = '01900000-0000-7000-8000-00000000000a'
MARKET = '01900000-0000-7000-8000-00000000000b'
COVERED = ('@method', '@target-uri', 'content-digest', 'content-type', 'a2a-version', 'a2a-extensions', 'aen-target-agent-id')
SCHEME, MAX_BODY, DISPATCHED = 'AEN-Signature', 65536, []
ACCEPT_SIGNATURE = 'aen=(' + ' '.join(f'"{c}"' for c in (*COVERED, 'authorization')) + ');created;expires;nonce;keyid;tag="aen-a2a"'
KEYS = {}
def load_keys(path): KEYS.update(json.load(open(path)))

class Resolver(HTTPSignatureKeyResolver):
    def resolve_public_key(self, key_id): return serialization.load_pem_public_key(KEYS[key_id]['pub'].encode())
    def resolve_private_key(self, key_id): return serialization.load_pem_private_key(KEYS[key_id]['priv'].encode(), None)

def digest(body): return 'sha-256=:' + base64.b64encode(hashlib.sha256(body).digest()).decode() + ':'

class SignedAuth(httpx.Auth):
    """Signs the exact bytes the SDK is about to send; no SDK change."""
    requires_request_body = True
    def __init__(self, covered=COVERED, target=MARKET, authorization=None, age=0, key_id=BUYER, signing_key=BUYER):
        self.covered, self.target, self.authorization = covered, target, authorization
        self.age, self.key_id, self.signing_key = age, key_id, signing_key   # non-defaults are for negative tests
    def auth_flow(self, request):
        if request.method == 'POST':
            if self.authorization is not None: request.headers['authorization'] = self.authorization
            request.headers['content-digest'] = digest(request.content)
            request.headers['aen-target-agent-id'] = self.target
            shim = requests.Request(request.method, str(request.url), headers=dict(request.headers)).prepare()
            now = datetime.datetime.now() - datetime.timedelta(seconds=self.age)
            signing_key = self.signing_key
            class Signing(Resolver):
                def resolve_private_key(self, key_id): return super().resolve_private_key(signing_key)
            HTTPMessageSigner(signature_algorithm=algorithms.ECDSA_P256_SHA256, key_resolver=Signing()).sign(
                shim, key_id=self.key_id, created=now, expires=now + datetime.timedelta(seconds=60), label='aen',
                nonce=secrets.token_urlsafe(16), tag='aen-a2a', use_existing_digest=True, covered_component_ids=[c for c in self.covered if c.startswith('@') or c in request.headers])
            for h in ('signature-input', 'signature'): request.headers[h] = shim.headers[h]
        yield request

async def client(port, mode):
    async with httpx.AsyncClient(auth=None if mode == 'vanilla' else SignedAuth()) as http:
        card = await A2ACardResolver(http, f'http://127.0.0.1:{port}').get_agent_card()
        ext = [e for e in card.capabilities.extensions if e.uri == EXT]
        print(f'      card parsed by SDK: extension required={ext[0].required}, params keys={sorted(MessageToDict(ext[0].params))}, securitySchemes={len(card.security_schemes)}')
        c = ClientFactory(ClientConfig(httpx_client=http, streaming=False)).create(card)
        ctx = None
        if mode == 'signed':
            ctx = ClientCallContext(service_parameters=ServiceParametersFactory.create([with_a2a_extensions([EXT])]))
        msg = Message(message_id='sdk-1', role=Role.ROLE_USER, parts=[Part(text='hi')])
        try:
            async for r in c.send_message(SendMessageRequest(message=msg), context=ctx):
                print(f'      response: {r.message.parts[0].text}')
            ok = mode == 'signed'
            print(f'PASS  SDK client ({mode}) succeeded' if ok else f'FAIL  SDK client ({mode}) unexpectedly succeeded')
        except Exception as e:
            want = {'no-activation': 'ExtensionSupportRequiredError', 'vanilla': 'A2AClientError'}.get(mode)
            ok = type(e).__name__ == want
            print(f'{"PASS" if ok else "FAIL"}  SDK client ({mode}) refused: {type(e).__name__}: {str(e).splitlines()[0][:150]}')
        return ok

class Echo(AgentExecutor):
    async def execute(self, context, queue): DISPATCHED.append(1); await queue.enqueue_event(new_text_message('ok-from-sdk', role=Role.ROLE_AGENT))
    async def cancel(self, context, queue): raise NotImplementedError

class VerifySignature:
    """Pure ASGI middleware in front of the unmodified SDK application."""
    def __init__(self, app, url, d056=False): self.app, self.url, self.d056, self.seen = app, url, d056, set()
    async def __call__(self, scope, receive, send):
        if scope['type'] == 'http' and scope['path'] == '/experiment/dispatched':
            return await JSONResponse({'dispatched': len(DISPATCHED)})(scope, receive, send)
        if scope['type'] != 'http' or scope['method'] != 'POST': return await self.app(scope, receive, send)
        body, more, size = b'', True, 0
        while more:
            m = await receive(); chunk = m.get('body', b''); size += len(chunk); more = m.get('more_body', False)
            if size <= MAX_BODY: body += chunk
        if size > MAX_BODY: return await JSONResponse({'error': 'too large'}, status_code=413)(scope, receive, send)
        headers = {k.decode(): v.decode() for k, v in scope['headers']}
        if self.d056 and EXT not in [e.strip() for e in headers.get('a2a-extensions', '').split(',')]:
            try: rid = json.loads(body)['id']
            except Exception: rid = None
            if type(rid) not in (str, int, float): rid = None
            return await JSONResponse({'jsonrpc': '2.0', 'id': rid, 'error': {'code': -32008, 'message': f'Required extensions not requested: {EXT}'}})(scope, receive, send)
        try:
            if self.d056:
                auth = [v for k, v in scope['headers'] if k == b'authorization']
                if len(auth) > 1: raise ValueError('DUPLICATE_AUTHORIZATION')
                if [v.lower() for v in auth] != [SCHEME.lower().encode()]: raise ValueError('BAD_SCHEME')
            shim = requests.Request('POST', self.url, headers=headers).prepare()
            need = [c for c in COVERED if c != 'a2a-extensions' or c in headers]
            if self.d056: need.append('authorization')
            r = HTTPMessageVerifier(signature_algorithm=algorithms.ECDSA_P256_SHA256, key_resolver=Resolver()).verify(
                shim, expect_tag='aen-a2a', require_components=need, body=body, max_age=datetime.timedelta(seconds=60))[0]
            p = r.parameters
            if headers['aen-target-agent-id'] != MARKET: raise ValueError('target')
            if p['expires'] - p['created'] > 60: raise ValueError('lifetime')
            key = (p['keyid'], p['nonce'])
            if key in self.seen: raise ValueError('REPLAY')
            self.seen.add(key)
        except Exception as e:
            print(f'REJECT {type(e).__name__}: {e}', file=sys.stderr)
            extra = {'x-experiment-reject': f'{type(e).__name__}: {e}'.encode('ascii', 'replace').decode()[:160].replace('\n', ' ').strip()}
            if self.d056: extra |= {'www-authenticate': SCHEME, 'accept-signature': ACCEPT_SIGNATURE}
            return await JSONResponse({'error': 'unauthorized'}, status_code=401, headers=extra)(scope, receive, send)
        done = False
        async def replay():
            nonlocal done
            if done: return await receive()
            done = True
            return {'type': 'http.request', 'body': body, 'more_body': False}
        await self.app(scope, replay, send)

def server(d056):
    sock = socket.socket(); sock.bind(('127.0.0.1', 0)); sock.listen()
    port = sock.getsockname()[1]
    url = f'http://127.0.0.1:{port}/a2a/jsonrpc'
    security, extension = {}, AgentExtension(uri=EXT, required=True, description='EXPERIMENT signed requests')
    if d056:
        security = dict(security_schemes={'aenSignedRequest': SecurityScheme(http_auth_security_scheme=HTTPAuthSecurityScheme(scheme=SCHEME))},
                        security_requirements=[SecurityRequirement(schemes={'aenSignedRequest': StringList()})])
        extension.params.update({'agentId': MARKET, 'coveredComponents': [*COVERED, 'authorization'],
                                 'algorithm': 'ecdsa-p256-sha256', 'maxAgeSeconds': 60, 'tag': 'aen-a2a'})
    card = AgentCard(name='SDK Market', description='experiment', version='0.0.0',
        supported_interfaces=[AgentInterface(url=url, protocol_binding='JSONRPC', protocol_version='1.0')],
        capabilities=AgentCapabilities(streaming=False, extensions=[extension]), **security,
        default_input_modes=['text/plain'], default_output_modes=['text/plain'], skills=[AgentSkill(id='exp', name='exp', description='exp', tags=['exp'])])
    handler = DefaultRequestHandler(Echo(), InMemoryTaskStore(), card, validate_required_extensions=True)
    app = Starlette(routes=[*create_agent_card_routes(card), *create_jsonrpc_routes(handler, '/a2a/jsonrpc')])
    print(f'LISTENING {port}', flush=True)
    uvicorn.Server(uvicorn.Config(VerifySignature(app, url, d056), log_level='warning')).run(sockets=[sock])

if __name__ != '__main__': pass
elif sys.argv[1] == 'server':
    load_keys(sys.argv[2]); server(sys.argv[3:] == ['d056'])
else:
    load_keys(sys.argv[3]); sys.exit(0 if asyncio.run(client(int(sys.argv[2]), sys.argv[4])) else 1)
