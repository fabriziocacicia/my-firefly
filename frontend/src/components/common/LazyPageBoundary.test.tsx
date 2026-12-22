import React from 'react';
import { afterEach, beforeEach, expect, it, mock, spyOn } from 'bun:test';
import { render, screen } from '@testing-library/react';
import { LazyPageBoundary } from './LazyPageBoundary';

function BrokenPage(): React.ReactElement {
  throw new Error('boom');
}

beforeEach(() => {
  spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  mock.restore();
});

it('shows a reload prompt when the page throws', () => {
  render(
    <LazyPageBoundary>
      <BrokenPage />
    </LazyPageBoundary>
  );

  expect(screen.getByRole('alert').textContent).toContain('Something went wrong on this page');
  expect(screen.getByRole('button', { name: 'Reload app' })).toBeTruthy();
});

it('keeps the error until the key changes, then renders the new page', () => {
  const { rerender } = render(
    <LazyPageBoundary key="catalog">
      <BrokenPage />
    </LazyPageBoundary>
  );
  expect(screen.getByRole('alert')).toBeTruthy();

  rerender(
    <LazyPageBoundary key="catalog">
      <p>Workbench</p>
    </LazyPageBoundary>
  );
  expect(screen.getByRole('alert')).toBeTruthy();
  expect(screen.queryByText('Workbench')).toBeNull();

  rerender(
    <LazyPageBoundary key="workbench">
      <p>Workbench</p>
    </LazyPageBoundary>
  );
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.getByText('Workbench')).toBeTruthy();
});
