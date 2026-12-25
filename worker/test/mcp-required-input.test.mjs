import assert from 'node:assert/strict';
import test from 'node:test';
import { handleMcp } from '../mcp.js';

const call = (id, name, args) => ({
  jsonrpc: '2.0', id, method: 'tools/call',
  params: { name, ...(args === undefined ? {} : { arguments: args }) },
});

function send(body, dispatch, onEvent = () => {}, ask = false) {
  const req = new Request('https://router.test/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return handleMcp(req, dispatch, onEvent, ask);
}

const parse = (result) => JSON.parse(result.content[0].text);
const unexpectedDispatch = () => assert.fail('Invalid input reached dispatch');

for (const [label, args, fields, shape] of [
  ['omitted arguments', undefined, 'value, from, to', 'empty_args'],
  ['an empty object', {}, 'value, from, to', 'empty_args'],
  ['a null argument object', null, 'value, from, to', 'empty_args'],
  ['partial arguments', { value: 1, to: 'mi' }, 'from', 'has_args'],
  ['blank and null fields', { value: 0, from: '', to: null }, 'from, to', 'has_args'],
]) {
  test(`required-input error for ${label} stays readable to MCP clients`, async () => {
    const events = [];
    const res = await send(call(1, 'convert_units', args), unexpectedDispatch, (event) => events.push(event));
    assert.equal(res.status, 200);
    const rpc = await res.json();
    assert.equal(rpc.id, 1);
    assert.equal(rpc.error, undefined);
    assert.equal(rpc.result.isError, true);
    const body = parse(rpc.result);
    assert.equal(body.status, 400);
    assert.equal(body.error, `missing required argument: ${fields}`);
    assert.match(body.how_to_fix, /tools\/list/);
    assert.match(body.note, /no daily rate limit was used/);
    assert.ok(events.includes('toolerr:convert_units:4xx'));
    assert.ok(events.includes(`toolerrargs:convert_units:${shape}`));
  });
}

test('ask-mode tool names still return the clear missing-input result', async () => {
  const res = await send(call(1, 'find_a_free_api_for_my_task'), unexpectedDispatch, undefined, true);
  const { result } = await res.json();
  assert.equal(res.status, 200);
  assert.equal(result.isError, true);
  assert.equal(parse(result).status, 400);
  assert.equal(parse(result).error, 'missing required argument: need');
});

test('a mixed batch preserves a missing-input error, zero value, and no-input tool', async () => {
  const seen = [];
  const res = await send([
    call(1, 'convert_units', {}),
    call(2, 'convert_units', { value: 0, from: 'km', to: 'mi' }),
    call(3, 'catalog'),
  ], (url) => {
    seen.push(url);
    return Response.json({ ok: true });
  });
  assert.equal(res.status, 200);
  const [invalid, valid, noInput] = await res.json();
  assert.deepEqual([invalid.id, valid.id, noInput.id], [1, 2, 3]);
  assert.equal(invalid.result.isError, true);
  assert.equal(parse(invalid.result).status, 400);
  for (const rpc of [valid, noInput]) {
    assert.equal(rpc.result.isError, false);
    assert.equal(parse(rpc.result).ok, true);
    assert.equal(parse(rpc.result).status, undefined);
  }
  assert.deepEqual(seen.sort(), ['/v1/catalog', '/v1/convert-units?value=0&from=km&to=mi']);
});
