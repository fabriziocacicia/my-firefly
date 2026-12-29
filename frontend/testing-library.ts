import { afterEach } from 'bun:test';
import { cleanup } from '@testing-library/react';
import packageJson from './package.json';

(globalThis as { __APP_VERSION__?: string }).__APP_VERSION__ = packageJson.version;

// A failed assertion on a DOM node would otherwise print happy-dom's whole object graph,
// about 20 MB per node, enough to stall CI until the job timeout.
Object.defineProperty(Node.prototype, Bun.inspect.custom, {
  value(this: Node) {
    return this instanceof Element ? this.outerHTML : this.nodeName;
  },
});

afterEach(() => {
  cleanup();
});
