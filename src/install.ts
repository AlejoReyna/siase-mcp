// Instalación y desinstalación de manifiestos Native Messaging por SO y navegador.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getDataDir } from './host.js';

export const NATIVE_HOST_NAME = 'com.siase.mcp';
export const MISSING_EXTENSION_ID_ERROR =
  'Falta --extension-id <id>. Abre brave://extensions (o chrome://extensions), activa "Modo de desarrollador" y copia el ID de Oh My SIASE.';

export type RegRunner = (args: string[]) => void;

export interface BrowserTarget {
  browser: string;
  browserDir?: string;
  manifestPath?: string;
  registryRoot?: string;
  registryKey?: string;
}

export interface InstallOptions {
  extensionId?: string;
  homeDir?: string;
  platform?: NodeJS.Platform;
  nodePath?: string;
  cliPath?: string;
  runReg?: RegRunner;
}

export interface InstallResult {
  wrapperPath: string;
  installed: Array<{ browser: string; target: string }>;
  skipped: string[];
}

export interface UninstallResult {
  removed: Array<{ browser: string; target: string }>;
  removedDataDir: boolean;
}

const defaultRunReg: RegRunner = (args) => {
  execFileSync('reg.exe', args, { stdio: 'ignore' });
};

export function getWrapperPath(homeDir = os.homedir(), platform = process.platform): string {
  const filename = platform === 'win32' ? 'siase-mcp-host.bat' : 'siase-mcp-host.sh';
  return path.join(getDataDir(homeDir), filename);
}

export function getBrowserTargets(homeDir = os.homedir(), platform = process.platform): BrowserTarget[] {
  if (platform === 'darwin') {
    const base = path.join(homeDir, 'Library', 'Application Support');
    return [
      { browser: 'Google Chrome', browserDir: path.join(base, 'Google', 'Chrome') },
      { browser: 'Brave', browserDir: path.join(base, 'BraveSoftware', 'Brave-Browser') },
      { browser: 'Microsoft Edge', browserDir: path.join(base, 'Microsoft Edge') }
    ].map((item) => ({
      ...item,
      manifestPath: path.join(item.browserDir, 'NativeMessagingHosts', `${NATIVE_HOST_NAME}.json`)
    }));
  }
  if (platform === 'linux') {
    const base = path.join(homeDir, '.config');
    return [
      { browser: 'Google Chrome', browserDir: path.join(base, 'google-chrome') },
      { browser: 'Brave', browserDir: path.join(base, 'BraveSoftware', 'Brave-Browser') },
      { browser: 'Microsoft Edge', browserDir: path.join(base, 'microsoft-edge') }
    ].map((item) => ({
      ...item,
      manifestPath: path.join(item.browserDir, 'NativeMessagingHosts', `${NATIVE_HOST_NAME}.json`)
    }));
  }
  if (platform === 'win32') {
    return [
      { browser: 'Google Chrome', registryRoot: 'HKCU\\Software\\Google\\Chrome' },
      { browser: 'Brave', registryRoot: 'HKCU\\Software\\BraveSoftware\\Brave-Browser' },
      { browser: 'Microsoft Edge', registryRoot: 'HKCU\\Software\\Microsoft\\Edge' }
    ].map((item) => ({
      ...item,
      registryKey: `${item.registryRoot}\\NativeMessagingHosts\\${NATIVE_HOST_NAME}`
    }));
  }
  return [];
}

function defaultCliPath(): string {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'cli.js');
}

function isBrowserDetected(target: BrowserTarget, platform: NodeJS.Platform, runReg: RegRunner): boolean {
  if (platform === 'win32' && target.registryRoot) {
    try {
      runReg(['query', target.registryRoot]);
      return true;
    } catch {
      return false;
    }
  }
  return Boolean(target.browserDir && fs.existsSync(target.browserDir));
}

function writeWrapper(wrapperPath: string, nodePath: string, cliPath: string, platform: NodeJS.Platform): void {
  fs.mkdirSync(path.dirname(wrapperPath), { recursive: true, mode: 0o700 });
  const content =
    platform === 'win32'
      ? `@echo off\r\n"${nodePath}" "${cliPath}" host\r\n`
      : `#!/bin/sh\nexec "${nodePath}" "${cliPath}" host\n`;
  fs.writeFileSync(wrapperPath, content, { encoding: 'utf8', mode: 0o755 });
  if (platform !== 'win32') fs.chmodSync(wrapperPath, 0o755);
}

export function buildNativeManifest(wrapperPath: string, extensionId: string): Record<string, unknown> {
  return {
    name: NATIVE_HOST_NAME,
    description: 'Host nativo local de siase-mcp para Oh My SIASE',
    path: wrapperPath,
    type: 'stdio',
    allowed_origins: [`chrome-extension://${extensionId}/`]
  };
}

export function installNativeHost(options: InstallOptions = {}): InstallResult {
  const extensionId = options.extensionId?.trim();
  if (!extensionId || !/^[a-z0-9_-]{8,64}$/i.test(extensionId)) {
    throw new Error(MISSING_EXTENSION_ID_ERROR);
  }
  const homeDir = options.homeDir ?? os.homedir();
  const platform = options.platform ?? process.platform;
  const nodePath = options.nodePath ?? process.execPath;
  const cliPath = options.cliPath ?? defaultCliPath();
  const runReg = options.runReg ?? defaultRunReg;

  const wrapperPath = getWrapperPath(homeDir, platform);
  writeWrapper(wrapperPath, nodePath, cliPath, platform);

  const manifest = buildNativeManifest(wrapperPath, extensionId);
  const manifestJson = `${JSON.stringify(manifest, null, 2)}\n`;
  const installed: Array<{ browser: string; target: string }> = [];
  const skipped: string[] = [];

  for (const target of getBrowserTargets(homeDir, platform)) {
    if (!isBrowserDetected(target, platform, runReg)) {
      skipped.push(target.browser);
      continue;
    }
    if (platform === 'win32' && target.registryKey) {
      const winManifestPath = path.join(getDataDir(homeDir), `${NATIVE_HOST_NAME}.json`);
      fs.writeFileSync(winManifestPath, manifestJson, 'utf8');
      runReg(['add', target.registryKey, '/ve', '/t', 'REG_SZ', '/d', winManifestPath, '/f']);
      installed.push({ browser: target.browser, target: target.registryKey });
    } else if (target.manifestPath) {
      fs.mkdirSync(path.dirname(target.manifestPath), { recursive: true });
      fs.writeFileSync(target.manifestPath, manifestJson, 'utf8');
      installed.push({ browser: target.browser, target: target.manifestPath });
    }
  }

  return { wrapperPath, installed, skipped };
}

export function uninstallNativeHost(
  options: Pick<InstallOptions, 'homeDir' | 'platform' | 'runReg'> = {}
): UninstallResult {
  const homeDir = options.homeDir ?? os.homedir();
  const platform = options.platform ?? process.platform;
  const runReg = options.runReg ?? defaultRunReg;
  const removed: Array<{ browser: string; target: string }> = [];

  for (const target of getBrowserTargets(homeDir, platform)) {
    if (platform === 'win32' && target.registryKey) {
      try {
        runReg(['delete', target.registryKey, '/f']);
        removed.push({ browser: target.browser, target: target.registryKey });
      } catch {
        // Clave inexistente: ignorar.
      }
    } else if (target.manifestPath && fs.existsSync(target.manifestPath)) {
      fs.unlinkSync(target.manifestPath);
      removed.push({ browser: target.browser, target: target.manifestPath });
    }
  }

  const dataDir = getDataDir(homeDir);
  const existed = fs.existsSync(dataDir);
  if (existed) fs.rmSync(dataDir, { recursive: true, force: true });

  return { removed, removedDataDir: existed };
}

export interface BrowserInstallStatus {
  browser: string;
  detected: boolean;
  installed: boolean;
  target: string;
}

export function inspectNativeInstall(
  options: Pick<InstallOptions, 'homeDir' | 'platform' | 'runReg'> = {}
): BrowserInstallStatus[] {
  const homeDir = options.homeDir ?? os.homedir();
  const platform = options.platform ?? process.platform;
  const runReg = options.runReg ?? defaultRunReg;

  return getBrowserTargets(homeDir, platform).map((item) => {
    const detected = isBrowserDetected(item, platform, runReg);
    if (platform === 'win32' && item.registryKey) {
      let installed = false;
      try {
        runReg(['query', item.registryKey]);
        installed = true;
      } catch {
        installed = false;
      }
      return { browser: item.browser, detected, installed, target: item.registryKey };
    }
    const target = item.manifestPath ?? '';
    return { browser: item.browser, detected, installed: Boolean(target && fs.existsSync(target)), target };
  });
}
