#!/usr/bin/env node
// CLI de siase-mcp: install | uninstall | enable | disable | status | log | doctor | serve | host.
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getSocketPath, getTokenPath, runHost } from './host.js';
import {
  getWrapperPath,
  inspectNativeInstall,
  installNativeHost,
  uninstallNativeHost
} from './install.js';
import { readRecentAuditLines } from './log.js';
import {
  ALL_TOOLS,
  loadConfig,
  runServer,
  setToolEnabled,
  type ToolName
} from './server.js';

export const VERSION = '0.1.0';

export interface DoctorCheck {
  ok: boolean;
  label: string;
  suggestion?: string;
}

// Verifica si el host nativo responde al ping autenticado en el socket local.
export async function pingSocket(
  homeDir = os.homedir(),
  platform = process.platform,
  socketPath = getSocketPath(homeDir, platform)
): Promise<boolean> {
  const tokenPath = getTokenPath(homeDir);
  if (!fs.existsSync(tokenPath)) return false;
  const token = fs.readFileSync(tokenPath, 'utf8').trim();
  return new Promise((resolve) => {
    let settled = false;
    const done = (ok: boolean): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(ok);
    };
    const client = net.createConnection(socketPath, () => {
      client.write(`${JSON.stringify({ token, ping: true })}\n`);
    });
    const timer = setTimeout(() => {
      client.destroy();
      done(false);
    }, 1500);
    let raw = '';
    client.on('data', (chunk) => { raw += chunk.toString('utf8'); });
    client.on('end', () => {
      try {
        const res = JSON.parse(raw.trim()) as { ok?: boolean; pong?: boolean };
        done(res.ok === true && res.pong === true);
      } catch {
        done(false);
      }
    });
    client.on('error', () => done(false));
  });
}

export async function collectDoctorChecks(
  homeDir = os.homedir(),
  platform = process.platform,
  socketPath?: string
): Promise<DoctorCheck[]> {
  const checks: DoctorCheck[] = [];
  const major = Number.parseInt(process.versions.node.split('.')[0] ?? '0', 10);
  checks.push({
    ok: major >= 20,
    label: `Node.js v${process.versions.node}`,
    suggestion: major >= 20 ? undefined : 'Actualiza Node.js a la versión 20 o superior.'
  });

  const browsers = inspectNativeInstall({ homeDir, platform });
  const installedAny = browsers.some((b) => b.installed);
  for (const b of browsers) {
    if (!b.detected && !b.installed) continue;
    checks.push({
      ok: b.installed,
      label: `Manifiesto en ${b.browser}: ${b.installed ? 'instalado' : 'no instalado'}`,
      suggestion: b.installed
        ? undefined
        : 'Ejecuta: npx siase-mcp install --extension-id <ID_DE_LA_EXTENSION>'
    });
  }
  if (!installedAny && browsers.every((b) => !b.detected)) {
    checks.push({
      ok: false,
      label: 'Manifiesto de navegador: no se detectó Chrome, Brave ni Edge',
      suggestion: 'Instala Chrome, Brave o Edge y corre: npx siase-mcp install --extension-id <ID>'
    });
  }

  const wrapper = getWrapperPath(homeDir, platform);
  let wrapperOk = fs.existsSync(wrapper);
  if (wrapperOk && platform !== 'win32') {
    try {
      fs.accessSync(wrapper, fs.constants.X_OK);
    } catch {
      wrapperOk = false;
    }
  }
  checks.push({
    ok: wrapperOk,
    label: `Wrapper ejecutable (${wrapper})`,
    suggestion: wrapperOk ? undefined : 'Reinstala con: npx siase-mcp install --extension-id <ID>'
  });

  const tokenExists = fs.existsSync(getTokenPath(homeDir));
  checks.push({
    ok: tokenExists,
    label: 'Token de sesión local (~/.siase-mcp/token)',
    suggestion: tokenExists
      ? undefined
      : 'Abre tu navegador con Oh My SIASE y activa el interruptor MCP en ajustes.'
  });

  const alive = await pingSocket(homeDir, platform, socketPath);
  checks.push({
    ok: alive,
    label: alive ? 'Socket vivo (extensión conectada)' : 'Socket inactivo (extensión desconectada)',
    suggestion: alive
      ? undefined
      : 'Abre SIASE en tu navegador con Oh My SIASE activa y el MCP habilitado en ajustes.'
  });

  const enabled = loadConfig(homeDir).enabledTools;
  checks.push({
    ok: enabled.length > 0,
    label: `Herramientas habilitadas (${enabled.length}/${ALL_TOOLS.length}): ${enabled.join(', ') || 'ninguna'}`,
    suggestion: enabled.length > 0 ? undefined : 'Activa al menos una con: npx siase-mcp enable get_next_class'
  });

  return checks;
}

function parseFlag(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx !== -1 && args[idx + 1]) return args[idx + 1];
  const prefix = `${flag}=`;
  const inline = args.find((a) => a.startsWith(prefix));
  return inline ? inline.slice(prefix.length) : undefined;
}

function assertToolName(name: string | undefined): ToolName {
  if (!name || !(ALL_TOOLS as readonly string[]).includes(name)) {
    throw new Error(`Herramienta inválida. Opciones: ${ALL_TOOLS.join(', ')}`);
  }
  return name as ToolName;
}

function writeOut(line: string): void {
  process.stdout.write(`${line}\n`);
}

export async function runCli(argv: string[]): Promise<number> {
  const [cmd, ...rest] = argv;
  if (cmd === 'host') {
    await runHost();
    return 0;
  }
  if (cmd === 'serve') {
    await runServer();
    return 0;
  }

  try {
    if (cmd === 'install') {
      const extensionId = parseFlag(rest, '--extension-id');
      const res = installNativeHost({ extensionId });
      writeOut(`Wrapper creado en: ${res.wrapperPath}`);
      if (res.installed.length === 0) {
        writeOut('No se detectó Chrome, Brave ni Microsoft Edge en este usuario.');
        return 1;
      }
      for (const item of res.installed) writeOut(`✓ ${item.browser}: ${item.target}`);
      return 0;
    }

    if (cmd === 'uninstall') {
      const res = uninstallNativeHost();
      for (const item of res.removed) writeOut(`✓ Eliminado (${item.browser}): ${item.target}`);
      if (res.removedDataDir) writeOut('✓ Eliminado ~/.siase-mcp');
      if (res.removed.length === 0 && !res.removedDataDir) writeOut('No había archivos instalados.');
      return 0;
    }

    if (cmd === 'enable' || cmd === 'disable') {
      const tool = assertToolName(rest[0]);
      const enabled = cmd === 'enable';
      setToolEnabled(tool, enabled);
      writeOut(`${enabled ? '✓ Habilitada' : '✓ Desactivada'}: ${tool}`);
      return 0;
    }

    if (cmd === 'status') {
      const alive = await pingSocket();
      const enabled = new Set(loadConfig().enabledTools);
      writeOut(`Puente local: ${alive ? 'conectado' : 'desconectado'}`);
      for (const tool of ALL_TOOLS) {
        writeOut(`  ${enabled.has(tool) ? 'ON ' : 'OFF'}  ${tool}`);
      }
      return 0;
    }

    if (cmd === 'log') {
      const lines = readRecentAuditLines(50);
      if (lines.length === 0) writeOut('Aún no hay llamadas registradas en ~/.siase-mcp/audit.log');
      else for (const line of lines) writeOut(line);
      return 0;
    }

    if (cmd === 'doctor') {
      const checks = await collectDoctorChecks();
      for (const c of checks) {
        writeOut(`${c.ok ? '✓' : '✗'} ${c.label}`);
        if (!c.ok && c.suggestion) writeOut(`  → ${c.suggestion}`);
      }
      return checks.every((c) => c.ok) ? 0 : 1;
    }

    writeOut(`siase-mcp v${VERSION}\nUso: siase-mcp <install|uninstall|enable|disable|status|log|doctor|serve|host>`);
    return cmd ? 1 : 0;
  } catch (err) {
    process.stderr.write(`Error: ${err instanceof Error ? err.message : String(err)}\n`);
    return 1;
  }
}

function isMainModule(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return fs.realpathSync(fileURLToPath(import.meta.url)) === fs.realpathSync(entry);
  } catch {
    return path.resolve(fileURLToPath(import.meta.url)) === path.resolve(entry);
  }
}

if (isMainModule()) {
  void runCli(process.argv.slice(2)).then((code) => {
    if (code !== 0) process.exit(code);
  });
}
