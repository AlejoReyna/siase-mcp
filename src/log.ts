// Log de auditoría local en ~/.siase-mcp/audit.log (sin valores, rotación a 1 MB).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getDataDir } from './host.js';

export const MAX_AUDIT_LOG_BYTES = 1024 * 1024;

export interface AuditEntry {
  ts: string;
  tool: string;
  args_keys: string[];
  ok: boolean;
  ms: number;
}

export function getAuditLogPath(homeDir = os.homedir()): string {
  return path.join(getDataDir(homeDir), 'audit.log');
}

// Rota audit.log -> audit.log.1 cuando alcanza el límite configurado (1 MB por defecto).
function rotateIfNeeded(filePath: string, maxBytes: number): void {
  if (!fs.existsSync(filePath)) return;
  const { size } = fs.statSync(filePath);
  if (size < maxBytes) return;
  fs.renameSync(filePath, `${filePath}.1`);
}

// Escribe una línea JSON con metadatos mínimos; nunca guarda valores de entrada ni respuesta.
export function appendAuditLog(
  entry: Omit<AuditEntry, 'ts'>,
  homeDir = os.homedir(),
  maxBytes = MAX_AUDIT_LOG_BYTES
): void {
  const filePath = getAuditLogPath(homeDir);
  fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
  rotateIfNeeded(filePath, maxBytes);

  const record: AuditEntry = {
    ts: new Date().toISOString(),
    tool: String(entry.tool),
    args_keys: [...new Set(entry.args_keys.map((k) => String(k)))].sort(),
    ok: Boolean(entry.ok),
    ms: Math.max(0, Math.round(entry.ms))
  };
  fs.appendFileSync(filePath, `${JSON.stringify(record)}\n`, { encoding: 'utf8', mode: 0o600 });
}

export function readRecentAuditEntries(limit = 50, homeDir = os.homedir()): AuditEntry[] {
  const filePath = getAuditLogPath(homeDir);
  if (!fs.existsSync(filePath)) return [];
  const raw = fs.readFileSync(filePath, 'utf8').trim();
  if (!raw) return [];
  const lines = raw.split(/\r?\n/).slice(-limit);
  const parsed: AuditEntry[] = [];
  for (const line of lines) {
    try {
      const item = JSON.parse(line) as AuditEntry;
      if (typeof item.ts === 'string' && typeof item.tool === 'string') parsed.push(item);
    } catch {
      // Ignorar líneas corruptas.
    }
  }
  return parsed;
}

export function formatAuditEntry(entry: AuditEntry): string {
  const time = entry.ts.replace('T', ' ').replace(/\.\d+Z$/, 'Z');
  const mark = entry.ok ? '✓' : '✗';
  const keys = entry.args_keys.length > 0 ? entry.args_keys.join(',') : '-';
  return `${time}  ${mark}  ${entry.tool.padEnd(18)}  args=[${keys}]  ${entry.ms}ms`;
}

export function readRecentAuditLines(limit = 50, homeDir = os.homedir()): string[] {
  return readRecentAuditEntries(limit, homeDir).map(formatAuditEntry);
}
