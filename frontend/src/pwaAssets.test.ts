import { describe, expect, it } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const FRONTEND_DIR = join(import.meta.dir, '..');
const PUBLIC_DIR = join(FRONTEND_DIR, 'public');

function readPngDimensions(path: string): { width: number; height: number } {
  const buf = readFileSync(path);
  // PNG 8-byte signature
  expect(Array.from(buf.subarray(0, 8))).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
  // IHDR chunk starts at offset 8; type at 12..16; width/height big-endian uint32 at 16..24
  expect(buf.subarray(12, 16).toString('ascii')).toBe('IHDR');
  return {
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20),
  };
}

describe('manifest-only iOS PWA assets and serving config', () => {
  it('ships valid manifest.webmanifest pointing to existing PNG icons', () => {
    const manifestPath = join(PUBLIC_DIR, 'manifest.webmanifest');
    expect(existsSync(manifestPath)).toBe(true);
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));

    expect(manifest.start_url).toBe('/al-volo');
    expect(manifest.scope).toBe('/');
    expect(manifest.display).toBe('standalone');
    expect(Array.isArray(manifest.icons)).toBe(true);

    for (const icon of manifest.icons) {
      const iconPath = join(PUBLIC_DIR, icon.src.replace(/^\//, ''));
      expect(existsSync(iconPath)).toBe(true);
      const dims = readPngDimensions(iconPath);
      expect(`${dims.width}x${dims.height}`).toBe(icon.sizes);
    }
  });

  it('ships 180x180 apple-touch-icon.png', () => {
    const path = join(PUBLIC_DIR, 'apple-touch-icon.png');
    expect(existsSync(path)).toBe(true);
    expect(readPngDimensions(path)).toEqual({ width: 180, height: 180 });
  });

  it('wires viewport-fit=cover, credentialed manifest link, and Apple PWA meta tags in index.html', () => {
    const html = readFileSync(join(FRONTEND_DIR, 'index.html'), 'utf8');
    expect(html).toContain('viewport-fit=cover');
    expect(html).toContain('href="/manifest.webmanifest"');
    expect(html).toContain('crossorigin="use-credentials"');
    expect(html).toContain('href="/apple-touch-icon.png"');
    expect(html).toContain('name="apple-mobile-web-app-capable"');
  });

  it('copies public assets in Dockerfile and hardens nginx.conf for PWA caching and SSE', () => {
    const dockerfile = readFileSync(join(FRONTEND_DIR, 'Dockerfile'), 'utf8');
    expect(dockerfile).toContain('COPY public ./public');

    const nginx = readFileSync(join(FRONTEND_DIR, 'nginx.conf'), 'utf8');
    expect(nginx).toContain('root /usr/share/nginx/html;');
    expect(nginx).toContain('application/manifest+json');
    expect(nginx).toContain('default "no-cache"');
    expect(nginx).toContain('~^(200|206|304):/assets/ "public, max-age=31536000, immutable"');
    expect(nginx).toContain('try_files $uri =404;');
    expect(nginx).toContain('proxy_http_version 1.1;');
    expect(nginx).toContain('proxy_set_header Connection "";');
  });

  it('keeps API responses out of HTTP caches and search URLs out of referrer headers', () => {
    const nginx = readFileSync(join(FRONTEND_DIR, 'nginx.conf'), 'utf8');
    const [server, ...locations] = nginx.split(/^\s*location\s+/m);
    expect(server).toContain('map "$status:$uri" $cache_control');
    expect(server).toContain('~^[0-9]+:/api/ "no-store"');
    expect(server).toContain('add_header Cache-Control $cache_control always;');
    expect(server).toContain('add_header Referrer-Policy no-referrer always;');
    const api = locations.find(block => block.startsWith('^~ /api/'));
    expect(api).toContain('proxy_hide_header Cache-Control;');
    expect(api).toContain('proxy_buffering off;');
    expect(locations.find(block => block.startsWith('^~ /assets/'))).toContain('try_files $uri =404;');
    // A location-level add_header replaces, rather than extends, inherited headers.
    for (const block of locations) expect(block).not.toContain('add_header ');
  });

  it('sets consistent CSP, MIME sniffing and framing policies at server scope without conflicting rules', () => {
    const nginx = readFileSync(join(FRONTEND_DIR, 'nginx.conf'), 'utf8');
    const [server, ...locations] = nginx.split(/^\s*location\s+/m);

    expect(server).toContain('add_header X-Content-Type-Options nosniff always;');
    expect(server).toContain('add_header X-Frame-Options SAMEORIGIN always;');

    const cspMatch = server.match(/add_header\s+Content-Security-Policy\s+"([^"]+)"\s+always;/);
    expect(cspMatch).not.toBeNull();

    const directives = new Map<string, string[]>();
    for (const part of cspMatch![1].split(';')) {
      const tokens = part.trim().split(/\s+/).filter(Boolean);
      if (tokens.length === 0) continue;
      const [name, ...values] = tokens;
      directives.set(name, values);
    }

    expect(directives.get('default-src')).toEqual(["'self'"]);
    expect(directives.get('base-uri')).toEqual(["'self'"]);
    expect(directives.get('object-src')).toEqual(["'none'"]);
    expect(directives.get('frame-ancestors')).toEqual(["'self'"]);
    expect(directives.get('form-action')).toEqual(["'self'"]);
    expect(directives.get('script-src')).toEqual(["'self'"]);
    expect(directives.get('script-src')).not.toContain("'unsafe-inline'");
    expect(directives.get('script-src')).not.toContain("'unsafe-eval'");
    expect(directives.get('style-src')).toEqual(["'self'", "'unsafe-inline'"]);
    expect(directives.get('img-src')).toEqual(["'self'", 'data:', 'blob:']);
    expect(directives.get('font-src')).toEqual(["'self'"]);
    expect(directives.get('connect-src')).toEqual(["'self'"]);
    expect(directives.get('manifest-src')).toEqual(["'self'"]);

    // A location-level add_header replaces, rather than extends, inherited headers.
    for (const block of locations) expect(block).not.toContain('add_header ');
  });
});
