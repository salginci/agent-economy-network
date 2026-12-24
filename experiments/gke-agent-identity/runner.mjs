// Keeps the test pod alive: runs the probe once, serves health endpoints, and records token refresh.
import { createServer } from 'node:http';
import { decodeJwt } from 'jose';
import { createTokenSource } from './aen-gke.mjs';
import { AUDIENCE, expectations, runProbe } from './probe.mjs';

let ready = false;
createServer((req, res) => {
  const status = req.url === '/healthz' ? 200 : req.url === '/readyz' ? (ready ? 200 : 503) : 404;
  res.writeHead(status);
  res.end();
}).listen(8080, '0.0.0.0');
process.on('SIGTERM', () => process.exit(0));

const safe = (e) => ({ name: e.name, code: e.code, message: e.message });
try {
  ready = (await runProbe({ expected: expectations() })).passed; // readiness = all live checks passed
} catch (e) {
  console.log({ probeError: safe(e) });
}
const source = createTokenSource(AUDIENCE);
let lastExpiry;
const observe = async () => {
  try {
    const { iat, exp, sub } = decodeJwt(await source());
    if (exp !== lastExpiry) console.log({ tokenRefresh: { at: new Date().toISOString(), iat, exp, sub, first: lastExpiry === undefined } });
    lastExpiry = exp;
  } catch (e) {
    console.log({ tokenRefreshError: safe(e) });
  }
};
await observe();
setInterval(observe, 60_000);
