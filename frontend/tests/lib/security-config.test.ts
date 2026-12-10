import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// The web view only renders; Rust owns files, settings, secrets and network calls. These checks
// fail the build if the shipped config starts letting the web view do more.

const config = JSON.parse(readFileSync(join(import.meta.dir, '../../src-tauri/tauri.conf.json'), 'utf8'));
const security = config.app.security;

const sources = (csp: Record<string, string>) =>
  Object.values(csp).flatMap((value) => value.split(/\s+/).filter(Boolean));

test('the shipped CSP allows no remote origins and no eval', () => {
  const csp: Record<string, string> = security.csp;
  for (const source of sources(csp)) {
    // No eval, and no wildcard or bare-scheme sources that would allow any host.
    expect(source).not.toMatch(/unsafe-eval|^\*$|^(https?|wss?):$/i);
    if (/^(https?|wss?):\/\//i.test(source)) {
      // Tauri's own IPC origin is the only URL allowed.
      expect(source).toBe('http://ipc.localhost');
    }
  }
  expect(csp['script-src'] ?? csp['default-src']).not.toContain('unsafe-inline');
  expect(csp['object-src']).toBe("'none'");
  expect(csp['base-uri']).toBe("'none'");
  expect(csp['frame-ancestors']).toBe("'none'");
});

test('scripts never come from data: or blob: URLs', () => {
  const csp: Record<string, string> = security.csp;
  const scripts = csp['script-src'] ?? csp['default-src'];
  expect(scripts).not.toMatch(/data:|blob:/);
});

test('the main window gets no file, store, shell or process access', () => {
  const permissions: string[] = security.capabilities.flatMap(
    (capability: { permissions: (string | { identifier: string })[] }) =>
      capability.permissions.map((p) => (typeof p === 'string' ? p : p.identifier)),
  );
  for (const permission of permissions) {
    expect(permission).not.toMatch(/^(fs|store|shell|process|updater|dialog|http|opener):/);
  }
});
