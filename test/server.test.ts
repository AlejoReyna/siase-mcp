import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, describe, expect, it } from 'vitest';
import {
  computeWhatIfAverage,
  createMcpServer,
  NO_SOCKET_ERROR,
  setToolEnabled,
  type ServerOptions
} from '../src/server.js';

function createTempHome(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'siase-mcp-srv-'));
}

function startMockSocket(
  tmpHome: string,
  token: string,
  handler: (req: { tool: string; args: Record<string, unknown> }) => { ok: boolean; data?: unknown; error?: string }
): Promise<{ socketPath: string; close: () => Promise<void> }> {
  const dir = path.join(tmpHome, '.siase-mcp');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'token'), `${token}\n`, 'utf8');
  const socketPath =
    process.platform === 'win32'
      ? `\\\\.\\pipe\\siase-mcp-mock-${Date.now()}-${Math.random().toString(16).slice(2)}`
      : path.join(dir, 'bridge.sock');

  const server = net.createServer((conn) => {
    let raw = '';
    conn.on('data', (chunk) => {
      raw += chunk.toString('utf8');
      if (!raw.includes('\n')) return;
      const req = JSON.parse(raw.trim()) as { token: string; id: string; tool: string; args: Record<string, unknown> };
      if (req.token !== token) {
        conn.end(`${JSON.stringify({ id: req.id, ok: false, error: 'Token inválido' })}\n`);
        return;
      }
      const res = handler({ tool: req.tool, args: req.args });
      conn.end(`${JSON.stringify({ id: req.id, ...res })}\n`);
    });
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(socketPath, () =>
      resolve({
        socketPath,
        close: () => new Promise<void>((done) => server.close(() => done()))
      })
    );
  });
}

async function connectClient(options: ServerOptions): Promise<{ client: Client; close: () => Promise<void> }> {
  const server = createMcpServer(options);
  const client = new Client({ name: 'test-client', version: '0.1.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return {
    client,
    close: async () => {
      await client.close();
      await server.close();
    }
  };
}

describe('servidor MCP (server.ts)', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      if (fn) await fn();
    }
  });

  it('oculta las herramientas OFF en tools/list y las muestra tras enable', async () => {
    const tmpHome = createTempHome();
    cleanups.push(async () => fs.rmSync(tmpHome, { recursive: true, force: true }));

    const { client, close } = await connectClient({ homeDir: tmpHome });
    cleanups.push(close);

    const initial = await client.listTools();
    expect(initial.tools.map((t) => t.name)).toEqual([
      'get_next_class',
      'get_schedule',
      'get_notices',
      'get_nexus_courses',
      'get_nexus_activities',
      'get_nexus_activity_detail'
    ]);

    setToolEnabled('get_kardex_summary', true, tmpHome);
    setToolEnabled('what_if_average', true, tmpHome);

    const updated = await client.listTools();
    expect(updated.tools.map((t) => t.name)).toEqual([
      'get_next_class',
      'get_schedule',
      'get_notices',
      'get_nexus_courses',
      'get_nexus_activities',
      'get_nexus_activity_detail',
      'get_kardex_summary',
      'what_if_average'
    ]);

    const disabledCall = await client.callTool({ name: 'get_grades', arguments: {} });
    expect(disabledCall.isError).toBe(true);
    expect((disabledCall.content as Array<{ text: string }>)[0].text).toContain('desactivada');
  });

  it('responde error claro cuando no hay socket disponible', async () => {
    const tmpHome = createTempHome();
    cleanups.push(async () => fs.rmSync(tmpHome, { recursive: true, force: true }));

    const { client, close } = await connectClient({ homeDir: tmpHome });
    cleanups.push(close);

    const res = await client.callTool({ name: 'get_next_class', arguments: {} });
    expect(res.isError).toBe(true);
    expect((res.content as Array<{ text: string }>)[0].text).toBe(NO_SOCKET_ERROR);
  });

  it('valida con zod todos los inputs (casos válidos e inválidos)', async () => {
    const tmpHome = createTempHome();
    cleanups.push(async () => fs.rmSync(tmpHome, { recursive: true, force: true }));

    setToolEnabled('get_kardex_summary', true, tmpHome);
    setToolEnabled('get_grades', true, tmpHome);
    setToolEnabled('get_nexus_grades', true, tmpHome);
    setToolEnabled('what_if_average', true, tmpHome);

    const mock = await startMockSocket(tmpHome, 'tok-test', ({ tool, args }) => ({
      ok: true,
      data: { echoedTool: tool, echoedArgs: args }
    }));
    cleanups.push(mock.close);

    const { client, close } = await connectClient({ homeDir: tmpHome, socketPath: mock.socketPath });
    cleanups.push(close);

    // Casos válidos
    const validCalls = [
      { name: 'get_next_class', arguments: {} },
      { name: 'get_schedule', arguments: {} },
      { name: 'get_schedule', arguments: { day: 'mie' } },
      { name: 'get_notices', arguments: {} },
      { name: 'get_notices', arguments: { limit: 10 } },
      { name: 'get_nexus_courses', arguments: {} },
      { name: 'get_nexus_activities', arguments: {} },
      { name: 'get_nexus_activities', arguments: { courseId: 101, status: 'all', upcomingDays: 14 } },
      { name: 'get_nexus_activity_detail', arguments: { activityId: 1, courseId: 101 } },
      { name: 'get_kardex_summary', arguments: {} },
      { name: 'get_grades', arguments: {} },
      { name: 'get_grades', arguments: { semester: 4 } },
      { name: 'get_nexus_grades', arguments: {} },
      { name: 'get_nexus_grades', arguments: { courseId: 101 } },
      { name: 'what_if_average', arguments: { grades: [{ subject: 'Redes', grade: 95 }] } }
    ];
    for (const call of validCalls) {
      const r = await client.callTool(call);
      expect(r.isError, `debió aceptar ${call.name}`).toBe(false);
    }

    // Verifica que get_notices aplica default limit=5
    const defaultNotices = await client.callTool({ name: 'get_notices', arguments: {} });
    expect(JSON.parse((defaultNotices.content as Array<{ text: string }>)[0].text)).toEqual({
      echoedTool: 'get_notices',
      echoedArgs: { limit: 5 }
    });

    // Casos inválidos
    const invalidCalls = [
      { name: 'get_next_class', arguments: { extra: 1 } },
      { name: 'get_schedule', arguments: { day: 'dom' } },
      { name: 'get_notices', arguments: { limit: 0 } },
      { name: 'get_notices', arguments: { limit: 25 } },
      { name: 'get_notices', arguments: { limit: 2.5 } },
      { name: 'get_nexus_courses', arguments: { extra: true } },
      { name: 'get_nexus_activities', arguments: { status: 'overdue' } },
      { name: 'get_nexus_activities', arguments: { upcomingDays: 120 } },
      { name: 'get_nexus_activities', arguments: { courseId: -1 } },
      { name: 'get_nexus_activity_detail', arguments: {} },
      { name: 'get_nexus_activity_detail', arguments: { activityId: 0 } },
      { name: 'get_kardex_summary', arguments: { foo: 'bar' } },
      { name: 'get_grades', arguments: { semester: 0 } },
      { name: 'get_grades', arguments: { semester: '3' } },
      { name: 'get_nexus_grades', arguments: { courseId: 0 } },
      { name: 'what_if_average', arguments: { grades: [] } },
      { name: 'what_if_average', arguments: { grades: [{ subject: '', grade: 90 }] } },
      { name: 'what_if_average', arguments: { grades: [{ subject: 'Mate', grade: 105 }] } },
      { name: 'what_if_average', arguments: { grades: [{ subject: 'Mate', grade: -5 }] } }
    ];
    for (const call of invalidCalls) {
      const r = await client.callTool(call);
      expect(r.isError, `debió rechazar ${call.name} ${JSON.stringify(call.arguments)}`).toBe(true);
      expect((r.content as Array<{ text: string }>)[0].text).toContain('Argumentos inválidos');
    }
  });

  it('calcula what_if_average localmente y proyecta sobre kardex cuando está habilitado', async () => {
    expect(
      computeWhatIfAverage([
        { subject: 'Álgebra', grade: 90 },
        { subject: 'Física', grade: 80 }
      ])
    ).toEqual({
      projectedAverage: 85,
      gradesAverage: 85,
      addedCount: 2,
      currentAverage: null,
      approvedCount: 0,
      basedOnKardex: false
    });

    expect(
      computeWhatIfAverage(
        [
          { subject: 'Redes', grade: 100 },
          { subject: 'Compiladores', grade: 94 }
        ],
        { average: 88, approvedCount: 20 }
      )
    ).toEqual({
      projectedAverage: 88.82,
      gradesAverage: 97,
      addedCount: 2,
      currentAverage: 88,
      approvedCount: 20,
      basedOnKardex: true
    });

    // Vía MCP con kardex habilitado y mock de socket
    const tmpHome = createTempHome();
    cleanups.push(async () => fs.rmSync(tmpHome, { recursive: true, force: true }));
    setToolEnabled('what_if_average', true, tmpHome);
    setToolEnabled('get_kardex_summary', true, tmpHome);

    const mock = await startMockSocket(tmpHome, 'tok-kardex', () => ({
      ok: true,
      data: { average: 85, approvedCount: 10 }
    }));
    cleanups.push(mock.close);

    const { client, close } = await connectClient({ homeDir: tmpHome, socketPath: mock.socketPath });
    cleanups.push(close);

    const res = await client.callTool({
      name: 'what_if_average',
      arguments: { grades: [{ subject: 'Sistemas Operativos', grade: 96 }] }
    });
    expect(res.isError).toBe(false);
    expect(JSON.parse((res.content as Array<{ text: string }>)[0].text)).toEqual({
      projectedAverage: 86,
      gradesAverage: 96,
      addedCount: 1,
      currentAverage: 85,
      approvedCount: 10,
      basedOnKardex: true
    });
  });
});
