import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  getWrapperPath,
  installNativeHost,
  MISSING_EXTENSION_ID_ERROR,
  NATIVE_HOST_NAME,
  uninstallNativeHost
} from '../src/install.js';

const FAKE_EXT_ID = 'abcdefghijklmnopabcdefghijklmnop';

describe('install / uninstall por SO en un HOME temporal', () => {
  const dirs: string[] = [];

  afterEach(() => {
    while (dirs.length > 0) {
      const dir = dirs.pop();
      if (dir) fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  function mkHome(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'siase-mcp-inst-'));
    dirs.push(dir);
    return dir;
  }

  it('falla con mensaje claro si falta --extension-id', () => {
    const home = mkHome();
    expect(() => installNativeHost({ homeDir: home, platform: 'darwin' })).toThrow(
      MISSING_EXTENSION_ID_ERROR
    );
  });

  it('instala y desinstala correctamente en macOS solo en navegadores detectados', () => {
    const home = mkHome();
    const braveDir = path.join(home, 'Library', 'Application Support', 'BraveSoftware', 'Brave-Browser');
    fs.mkdirSync(braveDir, { recursive: true });

    const res = installNativeHost({
      extensionId: FAKE_EXT_ID,
      homeDir: home,
      platform: 'darwin',
      nodePath: '/usr/local/bin/node',
      cliPath: '/opt/siase-mcp/dist/cli.js'
    });

    expect(res.installed.map((i) => i.browser)).toEqual(['Brave']);
    expect(res.skipped).toEqual(['Google Chrome', 'Microsoft Edge']);

    const wrapper = getWrapperPath(home, 'darwin');
    expect(fs.existsSync(wrapper)).toBe(true);
    expect(fs.readFileSync(wrapper, 'utf8')).toContain('exec "/usr/local/bin/node" "/opt/siase-mcp/dist/cli.js" host');
    if (process.platform !== 'win32') {
      expect(fs.statSync(wrapper).mode & 0o111).toBeGreaterThan(0);
    }

    const manifestPath = path.join(braveDir, 'NativeMessagingHosts', `${NATIVE_HOST_NAME}.json`);
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    expect(manifest).toEqual({
      name: 'com.siase.mcp',
      description: 'Host nativo local de siase-mcp para Oh My SIASE',
      path: wrapper,
      type: 'stdio',
      allowed_origins: [`chrome-extension://${FAKE_EXT_ID}/`]
    });

    const un = uninstallNativeHost({ homeDir: home, platform: 'darwin' });
    expect(un.removed.map((r) => r.browser)).toEqual(['Brave']);
    expect(un.removedDataDir).toBe(true);
    expect(fs.existsSync(manifestPath)).toBe(false);
    expect(fs.existsSync(path.join(home, '.siase-mcp'))).toBe(false);
  });

  it('instala y desinstala correctamente en Linux', () => {
    const home = mkHome();
    const chromeDir = path.join(home, '.config', 'google-chrome');
    const edgeDir = path.join(home, '.config', 'microsoft-edge');
    fs.mkdirSync(chromeDir, { recursive: true });
    fs.mkdirSync(edgeDir, { recursive: true });

    const res = installNativeHost({
      extensionId: FAKE_EXT_ID,
      homeDir: home,
      platform: 'linux',
      nodePath: '/usr/bin/node',
      cliPath: '/srv/siase-mcp/dist/cli.js'
    });

    expect(res.installed.map((i) => i.browser)).toEqual(['Google Chrome', 'Microsoft Edge']);
    expect(res.skipped).toEqual(['Brave']);

    const chromeManifest = path.join(chromeDir, 'NativeMessagingHosts', `${NATIVE_HOST_NAME}.json`);
    const edgeManifest = path.join(edgeDir, 'NativeMessagingHosts', `${NATIVE_HOST_NAME}.json`);
    expect(fs.existsSync(chromeManifest)).toBe(true);
    expect(fs.existsSync(edgeManifest)).toBe(true);

    const un = uninstallNativeHost({ homeDir: home, platform: 'linux' });
    expect(un.removed.map((r) => r.browser)).toEqual(['Google Chrome', 'Microsoft Edge']);
    expect(fs.existsSync(chromeManifest)).toBe(false);
    expect(fs.existsSync(edgeManifest)).toBe(false);
    expect(fs.existsSync(path.join(home, '.siase-mcp'))).toBe(false);
  });

  it('instala y desinstala correctamente en Windows usando reg.exe', () => {
    const home = mkHome();
    const regKeys = new Map<string, string>();
    regKeys.set('HKCU\\Software\\Google\\Chrome', '');
    const regCalls: string[][] = [];

    const runReg = (args: string[]): void => {
      regCalls.push(args);
      const [cmd, key] = args;
      if (cmd === 'query') {
        if (!regKeys.has(key)) throw new Error('not found');
        return;
      }
      if (cmd === 'add') {
        const idx = args.indexOf('/d');
        regKeys.set(key, idx >= 0 ? args[idx + 1] : '');
        return;
      }
      if (cmd === 'delete') {
        if (!regKeys.has(key)) throw new Error('not found');
        regKeys.delete(key);
      }
    };

    const res = installNativeHost({
      extensionId: FAKE_EXT_ID,
      homeDir: home,
      platform: 'win32',
      nodePath: 'C:\\Program Files\\nodejs\\node.exe',
      cliPath: 'C:\\siase-mcp\\dist\\cli.js',
      runReg
    });

    expect(res.installed.map((i) => i.browser)).toEqual(['Google Chrome']);
    expect(res.skipped).toEqual(['Brave', 'Microsoft Edge']);

    const wrapper = getWrapperPath(home, 'win32');
    expect(wrapper.endsWith('.bat')).toBe(true);
    expect(fs.readFileSync(wrapper, 'utf8')).toContain(
      '"C:\\Program Files\\nodejs\\node.exe" "C:\\siase-mcp\\dist\\cli.js" host'
    );

    const regKey = 'HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\com.siase.mcp';
    const manifestPath = regKeys.get(regKey);
    expect(manifestPath).toBe(path.join(home, '.siase-mcp', 'com.siase.mcp.json'));
    expect(fs.existsSync(manifestPath!)).toBe(true);

    const un = uninstallNativeHost({ homeDir: home, platform: 'win32', runReg });
    expect(un.removed.map((r) => r.browser)).toEqual(['Google Chrome']);
    expect(regKeys.has(regKey)).toBe(false);
    expect(fs.existsSync(path.join(home, '.siase-mcp'))).toBe(false);
    expect(regCalls.some((c) => c[0] === 'delete' && c[1] === regKey)).toBe(true);
  });
});
