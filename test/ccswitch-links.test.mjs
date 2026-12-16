import test from 'node:test';
import assert from 'node:assert/strict';

import { buildCcSwitchLinks, defaultCcSwitchSelection, CCSWITCH_PROVIDER_NAME } from '../src/ccswitch-links.mjs';

function parseLink(link) {
  const url = new URL(link.href);
  assert.equal(url.protocol, 'ccswitch:');
  assert.equal(url.hostname, 'v1');
  assert.equal(url.pathname, '/import');
  return url.searchParams;
}

test('ccswitch deep links: default mapping includes CN + global free models', () => {
  const config = {
    default_upstream_model: 'cn:deepseek-v4.1-flash',
    models: [
      { id: 'claude-sonnet-4-5', upstream_model: 'cn:deepseek-v4.1-flash' },
      { id: 'claude-opus-4-5', upstream_model: 'cn:deepseek-v4-pro' },
      { id: 'claude-haiku-4-5', upstream_model: 'cn:hy4flash-free' },
    ],
  };
  const selection = defaultCcSwitchSelection(config);
  assert.deepEqual(selection, {
    defaultModel: 'cn:deepseek-v4.1-flash',
    sonnet: 'global:deepseek-v4.1-flash',
    opus: 'cn:deepseek-v4.1-flash',
    haiku: 'global:hy4flash-free',
    fable: 'cn:hy4flash-free',
    codex: 'cn:deepseek-v4.1-flash',
    workbuddy: 'cn:deepseek-v4.1-flash',
  });

  const built = buildCcSwitchLinks({
    baseUrl: 'http://127.0.0.1:7863/',
    apiKey: 'sk-up',
    selection,
  });
  assert.equal(built.providerName, CCSWITCH_PROVIDER_NAME);
  assert.equal(built.links.length, 2);

  const claude = parseLink(built.links.find((l) => l.id === 'claude'));
  assert.equal(claude.get('resource'), 'provider');
  assert.equal(claude.get('app'), 'claude');
  assert.equal(claude.get('name'), CCSWITCH_PROVIDER_NAME);
  assert.equal(claude.get('endpoint'), 'http://127.0.0.1:7863');
  assert.equal(claude.get('apiKey'), 'sk-up');
  assert.equal(claude.get('apiFormat'), 'openai_chat');
  assert.equal(claude.get('model'), 'cn:deepseek-v4.1-flash');
  assert.equal(claude.get('sonnetModel'), 'global:deepseek-v4.1-flash');
  assert.equal(claude.get('opusModel'), 'cn:deepseek-v4.1-flash');
  assert.equal(claude.get('haikuModel'), 'global:hy4flash-free');
  assert.equal(claude.get('fableModel'), 'cn:hy4flash-free');
});

test('ccswitch selection: saved config.ccswitch wins over defaults, request overrides win over saved', () => {
  const config = { ccswitch: { sonnet: 'cn:custom-sonnet', haiku: 'cn:custom-haiku' } };
  const selection = defaultCcSwitchSelection(config);
  assert.equal(selection.sonnet, 'cn:custom-sonnet');
  assert.equal(selection.haiku, 'cn:custom-haiku');
  // 未保存的字段回落到内置默认（国服 + 国际服免费模型）
  assert.equal(selection.opus, 'cn:deepseek-v4.1-flash');
  assert.equal(selection.defaultModel, 'cn:deepseek-v4.1-flash');

  const overridden = defaultCcSwitchSelection(config, { sonnet: 'cn:override' });
  assert.equal(overridden.sonnet, 'cn:override');
  assert.equal(overridden.haiku, 'cn:custom-haiku');
});

test('ccswitch deep links: Codex uses openai_chat with model catalog and no WorkBuddy link', () => {
  const built = buildCcSwitchLinks({
    baseUrl: 'http://127.0.0.1:7863',
    apiKey: 'sk-up',
    selection: { defaultModel: 'cn:deepseek-v4.1-flash', codex: 'cn:deepseek-v4-pro', workbuddy: 'cn:hy4flash-free' },
  });

  const codex = parseLink(built.links.find((l) => l.id === 'codex'));
  assert.equal(codex.get('app'), 'codex');
  assert.equal(codex.get('apiFormat'), 'openai_chat');
  assert.equal(codex.get('endpoint'), 'http://127.0.0.1:7863');
  assert.equal(codex.get('model'), 'cn:deepseek-v4-pro');
  assert.equal(codex.get('configFormat'), 'toml');
  const codexConfig = Buffer.from(codex.get('config'), 'base64').toString('utf8');
  assert.doesNotMatch(codexConfig, /model_reasoning_effort/);
  assert.match(codexConfig, /model_catalog_url = "http:\/\/127\.0\.0\.1:7863\/v1\/models"/);


});
