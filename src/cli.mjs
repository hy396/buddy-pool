#!/usr/bin/env node
import path from 'node:path';
import process from 'node:process';

import { loadConfig } from './config.mjs';
import { createGatewayServer, listen } from './server.mjs';

function usage() {
  return `wb2claude — WorkBuddy → Claude gateway

Usage: node src/cli.mjs [--config <path>]

Environment overrides:
  WB2CLAUDE_CONFIG        config path (default: ./config.json)
  WB2CLAUDE_LISTEN        e.g. 127.0.0.1:8787
  WB2CLAUDE_API_KEY       inbound bearer / x-api-key
  WB2CLAUDE_UPSTREAM_URL  e.g. http://127.0.0.1:7863
  WB2CLAUDE_UPSTREAM_KEY  WorkBuddy2API api_key
  WB2CLAUDE_TIMEOUT_MS    upstream timeout
`;
}

function parseArgs(argv) {
  let configPath = process.env.WB2CLAUDE_CONFIG || 'config.json';
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--config' || arg === '-c') {
      configPath = argv[++i] || '';
      if (!configPath) throw new Error('--config needs a path');
    } else if (arg === '--help' || arg === '-h') {
      console.log(usage());
      process.exit(0);
    } else {
      throw new Error(`unknown argument: ${arg}\n\n${usage()}`);
    }
  }
  return { configPath: path.resolve(process.cwd(), configPath) };
}

async function main() {
  const { configPath } = parseArgs(process.argv.slice(2));
  const config = loadConfig(configPath);
  const server = createGatewayServer(config);
  const addr = await listen(server, config.listen);
  const host = addr.address === '::' || addr.address === '0.0.0.0' ? '127.0.0.1' : addr.address;

  console.log(`[wb2claude] listening on http://${host}:${addr.port}`);
  console.log(`[wb2claude] upstream   ${config.upstream.base_url}`);
  console.log(`[wb2claude] models     ${config.models.map((m) => `${m.id}→${m.upstream_model}`).join(', ')}`);
  console.log(`[wb2claude] auth       ${config.api_key ? 'bearer / x-api-key (configured)' : 'DISABLED (api_key is empty)'}`);

  let closing = false;
  const shutdown = (signal) => {
    if (closing) return;
    closing = true;
    console.log(`[wb2claude] ${signal} received, shutting down…`);
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 3000).unref();
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

main().catch((err) => {
  console.error(`[wb2claude] fatal: ${err && err.stack ? err.stack : err}`);
  process.exit(1);
});
