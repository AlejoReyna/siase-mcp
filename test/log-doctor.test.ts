import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import { collectDoctorChecks } from '../src/cli.js';
import { startHost } from '../src/host.js';
import { installNativeHost } from '../src/install.js';
import { appendAuditLog, getAuditLogPath, readRecentAuditEntries, readRecentAuditLines } from '../src/log.js';
import { createMcpServer } from '../src/server.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';

describe('log de auditoría y doctor', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      if (fn) await fn();
    }
  });

  function mkHome(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'siase-mcp-log-'));
    cleanups.push(async () => fs.rmSync(dir, { recursive: true, force: true }));
    return dir;
  }

  it('registra llamadas sin guardar valores de argumentos ni de respuesta y rota al superar el límite', async () => {
    const home = mkHome();
    const secretSubject = 'MATERIA_SECRETA_999';
    const secretGrade = 98.42;

    const server = createMcpServer({ homeDir: home });
    const client = new Client({ name: 'audit-test', version: '0.1.0' });
    const [ct, st] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(st), client.connect(ct)]);
    cleanups.push(async () => {
      await client.close();
      await server.close();
    });

    await client.callTool({ name: 'get_schedule', arguments: { day: 'lun' } });
    await client.callTool({
      name: 'what_if_average',
      arguments: { grades: [{ subject: secretSubject, grade: secretGrade }] }
    });

    const logPath = getAuditLogPath(home);
    const rawContent = fs.readFileSync(logPath, 'utf8');
    expect(rawContent).not.toContain(secretSubject);
    expect(rawContent).not.toContain('lun');
    expect(rawContent).not.toContain(String(secretGrade));

    const entries = readRecentAuditEntries(50, home);
    expect(entries).toHaveLength(2);
    expect(Object.keys(entries[0]).sort()).toEqual(['args_keys', 'ms', 'ok', 'tool', 'ts']);
    expect(Object.keys(entries[1]).sort()).toEqual(['args_keys', 'ms', 'ok', 'tool', 'ts']);
    expect(entries[0]).toMatchObject({ tool: 'get_schedule', args_keys: ['day'], ok: false });
    expect(entries[1]).toMatchObject({ tool: 'what_if_average', args_keys: ['grades'], ok: false });

    const formatted = readRecentAuditLines(50, home);
    expect(formatted[0]).toContain('get_schedule');
    expect(formatted[0]).toContain('args=[day]');

    // Prueba de rotación con límite pequeño (100 bytes)
    appendAuditLog({ tool: 'get_notices', args_keys: ['limit'], ok: true, ms: 5 }, home, 100);
    expect(fs.existsSync(`${logPath}.1`)).toBe(true);
    expect(readRecentAuditEntries(50, home)).toHaveLength(1);
  });

  it('doctor reporta fallos con sugerencias y todo ✓ cuando está instalado y conectado', async () => {
    const home = mkHome();
    const platform: NodeJS.Platform = process.platform === 'win32' ? 'darwin' : process.platform;

    // Sin instalar: debe reportar fallos con sugerencias
    const broken = await collectDoctorChecks(home, platform);
    expect(broken.some((c) => !c.ok && Boolean(c.suggestion))).toBe(true);

    // Instalar en un navegador detectado + levantar host vivo
    if (platform === 'darwin') {
      fs.mkdirSync(path.join(home, 'Library', 'Application Support', 'Google', 'Chrome'), { recursive: true });
    } else {
      fs.mkdirSync(path.join(home, '.config', 'google-chrome'), { recursive: true });
    }

    installNativeHost({
      extensionId: 'abcdefghijklmnopabcdefghijklmnop',
      homeDir: home,
      platform
    });

    const extIn = new PassThrough();
    const extOut = new PassThrough();
    const socketPath =
      process.platform === 'win32'
        ? `\\\\.\\pipe\\siase-mcp-doc-${Date.now()}`
        : path.join(home, '.siase-mcp', 'bridge.sock');
    const host = await startHost({
      input: extIn,
      output: extOut,
      homeDir: home,
      socketPath,
      platform: process.platform
    });
    cleanups.push(() => host.close());

    const healthy = await collectDoctorChecks(home, platform, socketPath);
    expect(healthy.every((c) => c.ok)).toBe(true);
  });
});
