// node tools/keep-awake/test.mjs: checks netlify/functions/keep-database-on.mjs against a pretend Supabase.
import run from '../../netlify/functions/keep-database-on.mjs';
const log = console.log;
let fails = 0;
async function scenario(name, { up, status, token, info = 200, restore = 201 }, expect) {
  const calls = [];
  const out = [];
  globalThis.fetch = async (url, o = {}) => {
    calls.push(`${o.method ?? 'GET'} ${new URL(url).pathname}`);
    if (url.includes('/rest/v1/')) { if (!up) throw new TypeError('fetch failed'); return new Response('[]'); }
    return url.endsWith('/restore') ? new Response(null, { status: restore }) : Response.json({ status }, { status: info });
  };
  if (token) process.env.SUPABASE_ACCESS_TOKEN = 'test'; else delete process.env.SUPABASE_ACCESS_TOKEN;
  console.log = (m) => out.push(m);
  let threw = false;
  try { await run(); } catch { threw = true; }
  console.log = log;
  const got = { restored: calls.some((c) => c.startsWith('POST') && c.endsWith('/restore')), threw };
  const ok = got.restored === expect.restored && got.threw === expect.threw;
  if (!ok) fails++;
  log(ok ? 'PASS' : 'FAIL', name, ok ? '' : JSON.stringify(got));
}
await scenario('on: only the small request', { up: true, token: true }, { restored: false, threw: false });
await scenario('paused: switched back on', { up: false, status: 'INACTIVE', token: true }, { restored: true, threw: false });
await scenario('already starting: left alone', { up: false, status: 'COMING_UP', token: true }, { restored: false, threw: false });
await scenario('brief outage: left alone', { up: false, status: 'ACTIVE_HEALTHY', token: true }, { restored: false, threw: false });
await scenario('paused without a token: reported as an error', { up: false, status: 'INACTIVE' }, { restored: false, threw: true });
await scenario('expired token: reported as an error', { up: false, token: true, info: 401 }, { restored: false, threw: true });
await scenario('refused restore: reported as an error', { up: false, status: 'INACTIVE', token: true, restore: 402 }, { restored: true, threw: true });
process.exit(fails ? 1 : 0);
