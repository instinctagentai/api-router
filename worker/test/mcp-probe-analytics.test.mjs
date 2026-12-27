import assert from 'node:assert/strict';
import test from 'node:test';
import { handleMcp } from '../mcp.js';
import { summarize } from '../analytics.js';

const indexName = '__mcp_index_nonexistent__';
const authName = '__verifymcp_auth_probe_0123456789abcdef__';
const call = (id, name) => ({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: {} } });
const knownEvents = ['probe:index_nonexistent', 'probe:auth_probe'];
const endpoint = 'https://router.test/mcp';

async function run(body, ask = false) {
  const events = [];
  const dispatches = [];
  const request = new Request(endpoint, { method: 'POST', body: JSON.stringify(body) });
  const reply = await handleMcp(request, (path) => {
    dispatches.push(path);
    return Response.json({ ok: true });
  }, (event) => events.push(event), ask);
  return { status: reply.status, reply: await reply.json(), events, dispatches };
}

for (const [ask, name] of [[false, indexName], [true, authName]]) {
  test(`known probe signature logs one label without tool or unknown counters (${ask ? 'ask' : 'normal'} mode)`, async () => {
    const got = await run(call(7, name), ask);
    assert.equal(got.status, 200);
    assert.deepEqual(got.reply, { jsonrpc: '2.0', id: 7, error: { code: -32602, message: 'unknown tool' } });
    assert.deepEqual(got.dispatches, []);
    assert.deepEqual(got.events, [knownEvents[+ask]]);
  });
}

test('lookalikes and unrelated unknown names still follow existing metrics', async () => {
  const names = [`${authName}suffix`, `${authName}\n`, '__verifymcp_auth_probe_short__', 'not_a_tool'];
  const got = await run(names.map((name, i) => call(i, name)));
  assert.ok(got.reply.every((item) => item.error.code === -32602));
  assert.equal(got.events.filter((key) => key.startsWith('tool:')).length, 4);
  assert.equal(got.events.filter((key) => key.startsWith('unknown_tool:')).length, 4);
  assert.ok(!got.events.some((key) => key.startsWith('probe:')));
});

test('mixed batch keeps genuine tool successes and empty-input errors counted', async () => {
  const got = await run([call(1, indexName), call(2, 'catalog'), call(3, 'convert_units')]);
  assert.equal(got.reply[0].error.code, -32602);
  assert.equal(got.reply[1].result.isError, false);
  assert.equal(got.reply[2].result.isError, true);
  assert.deepEqual(got.dispatches, ['/v1/catalog']);
  assert.deepEqual(got.events, ['probe:index_nonexistent', 'tool:catalog', 'tool:convert_units', 'toolerr:convert_units:4xx', 'toolerrargs:convert_units:empty_args']);
});

test('day and window summaries separate new labels without rewriting history', () => {
  const old = { [`tool:${indexName}`]: 2, 'unknown_tool:invalid': 2 };
  const newer = { 'probe:index_nonexistent': 1, 'probe:auth_probe': 2, 'tool:catalog': 5 };
  const summary = summarize({ by_day: { '2026-12-24': { 'mcp:outside': old }, '2026-12-25': { 'mcp:outside': newer } }, totals: { 'mcp:outside': { ...old, ...newer } } });
  assert.equal(summary.totals.tool_calls, 7);
  assert.equal(summary.totals.known_probe_calls, 3);
  assert.deepEqual(summary.totals.known_probes_by_kind, { auth_probe: 2, index_nonexistent: 1 });
  assert.deepEqual(summary.per_day.map((day) => [day.tool_calls, day.known_probe_calls]), [[5, 3], [2, 0]]);
  assert.equal(summary.totals.unknown_tool_names.invalid, 2);
});
