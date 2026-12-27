"""D-056, direction 1: unmodified SDK client and library signer -> AEN (Node) verifier."""
import asyncio, json, sys, httpx, http_sfv, jsonschema
from google.protobuf.json_format import MessageToDict
from a2a.client import A2ACardResolver, ClientCallContext, ClientConfig, ClientFactory
from a2a.client.service_parameters import ServiceParametersFactory, with_a2a_extensions
from a2a.types import Message, Part, Role, SendMessageRequest
import sdk_side as s

port, keyfile, schema = int(sys.argv[1]), sys.argv[2], json.load(open(sys.argv[3]))
s.load_keys(keyfile)
BASE = f'http://127.0.0.1:{port}'
URL = f'{BASE}/a2a/jsonrpc'   # the address comes from local configuration, never from the card
failed, total = [], 0

def check(name, ok, detail=''):
    global total
    total += 1
    if not ok: failed.append(name)
    print(f'{"PASS" if ok else "FAIL"}  {name}{": " + detail if detail else ""}')

def rpc(mid, rid=1):
    return json.dumps({'jsonrpc': '2.0', 'id': rid, 'method': 'SendMessage', 'params': {'message': {'messageId': mid, 'role': 'ROLE_USER', 'parts': [{'text': 'x'}]}}}).encode()

async def main():
    async with httpx.AsyncClient() as plain:
        dispatched = lambda: plain.get(f'{BASE}/experiment/dispatched')
        raw = (await plain.get(f'{BASE}/.well-known/agent-card.json')).json()
        errors = list(jsonschema.validators.validator_for(schema)(schema).iter_errors(raw))
        check('card matches the pinned A2A v1.0.1 schema', not errors)
        card = await A2ACardResolver(plain, BASE).get_agent_card()
        ext = [e for e in card.capabilities.extensions if e.uri == s.EXT and e.required]
        schemes = {n: v.http_auth_security_scheme.scheme for n, v in card.security_schemes.items()}
        required = [n for r in card.security_requirements for n in r.schemes]
        check('SDK reads required extension', len(ext) == 1)
        check('SDK reads AEN-Signature as a required scheme', schemes == {'aenSignedRequest': s.SCHEME} and required == ['aenSignedRequest'])
        params = MessageToDict(ext[0].params)
        covered = params['coveredComponents']
        check('card lists authorization as covered', 'authorization' in covered)
        signer = lambda auth=s.SCHEME, comps=covered, **kw: s.SignedAuth(covered=comps, target=params['agentId'], authorization=auth, **kw)

        def signed(body, auth=s.SCHEME, comps=covered, ext_header=s.EXT, **kw):
            h = {'content-type': 'application/json', 'a2a-version': '1.0'}
            if ext_header: h['a2a-extensions'] = ext_header
            return next(signer(auth, comps, **kw).auth_flow(httpx.Request('POST', URL, content=body, headers=h)))

        def altered(req, body=None, drop=(), **set_):
            h = [(k, v) for k, v in req.headers.multi_items() if k not in {*drop, 'content-length', *(n.replace('_', '-') for n in set_)}]
            h += [(n.replace('_', '-'), v) for n, v in set_.items()]
            return httpx.Request('POST', URL, content=req.content if body is None else body, headers=h)

        # --- success through the unmodified SDK client, signing added by an add-on
        sent = []
        async def record(r): sent.append(r)
        async def sdk(label, auth, activate):
            sent.clear()
            async with httpx.AsyncClient(auth=auth, event_hooks={'request': [record]}) as http:
                client = ClientFactory(ClientConfig(httpx_client=http, streaming=False)).create(card)
                ctx = ClientCallContext(service_parameters=ServiceParametersFactory.create([with_a2a_extensions([s.EXT])])) if activate else None
                try:
                    async for r in client.send_message(SendMessageRequest(message=Message(message_id=label, role=Role.ROLE_USER, parts=[Part(text='hi')])), context=ctx):
                        return f'response {r.message.parts[0].text}'
                except Exception as e:
                    return f'{type(e).__name__}: {str(e).splitlines()[0][:80]}'
        got = await sdk('ok', signer(), True)
        check('SDK client, activated and signed: accepted', got == 'response ok-from-aen', got)
        original = sent[-1]
        check('SDK request carries exactly Authorization: AEN-Signature', original.headers.get_list('authorization') == [s.SCHEME])
        check('SDK request signature covers authorization', '"authorization"' in original.headers['signature-input'])
        r = await plain.send(altered(original))
        check('replay of the SDK request: 401', r.status_code == 401 and r.headers['x-experiment-reject'] == 'REPLAY', r.headers.get('x-experiment-reject', ''))
        for label, auth, activate in (('vanilla SDK client', None, False), ('signed but not activated', signer(), False)):
            got = await sdk(label, auth, activate)
            check(f'{label}: ExtensionSupportRequiredError', got.startswith('ExtensionSupportRequiredError'), got)
        got = await sdk('activated-unsigned', None, True)
        check('SDK client, activated but unsigned: refused', got.startswith('A2AClientError') and '401' in got, got)

        for spelling in ('aen-signature', 'AEN-SIGNATURE', 'aEn-SiGnAtUrE'):
            got = await sdk(f'case-{spelling}', signer(spelling), True)
            check(f'validly signed as {spelling!r}: accepted', got == 'response ok-from-aen' and sent[-1].headers.get_list('authorization') == [spelling], got)

        before = (await dispatched()).json()['dispatched']

        # --- rejections, each for its intended reason, each with both challenge headers
        async def reject(name, req, reason):
            r = await plain.send(req)
            got = r.headers.get('x-experiment-reject', '')
            headers = r.headers.get('www-authenticate') == s.SCHEME and 'accept-signature' in r.headers
            check(f'{name}: 401 {reason}', r.status_code == 401 and got == reason and headers, f'{r.status_code} {got}')
            return r
        r = await reject('activated, unsigned, no Authorization', httpx.Request('POST', URL, content=rpc('u'), headers={'content-type': 'application/json', 'a2a-version': '1.0', 'a2a-extensions': s.EXT}), 'BAD_SCHEME')
        d = http_sfv.Dictionary(); d.parse(r.headers['accept-signature'].encode())
        check('Accept-Signature parses and lists the card components', [str(i.value) for i in d['aen']] == covered)
        await reject('unsigned with correct Authorization', httpx.Request('POST', URL, content=rpc('v'), headers={'content-type': 'application/json', 'a2a-version': '1.0', 'a2a-extensions': s.EXT, 'authorization': s.SCHEME}), 'NO_SIGNATURE')
        for label, value in (('changed to Bearer', 'Bearer x.y.z'), ('with a parameter appended', 'AEN-Signature abc')):
            await reject(f'Authorization {label} after signing', altered(signed(rpc(label)), authorization=value), 'BAD_SCHEME')
        await reject('Authorization changed case after signing (coverage)', altered(signed(rpc('case')), authorization='aen-signature'), 'BAD_SIGNATURE')
        await reject('Authorization removed after signing', altered(signed(rpc('rm')), drop=('authorization',)), 'BAD_SCHEME')
        await reject('wrong Authorization value, validly signed', signed(rpc('w'), auth='Other-Scheme'), 'BAD_SCHEME')
        def fields(mid, values, signed_as=s.SCHEME):
            req = altered(signed(rpc(mid), auth=signed_as), drop=('authorization',))
            return httpx.Request('POST', URL, content=req.content, headers=[*req.headers.multi_items(), *(('authorization', v) for v in values)])
        for i, (name, values) in enumerate((('second Authorization field added', (s.SCHEME, 'Bearer x')), ('Bearer field placed first', ('Bearer x', s.SCHEME)),
                             ('same field twice', (s.SCHEME, s.SCHEME)), ('two casings', (s.SCHEME, 'aen-signature')))):
            await reject(f'duplicate: {name}', fields(f'dup{i}', values), 'DUPLICATE_AUTHORIZATION')
        await reject('duplicate: signature valid over the combined value', fields('dupc', (s.SCHEME, s.SCHEME), signed_as=f'{s.SCHEME}, {s.SCHEME}'), 'DUPLICATE_AUTHORIZATION')
        await reject('one field holding two values', signed(rpc('comma'), auth=f'{s.SCHEME}, Bearer x'), 'BAD_SCHEME')
        await reject('header present but not covered', signed(rpc('nc'), comps=[c for c in covered if c != 'authorization']), 'MISSING_COMPONENT')
        await reject('signed over another value, then corrected (proves coverage)', altered(signed(rpc('cov'), auth='Other-Scheme'), authorization=s.SCHEME), 'BAD_SIGNATURE')
        await reject('body and digest replaced', altered(signed(rpc('t1')), body=rpc('t2'), content_digest=s.digest(rpc('t2'))), 'BAD_SIGNATURE')
        await reject('body replaced, old digest', altered(signed(rpc('t3')), body=rpc('t4')), 'DIGEST_MISMATCH')
        await reject('a2a-version changed', altered(signed(rpc('t5')), a2a_version='0.3'), 'BAD_SIGNATURE')
        await reject('a2a-extensions changed', altered(signed(rpc('t6')), a2a_extensions=f'{s.EXT},urn:x'), 'BAD_SIGNATURE')
        await reject('target Agent ID changed', altered(signed(rpc('t7')), aen_target_agent_id=s.BUYER), 'WRONG_TARGET')
        sig = signed(rpc('t8')); value = sig.headers['signature']; i = value.index(':') + 1
        await reject('signature bytes changed', altered(sig, signature=value[:i] + ('A' if value[i] != 'A' else 'B') + value[i + 1:]), 'BAD_SIGNATURE')

        for name, kw, reason in (('expired', {'age': 600}, 'EXPIRED_OR_FUTURE'), ('future-dated', {'age': -600}, 'EXPIRED_OR_FUTURE'),
                                 ('unknown keyid', {'key_id': s.MARKET}, 'UNKNOWN_KEY'), ('wrong private key', {'signing_key': 'other'}, 'BAD_SIGNATURE')):
            await reject(name, signed(rpc(name), **kw), reason)
        await reject('digest not covered', signed(rpc('nd'), comps=[c for c in covered if c != 'content-digest']), 'MISSING_COMPONENT')

        # --- ordering: the extension is checked before anything about authentication
        async def extension_first(name, req, want_id=1):
            r = await plain.send(req)
            body = r.json() if r.status_code == 200 else {}
            check(f'{name}: -32008 before authentication', body.get('error', {}).get('code') == -32008 and body.get('id') == want_id and 'www-authenticate' not in r.headers, f'{r.status_code} id={body.get("id")!r}')
        base = {'content-type': 'application/json', 'a2a-version': '1.0'}
        await extension_first('not activated, unsigned', httpx.Request('POST', URL, content=rpc('o1'), headers=base))
        await extension_first('not activated, wrong Authorization', httpx.Request('POST', URL, content=rpc('o2'), headers={**base, 'authorization': 'Bearer x'}))
        await extension_first('not activated, broken signature', altered(signed(rpc('o3'), ext_header=None), signature='aen=:AAAA:'))
        await extension_first('unsupported extension version', signed(rpc('o4'), ext_header=s.EXT.replace('/v1', '/v2')))
        await extension_first('non-scalar id is not echoed', httpx.Request('POST', URL, content=rpc('o5', rid={'a': 1}), headers=base), None)
        r = await plain.send(httpx.Request('POST', URL, content=b'x' * 70000, headers=base))
        check('oversized unauthenticated body: 413', r.status_code == 413, str(r.status_code))
        after = (await dispatched()).json()['dispatched']
        check('no rejected request was dispatched', before == after == 4, f'{before} -> {after}')

asyncio.run(main())
print(f'{total - len(failed)}/{total} checks passed')
sys.exit(1 if failed or not total else 0)
