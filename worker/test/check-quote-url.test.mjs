import assert from 'node:assert/strict';
import test from 'node:test';
import { handleCheckQuote } from '../extras.js';
import { handleMcp } from '../mcp.js';

const quotePath = 'https://router.test/v1/check-quote';
const quote = 'The gauge reads 10';
const quoteRequest = (body) => new Request(quotePath, { method: 'POST', body: JSON.stringify(body) });

async function callQuote(args, events) {
  const request = new Request('https://router.test/mcp', {
    method: 'POST',
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'check_quote', arguments: args } }),
  });
  const res = await handleMcp(request, (path, init) => {
    assert.equal(path, '/v1/check-quote');
    return handleCheckQuote(new Request(quotePath, init));
  }, (event) => events.push(event));
  const { result } = await res.json();
  return { status: res.status, isError: result.isError, payload: JSON.parse(result.content[0].text) };
}

test('an invalid URL is a client error, not a gateway error', async () => {
  const response = await handleCheckQuote(quoteRequest({ quote, url: 'not a URL' }));
  assert.equal(response.status, 400);
  assert.equal((await response.json()).error, 'could not fetch url: invalid url');
});

test('invalid URL signals an error to the MCP client without becoming a 5xx metric', async () => {
  const events = [];
  const r = await callQuote({ quote, url: 'not a URL' }, events);
  assert.equal(r.status, 200);
  assert.equal(r.isError, true);
  assert.equal(r.payload.error, 'could not fetch url: invalid url');
  assert.ok(events.includes('toolerr:check_quote:4xx'));
  assert.ok(!events.includes('toolerr:check_quote:5xx'));
  assert.ok(events.includes('toolerrargs:check_quote:has_args'));
});

test('text mode still matches a quote and quote-only still needs a source', async () => {
  const ok = await handleCheckQuote(quoteRequest({ quote, text: `Start. ${quote}. End.` }));
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).verdict, 'exact');
  const missing = await handleCheckQuote(quoteRequest({ quote }));
  assert.equal(missing.status, 400);
  assert.equal((await missing.json()).error, 'provide text or url');
});

test('upstream failures stay 502 and the local quota remains 429', async (t) => {
  const old = Object.getOwnPropertyDescriptor(globalThis, 'caches');
  t.after(() => {
    if (old) Object.defineProperty(globalThis, 'caches', old);
    else delete globalThis.caches;
  });
  let used = 0;
  Object.defineProperty(globalThis, 'caches', { configurable: true, value: { default: {
    match: async () => new Response(String(used)), put: async () => {},
  } } });
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 404 }));
  const body = { quote, url: 'https://example.test/quote' };
  const upstream = await handleCheckQuote(quoteRequest(body));
  assert.equal(upstream.status, 502);
  assert.equal(fetch.mock.callCount(), 1);
  used = 30;
  const quota = await handleCheckQuote(quoteRequest(body));
  assert.equal(quota.status, 429);
  assert.equal(fetch.mock.callCount(), 1);
});
