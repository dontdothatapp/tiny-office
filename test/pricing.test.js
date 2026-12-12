'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { bucketKey, countsOf, costOf, readOverrides } = require('../lib/pricing');

const M = 1e6;
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} is not ${b}`);
// What one request costs, the way the ledger prices it.
function price(model, usage, overrides) {
  const { usd, unpriced } = costOf({ [bucketKey(model, usage)]: countsOf(usage) }, overrides);
  assert.deepEqual(unpriced, []);
  return usd;
}

test('each kind of token has its own price', () => {
  near(price('claude-opus-5-5', { input_tokens: M }), 4);
  near(price('claude-opus-5-5', { output_tokens: M }), 20);
  near(price('claude-opus-5-5', { cache_creation_input_tokens: M, cache_creation: { ephemeral_5m_input_tokens: M } }), 5);
  near(price('claude-opus-5-5', { cache_creation_input_tokens: M, cache_creation: { ephemeral_1h_input_tokens: M } }), 8);
  near(price('claude-opus-5-5', { cache_read_input_tokens: M }), 0.2);
  near(price('claude-fable-5-2', { output_tokens: M }), 40);
  near(price('claude-sonnet-5-5', { cache_read_input_tokens: M }), 0.1);
});

test('cache writes without a lifetime breakdown count as 5-minute writes', () => {
  near(price('claude-opus-5-5', { cache_creation_input_tokens: M }), 5);
});

test('web searches cost a cent each', () => {
  near(price('claude-opus-5-5', { server_tool_use: { web_search_requests: 3 } }), 0.03);
});

test('fast mode, US-only routing and long Haiku prompts are priced apart', () => {
  near(price('claude-opus-5-5', { output_tokens: M, speed: 'fast' }), 40);
  near(price('claude-opus-5-5', { output_tokens: M, inference_geo: 'us' }), 22);
  near(price('claude-opus-5-5', { output_tokens: M, speed: 'standard', inference_geo: 'not_available' }), 20);
  near(price('claude-haiku-5-5', { input_tokens: 100000 }), 0.01);
  near(price('claude-haiku-5-5', { input_tokens: 1, cache_read_input_tokens: 200000 }), (0.5 + 200000 * 0.05) / M);
  near(price('claude-opus-5-5', { input_tokens: M }), 4); // other models have no long-prompt price
});

test('dated and [1m] model ids price like the plain ones', () => {
  assert.equal(bucketKey('claude-haiku-4-5-20251001', {}), 'claude-haiku-4-5');
  assert.equal(bucketKey('claude-opus-5-5[1m]', {}), 'claude-opus-5-5');
  near(price('claude-haiku-4-5-20251001', { input_tokens: M }), 1);
});

test('a model without a known price is reported, not silently free', () => {
  const r = costOf({ 'claude-next-9': [M, 0, 0, 0, 0, 0], 'claude-opus-5-5': [M, 0, 0, 0, 0, 0] });
  near(r.usd, 4);
  assert.deepEqual(r.unpriced, ['claude-next-9']);
  assert.deepEqual(costOf({ 'claude-next-9': [0, 0, 0, 0, 0, 0] }).unpriced, [], 'nothing used, nothing missing');
});

test('prices Claude Code has cached cover new models and price changes', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tiny-office-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, '.claude.json');
  fs.writeFileSync(file, JSON.stringify({
    additionalModelCostsCache: {
      'claude-next-9-20270101': { inputTokens: 7, outputTokens: 35, promptCacheWriteTokens: 8.75, promptCacheWrite1hTokens: 14, promptCacheReadTokens: 0.7, fast: { inputTokens: 14, outputTokens: 70, promptCacheWriteTokens: 17.5, promptCacheWrite1hTokens: 28, promptCacheReadTokens: 1.4 } },
      'claude-broken-1': { inputTokens: 'free' },
    },
  }));
  const o = readOverrides(file);
  near(price('claude-next-9', { input_tokens: M }, o), 7);
  near(price('claude-next-9', { input_tokens: M, speed: 'fast' }, o), 14);
  assert.deepEqual(costOf({ 'claude-broken-1': [M, 0, 0, 0, 0, 0] }, o).unpriced, ['claude-broken-1']);
  assert.deepEqual(readOverrides(path.join(dir, 'missing.json')), {});
  fs.writeFileSync(file, '{"half');
  assert.deepEqual(readOverrides(file), {});
});
