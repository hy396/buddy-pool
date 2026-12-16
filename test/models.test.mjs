import test from 'node:test';
import assert from 'node:assert/strict';

import { createModelRegistry } from '../src/models.mjs';
import { GatewayError } from '../src/errors.mjs';

const registry = createModelRegistry({
  models: [
    { id: 'claude-sonnet-4-5', upstream_model: 'cn:deepseek-v4.1-flash', display_name: 'Sonnet', description: 'd' },
    { id: 'claude-opus-4-5', upstream_model: 'cn:deepseek-v4-pro', display_name: 'Opus', description: '' },
  ],
  model_prefixes: [
    { prefix: 'claude-opus', upstream_model: 'cn:deepseek-v4-pro' },
    { prefix: 'claude-sonnet', upstream_model: 'cn:deepseek-v4.1-flash' },
    { prefix: 'claude', upstream_model: 'cn:deepseek-v4.1-flash' },
  ],
  default_upstream_model: 'cn:deepseek-v4.1-flash',
});

test('model registry: alias, longest prefix, passthrough, default', () => {
  assert.equal(registry.resolve('claude-sonnet-4-5').matched, 'alias');
  assert.equal(registry.resolve('claude-sonnet-4-5-20250929').matched, 'prefix');
  assert.equal(registry.resolve('claude-sonnet-4-5-20250929').upstreamModel, 'cn:deepseek-v4.1-flash');
  assert.equal(registry.resolve('claude-opus-4-6').upstreamModel, 'cn:deepseek-v4-pro');
  assert.equal(registry.resolve('cn:glm-5.3').matched, 'passthrough');
  assert.equal(registry.resolve('raw:cn:glm-5.3').upstreamModel, 'cn:glm-5.3');
  assert.equal(registry.resolve('something-else').matched, 'default');
  assert.throws(() => registry.resolve(''), GatewayError);
});

test('model registry: list shape for Claude Code gateway model discovery', () => {
  const list = registry.list();
  assert.equal(list.length, 2);
  assert.deepEqual(list[0], {
    type: 'model',
    id: 'claude-sonnet-4-5',
    display_name: 'Sonnet',
    description: 'd',
    created_at: '2026-01-01T00:00:00Z',
  });
  assert.equal(registry.get('claude-sonnet-4-5').id, 'claude-sonnet-4-5');
  assert.equal(registry.get('nope'), null);
});
