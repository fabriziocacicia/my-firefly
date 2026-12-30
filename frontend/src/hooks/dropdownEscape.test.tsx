import { useRef, useState, type ReactNode } from 'react';
import { afterEach, describe, expect, it, mock, spyOn } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { act, createEvent, fireEvent, render, screen } from '@testing-library/react';
import { Wallet } from 'lucide-react';
import { api } from '../api/client';
import { AccountCombobox } from '../components/accounts/AccountCombobox';
import { CategoryCombobox } from '../components/common/CategoryCombobox';
import { CompanyCombobox } from '../components/common/CompanyCombobox';
import { PersonCombobox } from '../components/common/PersonCombobox';
import { PortalSelect } from '../components/common/PortalSelect';
import { StoreCombobox } from '../components/common/StoreCombobox';
import { TagCombobox } from '../components/common/TagCombobox';
import { TagMultiCombobox } from '../components/common/TagMultiCombobox';
import { ProductCombobox } from '../components/workbench/ProductCombobox';
import { FireflyBillCombobox } from '../components/workflows/FireflyBillCombobox';
import { FireflyTagCombobox } from '../components/workflows/FireflyTagCombobox';
import { useModalKeyboard } from './useModalKeyboard';

function Dialog({ children }: { children: ReactNode }) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const [isOpen, setIsOpen] = useState(true);
  useModalKeyboard({ dialogRef, isOpen, onClose: () => setIsOpen(false) });
  return isOpen ? <div role="dialog" ref={dialogRef}>{children}</div> : null;
}

const noop = () => {};
const tags = [{ id: 1, name: 'Food', group: '', color: '' }];
const dropdowns = {
  AccountCombobox: (
    <AccountCombobox
      label="Account"
      accounts={[{ id: 1, name: 'Bank' }]}
      value={null}
      icon={Wallet}
      emptyMessage="Empty"
      noMatchMessage="No match"
      onChange={noop}
    />
  ),
  CategoryCombobox: <CategoryCombobox categories={['Food']} selectedCategory={null} onChange={noop} />,
  CompanyCombobox: <CompanyCombobox companies={[]} selectedCompanyId={null} onChange={noop} />,
  PersonCombobox: <PersonCombobox people={[]} selectedPersonId={null} onChange={noop} />,
  PortalSelect: <PortalSelect listboxLabel="Units" options={[]} value="" onChange={noop} />,
  StoreCombobox: <StoreCombobox value={1} accountNameHint="Shop" onChange={noop} />,
  TagCombobox: <TagCombobox tags={tags} value={1} onChange={noop} />,
  TagMultiCombobox: (
    <TagMultiCombobox tags={tags} implications={[]} selectedTagIds={[]} onChange={noop} onTagCreated={noop} />
  ),
  ProductCombobox: <ProductCombobox selectedProductName="" onSelect={noop} onRequestCreate={noop} />,
  FireflyBillCombobox: <FireflyBillCombobox bills={[]} value={null} onChange={noop} />,
  FireflyTagCombobox: (
    <FireflyTagCombobox id="tags" label="Tags" tags={[]} availableTags={['Food']} onChange={noop} />
  ),
};

describe('dropdowns inside a modal', () => {
  afterEach(() => mock.restore());

  it('covers every custom dropdown that handles Escape', () => {
    const dir = join(import.meta.dir, '..', 'components');
    const missing = readdirSync(dir, { recursive: true, encoding: 'utf8' })
      .filter(path => path.endsWith('.tsx') && !/\.(test|spec)\.tsx$/.test(path))
      .filter(path => {
        const source = readFileSync(join(dir, path), 'utf8');
        return /role=["'](?:combobox|listbox)["']/.test(source) && /['"]Escape['"]/.test(source);
      })
      .filter(path => !Object.hasOwn(dropdowns, basename(path, '.tsx')));
    expect(missing).toEqual([]);
  });

  it.each(Object.entries(dropdowns))('%s consumes only the first Escape', async (_, dropdown) => {
    spyOn(api.firefly, 'searchExpenseAccounts').mockResolvedValue([{ id: 1, name: 'Shop' }]);
    spyOn(api.products, 'list').mockResolvedValue([]);
    render(<Dialog>{dropdown}</Dialog>);
    const control = screen.getByRole('combobox');
    await act(async () => {
      fireEvent.keyDown(control, { key: 'ArrowDown' });
    });
    expect(screen.getByRole('listbox')).toBeTruthy();

    const escape = createEvent.keyDown(control, { key: 'Escape' });
    fireEvent(control, escape);
    expect(escape.defaultPrevented).toBe(true);
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(screen.queryByRole('dialog')).not.toBeNull();
    expect(document.activeElement).toBe(control);

    fireEvent.keyDown(control, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it.each([
    ['TagCombobox', 'Escape', 'Food'],
    ['TagCombobox', 'Tab', 'Food'],
    ['TagMultiCombobox', 'Tab', 'Fo'],
    ['ProductCombobox', 'Tab', 'Fo'],
  ] as const)('%s closes on %s and leaves the input at %s', (name, key, value) => {
    render(dropdowns[name]);
    const control = screen.getByRole('combobox');
    fireEvent.change(control, { target: { value: 'Fo' } });
    expect(screen.getByRole('listbox')).toBeTruthy();
    expect(fireEvent.keyDown(control, { key })).toBe(key === 'Tab');
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(screen.getByDisplayValue(value)).toBe(control);
  });
});
