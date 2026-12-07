import { afterEach } from 'bun:test';
import { cleanup } from '@testing-library/react';
import packageJson from './package.json';

(globalThis as { __APP_VERSION__?: string }).__APP_VERSION__ = packageJson.version;

afterEach(() => {
  cleanup();
});
