// Log de auditoría local en ~/.siase-mcp/audit.log (implementación completa en paso 5).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface AuditEntry {
  ts: string;
  tool: string;
  args_keys: string[];
  ok: boolean;
  ms: number;
}

export function getAuditLogPath(homeDir = os.homedir()): string {
  return path.join(homeDir, '.siase-mcp', 'audit.log');
}

export function appendAuditLog(
  entry: Omit<AuditEntry, 'ts'>,
  homeDir = os.homedir()
): void {
  const filePath = getAuditLogPath(homeDir);
  fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
  const record: AuditEntry = {
    ts: new Date().toISOString(),
    tool: entry.tool,
    args_keys: [...entry.args_keys].sort(),
    ok: Boolean(entry.ok),
    ms: Math.max(0, Math.round(entry.ms))
  };
  fs.appendFileSync(filePath, `${JSON.stringify(record)}\n`, { encoding: 'utf8', mode: 0o600 });
}

export function readRecentAuditLines(): string[] {
  return [];
}
