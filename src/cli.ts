#!/usr/bin/env node
// Punto de entrada de la CLI de siase-mcp.
import { runHost } from './host.js';
import { runServer } from './server.js';
import { installNativeHost, uninstallNativeHost } from './install.js';
import { readRecentAuditLines } from './log.js';

export const VERSION = '0.1.0';

async function main(): Promise<void> {
  const [command] = process.argv.slice(2);
  if (command === 'host') {
    await runHost();
    return;
  }
  if (command === 'serve') {
    await runServer();
    return;
  }
  if (command === 'install') {
    installNativeHost();
    return;
  }
  if (command === 'uninstall') {
    uninstallNativeHost();
    return;
  }
  if (command === 'log') {
    for (const line of readRecentAuditLines()) {
      process.stdout.write(`${line}\n`);
    }
    return;
  }
  process.stderr.write(`siase-mcp v${VERSION}\n`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  void main();
}
