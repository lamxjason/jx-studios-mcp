#!/usr/bin/env node
import { parseBridgeCliArgs, startMcpBridge } from '../src/bridge.mjs';

const config = parseBridgeCliArgs(process.argv.slice(2), process.env);

startMcpBridge(config).catch((err) => {
  process.stderr.write(
    `[jx-mcp] Fatal error: ${err instanceof Error ? err.message : String(err)}\n`,
  );
  process.exitCode = 1;
});
