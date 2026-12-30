import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { X, type LucideIcon } from 'lucide-react';

export type Account = { id: number; name: string };
export const accountLabel = (account: Account) => `${account.name} (#${account.id})`;

interface Props {
  label: string;
  accounts: Account[];
  value: number | null;
  onChange: (id: number | null) => void;
  icon: LucideIcon;
  emptyMessage: string;
  noMatchMessage: string;
}

function highlight(text: string, query: string) {
  const at = query ? text.toLowerCase().indexOf(query) : -1;
  if (at === -1) return text;
  return <>
    {text.slice(0, at)}
    <strong className="font-bold text-indigo-600 underline underline-offset-2">{text.slice(at, at + query.length)}</strong>
    {text.slice(at + query.length)}
  </>;
}

export function AccountCombobox({ label, accounts, value, onChange, icon: Icon, emptyMessage, noMatchMessage }: Props) {
  const id = useId();
  const listboxId = `${id}-listbox`;
  const selected = accounts.find(account => account.id === value);
  const selectedLabel = selected ? accountLabel(selected) : '';
  const [text, setText] = useState(selectedLabel);
  const [prevSelectedLabel, setPrevSelectedLabel] = useState(selectedLabel);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);

  // Sync during render, not in an effect: a deferred mount effect could erase text typed right after the first paint.
  if (selectedLabel !== prevSelectedLabel) {
    setPrevSelectedLabel(selectedLabel);
    setText(selectedLabel);
  }
  useEffect(() => {
    if (open && active >= 0) listRef.current?.children[active]?.scrollIntoView({ block: 'nearest' });
  }, [open, active]);

  // The committed label lists every account; only typed text filters.
  const query = text === selectedLabel ? '' : text.trim().toLowerCase();
  const matches = accounts.filter(account => accountLabel(account).toLowerCase().includes(query));
  const empty = accounts.length === 0;
  const expanded = open && matches.length > 0;

  const close = () => {
    setOpen(false);
    setActive(-1);
    setText(selectedLabel);
  };
  const choose = (account: Account) => {
    onChange(account.id);
    setText(accountLabel(account));
    setOpen(false);
    setActive(-1);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      setOpen(true);
      const step = event.key === 'ArrowDown' ? 1 : -1;
      setActive(current => !matches.length ? -1
        : current < 0 ? (step > 0 ? 0 : matches.length - 1)
          : (current + step + matches.length) % matches.length);
    } else if (event.key === 'Enter') {
      // Never let Enter in a search field submit the association form.
      event.preventDefault();
      if (open && matches[active]) choose(matches[active]);
    } else if (event.key === 'Escape' && open) {
      event.preventDefault();
      event.stopPropagation();
      close();
    }
  };

  return (
    <div className="relative">
      <label htmlFor={id} className="block text-sm font-medium text-slate-700">{label}</label>
      <div className="relative mt-1">
        <Icon aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
        <input ref={inputRef} id={id} type="text" role="combobox" aria-expanded={expanded} aria-haspopup="listbox"
          aria-autocomplete="list" aria-controls={listboxId} autoComplete="off"
          aria-activedescendant={expanded && active >= 0 ? `${listboxId}-option-${active}` : undefined}
          aria-describedby={empty ? `${id}-empty` : undefined} disabled={empty}
          placeholder={empty ? '' : 'Search by name or Firefly ID'} value={text}
          onChange={event => { setText(event.target.value); setOpen(true); setActive(-1); }}
          onFocus={() => setOpen(true)} onBlur={close} onKeyDown={onKeyDown}
          className="w-full rounded-lg border border-slate-300 bg-white py-2 pl-9 pr-8 text-sm text-slate-900 shadow-xs transition-colors placeholder:text-slate-400 focus:border-indigo-600 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 disabled:cursor-not-allowed disabled:bg-slate-100 disabled:opacity-60" />
        {(text || selected) && !empty && (
          <button type="button" aria-label={`Clear ${label.toLowerCase()}`} onMouseDown={event => event.preventDefault()}
            onClick={() => { onChange(null); setText(''); inputRef.current?.focus(); }}
            className="absolute inset-y-0 right-0 flex items-center pr-2.5 text-slate-400 transition-colors hover:text-slate-600">
            <X className="h-4 w-4" />
          </button>
        )}
      </div>
      {empty && <p id={`${id}-empty`} className="mt-1 text-sm text-slate-500">{emptyMessage}</p>}
      {open && !empty && (
        <div className="absolute left-0 right-0 z-50 mt-1 max-h-60 overflow-y-auto rounded-lg border border-slate-200 bg-white shadow-lg">
          {!matches.length ? <p className="p-4 text-center text-xs font-medium text-slate-700">{noMatchMessage}</p> : (
            <ul ref={listRef} id={listboxId} role="listbox" aria-label={label} className="divide-y divide-slate-100 py-1 text-sm">
              {matches.map((account, index) => (
                <li key={account.id} id={`${listboxId}-option-${index}`} role="option" aria-label={accountLabel(account)}
                  aria-selected={account.id === value} onMouseEnter={() => setActive(index)}
                  onMouseDown={event => { event.preventDefault(); choose(account); }}
                  className={`flex cursor-pointer items-center justify-between px-3 py-2 transition-colors ${
                    index === active ? 'bg-indigo-50 font-medium text-indigo-900' : 'text-slate-800 hover:bg-slate-50'
                  } ${account.id === value ? 'font-semibold' : ''}`}>
                  <span className="truncate">{highlight(account.name, query)}</span>
                  <span className="ml-2 shrink-0 font-mono text-xs text-slate-400">{highlight(`#${account.id}`, query)}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
