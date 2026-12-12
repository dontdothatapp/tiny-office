'use strict';
// What tokens would cost at Anthropic's list prices for the API.
// Source: https://platform.claude.com/docs/en/about-claude/pricing (checked 2026-12-12).
// Claude Code caches its own copy of these prices; readOverrides() uses it so that
// new models and price changes don't have to wait for a Tiny Office update.

const fs = require('fs');

// US dollars per million tokens: input, output, 5-minute cache write, 1-hour cache write, cache read.
const PRICES = {
  'claude-fable-5-2': { base: [8, 40, 10, 16, 0.2], fast: [16, 80, 20, 32, 0.4] },
  'claude-fable-5-1': { base: [10, 50, 12.5, 20, 0.25] },
  'claude-fable-5': { base: [10, 50, 12.5, 20, 1] },
  'claude-opus-5-5': { base: [4, 20, 5, 8, 0.2], fast: [8, 40, 10, 16, 0.4] },
  'claude-opus-5': { base: [5, 25, 6.25, 10, 0.5], fast: [10, 50, 12.5, 20, 1] },
  'claude-opus-4-8': { base: [5, 25, 6.25, 10, 0.5] },
  'claude-opus-4-7': { base: [5, 25, 6.25, 10, 0.5] },
  'claude-opus-4-6': { base: [5, 25, 6.25, 10, 0.5] },
  'claude-opus-4-5': { base: [5, 25, 6.25, 10, 0.5] },
  'claude-opus-4-1': { base: [15, 75, 18.75, 30, 1.5] },
  'claude-sonnet-5-5': { base: [2, 10, 2.5, 4, 0.1] },
  'claude-sonnet-5': { base: [2, 10, 2.5, 4, 0.2] },
  'claude-sonnet-4-6': { base: [3, 15, 3.75, 6, 0.3] },
  'claude-sonnet-4-5': { base: [3, 15, 3.75, 6, 0.3] },
  'claude-haiku-5-5': { base: [0.1, 0.5, 0.125, 0.2, 0.01], long: [0.5, 2.5, 0.625, 1, 0.05] },
  'claude-haiku-4-5': { base: [1, 5, 1.25, 2, 0.1] },
};
// Models that charge more for a request whose whole prompt is longer than this.
const LONG_PROMPT = { 'claude-haiku-5-5': 100000 };
const WEB_SEARCH_USD = 0.01;
const US_ONLY = 1.1; // requests pinned to US-only inference

const num = (x) => (Number.isFinite(x) && x > 0 ? x : 0);

function plainId(model) {
  return String(model || '').replace(/\[.*?\]$/, '').replace(/-\d{8}$/, '');
}

/** The tokens of one request: [input, output, 5m cache write, 1h cache write, cache read, web searches]. */
function countsOf(usage) {
  const u = usage || {};
  const hour = num(u.cache_creation && u.cache_creation.ephemeral_1h_input_tokens);
  const written = Math.max(num(u.cache_creation_input_tokens), hour);
  return [
    num(u.input_tokens), num(u.output_tokens), written - hour, hour, num(u.cache_read_input_tokens),
    num(u.server_tool_use && u.server_tool_use.web_search_requests),
  ];
}

/** Requests with the same key are charged at the same rates, so their tokens can be added up. */
function bucketKey(model, usage) {
  const id = plainId(model);
  const u = usage || {};
  let key = id;
  if (u.speed === 'fast') key += ':fast';
  if (LONG_PROMPT[id]) {
    const [input, , w5, w1h, read] = countsOf(u);
    if (input + w5 + w1h + read > LONG_PROMPT[id]) key += ':long';
  }
  if (u.inference_geo === 'us') key += ':us';
  return key;
}

/** The API price of a set of buckets, and the models we have no price for. */
function costOf(buckets, overrides = {}) {
  let usd = 0;
  const unpriced = new Set();
  for (const [key, counts] of Object.entries(buckets)) {
    const [id, ...flags] = key.split(':');
    usd += num(counts[5]) * WEB_SEARCH_USD;
    const tokens = counts.slice(0, 5);
    if (!tokens.some((n) => n > 0)) continue;
    const price = overrides[id] || PRICES[id];
    if (!price) {
      unpriced.add(id);
      continue;
    }
    const rates = (flags.includes('fast') && price.fast) || (flags.includes('long') && price.long) || price.base;
    const sum = tokens.reduce((n, count, i) => n + count * rates[i], 0) / 1e6;
    usd += flags.includes('us') ? sum * US_ONLY : sum;
  }
  return { usd, unpriced: [...unpriced] };
}

function ratesFrom(o) {
  if (!o || typeof o !== 'object') return null;
  const r = [o.inputTokens, o.outputTokens, o.promptCacheWriteTokens, o.promptCacheWrite1hTokens, o.promptCacheReadTokens];
  return r.every((x) => Number.isFinite(x) && x >= 0) ? r : null;
}

/** The prices Claude Code has cached in its .claude.json ({} if there are none). */
function readOverrides(file) {
  const out = {};
  try {
    const cache = JSON.parse(fs.readFileSync(file, 'utf8')).additionalModelCostsCache;
    for (const [model, o] of Object.entries(cache || {})) {
      const base = ratesFrom(o);
      if (base) out[plainId(model)] = { base, fast: ratesFrom(o.fast), long: ratesFrom(o.longPrompt) };
    }
  } catch (_) {
    /* no file, or caught mid-write */
  }
  return out;
}

module.exports = { bucketKey, countsOf, costOf, readOverrides };
