// Host nativo de Chrome (native messaging por stdin/stdout) + socket local con token.
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { Readable, Writable } from 'node:stream';

export const MAX_NATIVE_MESSAGE_BYTES = 1024 * 1024;
const DEFAULT_REQUEST_TIMEOUT_MS = 15_000;

export interface BridgeResponse {
  id: string;
  ok: boolean;
  data?: unknown;
  error?: string;
}

export interface HostOptions {
  input?: Readable;
  output?: Writable;
  homeDir?: string;
  socketPath?: string;
  tokenPath?: string;
  platform?: NodeJS.Platform;
  requestTimeoutMs?: number;
}

export interface RunningHost {
  socketPath: string;
  token: string;
  close: () => Promise<void>;
}

export const getDataDir = (homeDir = os.homedir()): string => path.join(homeDir, '.siase-mcp');
export const getTokenPath = (homeDir = os.homedir()): string => path.join(getDataDir(homeDir), 'token');
export const getSocketPath = (homeDir = os.homedir(), platform = process.platform): string =>
  platform === 'win32' ? '\\\\.\\pipe\\siase-mcp' : path.join(getDataDir(homeDir), 'bridge.sock');

// Codifica un objeto JSON con prefijo uint32 little-endian (Native Messaging).
export function encodeNativeMessage(payload: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  if (body.length > MAX_NATIVE_MESSAGE_BYTES) {
    throw new Error(`Mensaje supera el límite de ${MAX_NATIVE_MESSAGE_BYTES} bytes`);
  }
  const header = Buffer.allocUnsafe(4);
  header.writeUInt32LE(body.length, 0);
  return Buffer.concat([header, body]);
}

// Decodifica mensajes Native Messaging partidos o agrupados en chunks.
export class NativeMessageDecoder {
  private buffer: Buffer = Buffer.alloc(0);

  push(chunk: Buffer): unknown[] {
    this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);
    const messages: unknown[] = [];
    while (this.buffer.length >= 4) {
      const length = this.buffer.readUInt32LE(0);
      if (length === 0 || length > MAX_NATIVE_MESSAGE_BYTES) {
        this.buffer = Buffer.alloc(0);
        throw new Error(`Longitud de mensaje inválida: ${length} bytes`);
      }
      if (this.buffer.length < 4 + length) break;
      const body = this.buffer.subarray(4, 4 + length).toString('utf8');
      this.buffer = this.buffer.subarray(4 + length);
      messages.push(JSON.parse(body));
    }
    return messages;
  }
}

// Genera 32 bytes aleatorios y guarda el token con permisos 0600.
export function generateAndSaveToken(tokenPath: string, platform = process.platform): string {
  const dir = path.dirname(tokenPath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const token = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(tokenPath, `${token}\n`, { encoding: 'utf8', mode: 0o600 });
  if (platform !== 'win32') {
    fs.chmodSync(dir, 0o700);
    fs.chmodSync(tokenPath, 0o600);
  }
  return token;
}

export function isTokenValid(expected: string, received: unknown): boolean {
  if (typeof received !== 'string') return false;
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(received, 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

interface PendingCall {
  resolve: (res: BridgeResponse) => void;
  timer: NodeJS.Timeout;
}

function sendJson(conn: net.Socket, payload: unknown, destroy = false): void {
  if (!conn.destroyed) conn.end(`${JSON.stringify(payload)}\n`);
  if (destroy) conn.destroy();
}

export async function startHost(options: HostOptions = {}): Promise<RunningHost> {
  const input = options.input ?? process.stdin;
  const output = options.output ?? process.stdout;
  const homeDir = options.homeDir ?? os.homedir();
  const platform = options.platform ?? process.platform;
  const socketPath = options.socketPath ?? getSocketPath(homeDir, platform);
  const tokenPath = options.tokenPath ?? getTokenPath(homeDir);
  const timeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;

  const token = generateAndSaveToken(tokenPath, platform);
  if (platform !== 'win32' && fs.existsSync(socketPath)) fs.unlinkSync(socketPath);

  const pending = new Map<string, PendingCall>();
  const decoder = new NativeMessageDecoder();

  const rejectAllPending = (error: string): void => {
    for (const [id, entry] of pending) {
      clearTimeout(entry.timer);
      entry.resolve({ id, ok: false, error });
    }
    pending.clear();
  };

  const forward = (id: string, tool: string, args: Record<string, unknown>): Promise<BridgeResponse> =>
    new Promise((resolve) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        resolve({ id, ok: false, error: 'La extensión tardó demasiado en responder' });
      }, timeoutMs);
      pending.set(id, { resolve, timer });
      try {
        output.write(encodeNativeMessage({ id, tool, args }));
      } catch (err) {
        clearTimeout(timer);
        pending.delete(id);
        resolve({ id, ok: false, error: err instanceof Error ? err.message : 'Error de escritura' });
      }
    });

  const handleLine = async (conn: net.Socket, rawLine: string): Promise<void> => {
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(rawLine) as Record<string, unknown>;
    } catch {
      return sendJson(conn, { id: '', ok: false, error: 'JSON inválido' });
    }
    if (!isTokenValid(token, parsed.token)) {
      const id = typeof parsed.id === 'string' ? parsed.id : '';
      return sendJson(conn, { id, ok: false, error: 'Token inválido' }, true);
    }
    if (parsed.ping === true) return sendJson(conn, { ok: true, pong: true });

    const id = typeof parsed.id === 'string' && parsed.id ? parsed.id : crypto.randomUUID();
    const tool = typeof parsed.tool === 'string' ? parsed.tool : '';
    const args =
      parsed.args && typeof parsed.args === 'object' && !Array.isArray(parsed.args)
        ? (parsed.args as Record<string, unknown>)
        : {};
    if (!tool) return sendJson(conn, { id, ok: false, error: 'Falta el nombre de la herramienta' });

    sendJson(conn, await forward(id, tool, args));
  };

  const server = net.createServer((conn) => {
    let acc = '';
    conn.on('data', (chunk) => {
      acc += chunk.toString('utf8');
      if (Buffer.byteLength(acc, 'utf8') > MAX_NATIVE_MESSAGE_BYTES) {
        return sendJson(conn, { id: '', ok: false, error: 'Solicitud demasiado grande' }, true);
      }
      const nl = acc.indexOf('\n');
      if (nl !== -1) {
        const line = acc.slice(0, nl).trim();
        acc = acc.slice(nl + 1);
        if (line) void handleLine(conn, line);
      }
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(socketPath, () => {
      server.off('error', reject);
      if (platform !== 'win32') {
        try {
          fs.chmodSync(socketPath, 0o600);
        } catch {
          // Algunos entornos no permiten chmod sobre Unix sockets.
        }
      }
      resolve();
    });
  });

  const onInputData = (chunk: Buffer): void => {
    try {
      for (const item of decoder.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))) {
        if (!item || typeof item !== 'object') continue;
        const resp = item as BridgeResponse;
        const entry = pending.get(resp.id);
        if (!entry) continue;
        clearTimeout(entry.timer);
        pending.delete(resp.id);
        entry.resolve(resp);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      process.stderr.write(`[siase-mcp host] error de framing: ${msg}\n`);
      rejectAllPending('Error de protocolo con la extensión');
    }
  };
  input.on('data', onInputData);

  let closed = false;
  const close = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    input.off('data', onInputData);
    rejectAllPending('El host nativo se cerró');
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (platform !== 'win32' && fs.existsSync(socketPath)) {
      try {
        fs.unlinkSync(socketPath);
      } catch {
        // Ignorar si ya fue eliminado.
      }
    }
  };
  input.once('end', () => void close());
  input.once('close', () => void close());

  return { socketPath, token, close };
}

export async function runHost(): Promise<void> {
  const host = await startHost();
  const shutdown = (): void => void host.close().finally(() => process.exit(0));
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
  await new Promise<void>((resolve) => {
    process.stdin.once('end', resolve);
    process.stdin.once('close', resolve);
  });
  await host.close();
}
