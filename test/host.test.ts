import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import {
  encodeNativeMessage,
  MAX_NATIVE_MESSAGE_BYTES,
  NativeMessageDecoder,
  startHost,
  type RunningHost
} from '../src/host.js';

function sendSocketLine(socketPath: string, payload: unknown): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const client = net.createConnection(socketPath, () => {
      client.write(`${JSON.stringify(payload)}\n`);
    });
    let raw = '';
    client.on('data', (chunk) => {
      raw += chunk.toString('utf8');
    });
    client.on('end', () => {
      try {
        resolve(JSON.parse(raw.trim()) as Record<string, unknown>);
      } catch (err) {
        reject(err);
      }
    });
    client.on('error', reject);
  });
}

describe('framing de native messaging', () => {
  it('codifica y decodifica un mensaje completo', () => {
    const original = { id: '1', tool: 'get_next_class', args: {} };
    const encoded = encodeNativeMessage(original);
    expect(encoded.readUInt32LE(0)).toBe(encoded.length - 4);

    const decoder = new NativeMessageDecoder();
    expect(decoder.push(encoded)).toEqual([original]);
  });

  it('decodifica mensajes partidos en chunks arbitrarios y múltiples en un mismo chunk', () => {
    const m1 = { id: 'a', ok: true, data: { materia: 'Cálculo' } };
    const m2 = { id: 'b', ok: true, data: { materia: 'Física' } };
    const combined = Buffer.concat([encodeNativeMessage(m1), encodeNativeMessage(m2)]);

    const decoder = new NativeMessageDecoder();
    const received: unknown[] = [];
    // Alimenta 3 bytes por vez para partir encabezado y cuerpo.
    for (let i = 0; i < combined.length; i += 3) {
      received.push(...decoder.push(combined.subarray(i, i + 3)));
    }
    expect(received).toEqual([m1, m2]);
  });

  it('rechaza mensajes mayores a 1 MB al codificar y al decodificar', () => {
    const huge = { text: 'x'.repeat(MAX_NATIVE_MESSAGE_BYTES + 10) };
    expect(() => encodeNativeMessage(huge)).toThrow(/límite/i);

    const badHeader = Buffer.alloc(8);
    badHeader.writeUInt32LE(MAX_NATIVE_MESSAGE_BYTES + 1, 0);
    const decoder = new NativeMessageDecoder();
    expect(() => decoder.push(badHeader)).toThrow(/inválida/i);
  });
});

describe('host nativo + socket local', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      if (fn) await fn();
    }
  });

  async function createTestHost(): Promise<{
    host: RunningHost;
    extIn: PassThrough;
    extOut: PassThrough;
    tmpHome: string;
  }> {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'siase-mcp-host-'));
    const extIn = new PassThrough();
    const extOut = new PassThrough();
    const socketPath =
      process.platform === 'win32'
        ? `\\\\.\\pipe\\siase-mcp-test-${Date.now()}-${Math.random().toString(16).slice(2)}`
        : path.join(tmpHome, '.siase-mcp', 'bridge.sock');
    const host = await startHost({
      input: extIn,
      output: extOut,
      homeDir: tmpHome,
      socketPath
    });
    cleanups.push(async () => {
      await host.close();
      fs.rmSync(tmpHome, { recursive: true, force: true });
    });
    return { host, extIn, extOut, tmpHome };
  }

  it('genera token de 32 bytes con permisos 0600 y rechaza token inválido', async () => {
    const { host, extOut, tmpHome } = await createTestHost();
    expect(host.token).toMatch(/^[0-9a-f]{64}$/);

    const tokenPath = path.join(tmpHome, '.siase-mcp', 'token');
    expect(fs.readFileSync(tokenPath, 'utf8').trim()).toBe(host.token);
    if (process.platform !== 'win32') {
      const mode = fs.statSync(tokenPath).mode & 0o777;
      expect(mode).toBe(0o600);
    }

    let forwardedToExtension = false;
    extOut.on('data', () => {
      forwardedToExtension = true;
    });

    const resp = await sendSocketLine(host.socketPath, {
      token: 'token-incorrecto',
      id: 'req-1',
      tool: 'get_next_class',
      args: {}
    });

    expect(resp).toEqual({ id: 'req-1', ok: false, error: 'Token inválido' });
    expect(forwardedToExtension).toBe(false);
  });

  it('reenvía llamadas autenticadas a native messaging y devuelve la respuesta', async () => {
    const { host, extIn, extOut } = await createTestHost();
    const outDecoder = new NativeMessageDecoder();

    extOut.on('data', (chunk: Buffer) => {
      for (const msg of outDecoder.push(chunk)) {
        const req = msg as { id: string; tool: string };
        extIn.write(
          encodeNativeMessage({
            id: req.id,
            ok: true,
            data: { subject: 'Programación II', room: 'A-204' }
          })
        );
      }
    });

    const ping = await sendSocketLine(host.socketPath, { token: host.token, ping: true });
    expect(ping).toEqual({ ok: true, pong: true });

    const resp = await sendSocketLine(host.socketPath, {
      token: host.token,
      id: 'req-2',
      tool: 'get_next_class',
      args: {}
    });

    expect(resp).toEqual({
      id: 'req-2',
      ok: true,
      data: { subject: 'Programación II', room: 'A-204' }
    });
  });
});
