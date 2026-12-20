import { describe, expect, it } from 'bun:test';
import { render, screen } from '@testing-library/react';
import packageJson from '../package.json';
import { AppFooter } from './App';
import { APP_VERSION, resolveAppVersion } from './version';

describe('frontend version', () => {
  it('trims valid injected versions and falls back on blank or missing values', () => {
    expect(resolveAppVersion(' 1.2.3 ')).toBe('1.2.3');
    expect(resolveAppVersion(undefined)).toBe('0.0.0-unknown');
    expect(resolveAppVersion('')).toBe('0.0.0-unknown');
    expect(resolveAppVersion('   ')).toBe('0.0.0-unknown');
  });

  it('exposes the version from package.json via APP_VERSION', () => {
    expect(APP_VERSION).toBe(packageJson.version);
  });

  it('renders the injected application version in the footer landmark', () => {
    render(<AppFooter />);
    const footer = screen.getByRole('contentinfo');
    expect(footer.textContent).toContain(`Firefly III Companion Hub v${packageJson.version}`);
  });

  it('renders an explicit version prop when provided', () => {
    render(<AppFooter version="2.3.4" />);
    const footer = screen.getByRole('contentinfo');
    expect(footer.textContent).toContain('Firefly III Companion Hub v2.3.4');
  });

  it('uses WCAG AA contrast for footer text', () => {
    render(<AppFooter />);
    const footer = screen.getByRole('contentinfo');
    expect(footer.className).toContain('text-slate-500');
    expect(footer.className).not.toContain('text-slate-400');
  });
});
