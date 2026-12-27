"""Direction 1 negatives: requests signed by the third-party library, then abused, against the AEN verifier."""
import json, sys, httpx
import sdk_side as s
URL = f'http://127.0.0.1:{int(sys.argv[1])}/a2a/jsonrpc'
s.load_keys(sys.argv[2])
failed = []
def signed(body, extra={}):
    req = httpx.Request('POST', URL, content=body, headers={'content-type': 'application/json', 'a2a-version': '1.0', 'a2a-extensions': s.EXT, **extra})
    return next(s.SignedAuth().auth_flow(req))
def rpc(mid, method='SendMessage'):
    return json.dumps({'jsonrpc': '2.0', 'id': 1, 'method': method, 'params': {'message': {'messageId': mid, 'role': 'ROLE_USER', 'parts': [{'text': 'x'}]}}}).encode()
def check(name, want, req, http):
    got = http.send(req).status_code
    if got != want: failed.append(name)
    print(f'{"PASS" if got == want else "FAIL"}  {name}: {got}')
with httpx.Client() as h:
    r = signed(rpc('a')); check('library-signed request', 200, r, h); check('exact replay', 401, r, h)
    check('same messageId, re-signed (retry)', 200, signed(rpc('a')), h)
    check('GetTask-shaped request signed', 200, signed(rpc('g', 'GetTask')), h)
    r = signed(rpc('b')); other = rpc('c')
    check('altered body with recomputed digest', 401, httpx.Request('POST', URL, content=other, headers={**{k: v for k, v in r.headers.items() if k != 'content-length'}, 'content-digest': s.digest(other)}), h)
    r = signed(rpc('d')); r.headers['a2a-version'] = '0.3'; check('altered a2a-version', 401, r, h)
    r = signed(rpc('e')); r.headers['aen-target-agent-id'] = s.BUYER; check('altered target header', 401, r, h)
sys.exit(1 if failed else 0)
