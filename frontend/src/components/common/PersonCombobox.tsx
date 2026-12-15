import React, { useEffect, useId, useRef, useState } from 'react';
import { Check, Plus, User, Users, X } from 'lucide-react';
import { Person } from '../../types';

export interface PersonSelection {
  personId: number | null;
  personName: string;
  isNew?: boolean;
}

export interface PersonComboboxProps {
  people: Person[];
  selectedPersonId: number | null;
  initialNewName?: string;
  currentAccountId?: number;
  currentCurrencyCode?: string | null;
  onChange: (selection: PersonSelection) => void;
  disabled?: boolean;
  placeholder?: string;
  id?: string;
  className?: string;
}

function normCurrency(raw?: string | null): string {
  const cleaned = raw?.trim().toUpperCase();
  return cleaned || 'EUR';
}

function normPersonName(raw: string): string {
  return raw.trim().toLowerCase().replace(/\s+/g, ' ');
}

export const PersonCombobox: React.FC<PersonComboboxProps> = ({
  people,
  selectedPersonId,
  initialNewName = '',
  currentAccountId,
  currentCurrencyCode,
  onChange,
  disabled = false,
  placeholder = 'Search or create person...',
  id: customId,
  className = '',
}) => {
  const generatedId = useId();
  const inputId = customId || `person-combobox-${generatedId}`;
  const listboxId = `${inputId}-listbox`;
  const targetCurrency = normCurrency(currentCurrencyCode);

  const externalName =
    initialNewName ||
    (selectedPersonId
      ? people.find((p) => p.id === selectedPersonId)?.display_name ?? ''
      : '');

  const [inputValue, setInputValue] = useState(externalName);
  const [selectedName, setSelectedName] = useState(externalName);
  const [isOpen, setIsOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);

  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listboxRef = useRef<HTMLUListElement>(null);
  const isClearingRef = useRef(false);

  useEffect(() => {
    setSelectedName(externalName);
    setInputValue(externalName);
  }, [externalName]);

  const trimmed = inputValue.trim();
  const query = trimmed.toLowerCase();
  const normalizedQuery = normPersonName(inputValue);

  const matchingPeople = people.filter((p) =>
    query ? p.display_name.toLowerCase().includes(query) : true
  );

  const exactMatchExists = people.some(
    (p) => normPersonName(p.display_name) === normalizedQuery
  );

  const showCreateOption = trimmed.length > 0 && !exactMatchExists;

  const isPersonSlotTaken = (person: Person): boolean =>
    person.accounts.some(
      (acc) =>
        acc.account_type === 'expense' &&
        normCurrency(acc.currency_code) === targetCurrency &&
        acc.firefly_account_id !== currentAccountId
    );

  type ComboboxOption =
    | { type: 'unlinked'; disabled: false }
    | { type: 'person'; person: Person; disabled: boolean }
    | { type: 'create'; name: string; disabled: false };

  const allOptions: ComboboxOption[] = [
    { type: 'unlinked', disabled: false },
    ...matchingPeople.map((person) => ({
      type: 'person' as const,
      person,
      disabled: isPersonSlotTaken(person),
    })),
    ...(showCreateOption
      ? [{ type: 'create' as const, name: trimmed, disabled: false as const }]
      : []),
  ];

  const handleSelectOption = (option: ComboboxOption) => {
    if (option.disabled) return;
    if (option.type === 'unlinked') {
      setSelectedName('');
      setInputValue('');
      setIsOpen(false);
      setActiveIndex(-1);
      onChange({ personId: null, personName: '', isNew: false });
    } else if (option.type === 'person') {
      setSelectedName(option.person.display_name);
      setInputValue(option.person.display_name);
      setIsOpen(false);
      setActiveIndex(-1);
      onChange({
        personId: option.person.id,
        personName: option.person.display_name,
        isNew: false,
      });
    } else {
      setSelectedName(option.name);
      setInputValue(option.name);
      setIsOpen(false);
      setActiveIndex(-1);
      onChange({ personId: null, personName: option.name, isNew: true });
    }
    inputRef.current?.focus();
  };

  const handleClear = (e: React.MouseEvent) => {
    e.stopPropagation();
    e.preventDefault();
    isClearingRef.current = true;
    if (inputRef.current) inputRef.current.value = '';
    setSelectedName('');
    setInputValue('');
    setIsOpen(false);
    setActiveIndex(-1);
    onChange({ personId: null, personName: '', isNew: false });
    inputRef.current?.focus();
    setTimeout(() => {
      isClearingRef.current = false;
    }, 50);
  };

  const handleFocus = () => {
    if (disabled || isClearingRef.current) return;
    setIsOpen(true);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (disabled) return;
    if (!isOpen && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      e.preventDefault();
      setIsOpen(true);
      setActiveIndex(0);
      return;
    }

    switch (e.key) {
      case 'ArrowDown':
        e.preventDefault();
        if (allOptions.length > 0) {
          setActiveIndex((prev) => (prev + 1) % allOptions.length);
        }
        break;
      case 'ArrowUp':
        e.preventDefault();
        if (allOptions.length > 0) {
          setActiveIndex((prev) => (prev <= 0 ? allOptions.length - 1 : prev - 1));
        }
        break;
      case 'Enter':
        e.preventDefault();
        if (isOpen && activeIndex >= 0 && allOptions[activeIndex]) {
          handleSelectOption(allOptions[activeIndex]);
        }
        break;
      case 'Escape':
        if (isOpen) {
          e.preventDefault();
          setIsOpen(false);
          setActiveIndex(-1);
          setInputValue(selectedName);
        }
        break;
      case 'Tab':
        setIsOpen(false);
        setActiveIndex(-1);
        setInputValue(selectedName);
        break;
      default:
        break;
    }
  };

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setIsOpen(false);
        setActiveIndex(-1);
        setInputValue(selectedName);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [selectedName]);

  useEffect(() => {
    if (isOpen && activeIndex >= 0 && listboxRef.current) {
      const activeEl = listboxRef.current.children[activeIndex] as HTMLElement | undefined;
      activeEl?.scrollIntoView?.({ block: 'nearest' });
    }
  }, [isOpen, activeIndex]);

  const hasValue = inputValue.trim().length > 0 || selectedPersonId !== null;

  return (
    <div ref={containerRef} className={`relative w-full ${className}`}>
      <div className="relative">
        <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none text-slate-400">
          <Users className="w-4 h-4" />
        </div>

        <input
          ref={inputRef}
          id={inputId}
          type="text"
          role="combobox"
          aria-expanded={isOpen}
          aria-haspopup="listbox"
          aria-autocomplete="list"
          aria-controls={listboxId}
          aria-activedescendant={
            isOpen && activeIndex >= 0 ? `${listboxId}-option-${activeIndex}` : undefined
          }
          autoComplete="off"
          disabled={disabled}
          placeholder={placeholder}
          value={inputValue}
          onChange={(e) => {
            setInputValue(e.target.value);
            if (!isOpen) setIsOpen(true);
            setActiveIndex(-1);
          }}
          onFocus={handleFocus}
          onKeyDown={handleKeyDown}
          className={`w-full pl-9 pr-8 py-2 text-sm bg-white border border-slate-300 rounded-lg shadow-xs transition-colors focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-600 text-slate-900 placeholder:text-slate-400 ${
            disabled ? 'bg-slate-100 cursor-not-allowed opacity-60' : ''
          }`}
        />

        {hasValue && !disabled && (
          <button
            type="button"
            aria-label="Clear person selection"
            onMouseDown={(e) => e.preventDefault()}
            onClick={handleClear}
            className="absolute inset-y-0 right-0 pr-2.5 flex items-center text-slate-400 hover:text-slate-600 transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        )}
      </div>

      {isOpen && (
        <div className="absolute z-50 left-0 right-0 mt-1 bg-white border border-slate-200 rounded-lg shadow-lg overflow-hidden max-h-60 overflow-y-auto">
          <ul
            ref={listboxRef}
            id={listboxId}
            role="listbox"
            aria-label="People suggestions"
            className="divide-y divide-slate-100 text-sm py-1"
          >
            <li
              id={`${listboxId}-option-0`}
              role="option"
              aria-selected={!selectedPersonId && !inputValue.trim()}
              onMouseEnter={() => setActiveIndex(0)}
              onMouseDown={(e) => {
                e.preventDefault();
                handleSelectOption(allOptions[0]);
              }}
              className={`px-3 py-2 cursor-pointer flex items-center justify-between transition-colors ${
                activeIndex === 0
                  ? 'bg-slate-100 text-slate-900 font-medium'
                  : 'text-slate-600 hover:bg-slate-50'
              }`}
            >
              <div className="flex items-center gap-2 text-slate-600">
                <User className="w-4 h-4 text-slate-400 shrink-0" />
                <span>(Unlinked person)</span>
              </div>
              {!selectedPersonId && !inputValue.trim() && (
                <Check className="w-4 h-4 text-slate-500 shrink-0" />
              )}
            </li>

            {matchingPeople.map((person, idx) => {
              const optionIndex = idx + 1;
              const isSelected = person.id === selectedPersonId;
              const isActive = optionIndex === activeIndex;
              const slotTaken = isPersonSlotTaken(person);
              const expenseCurrencies = person.accounts
                .filter((acc) => acc.account_type === 'expense')
                .map((acc) => normCurrency(acc.currency_code));

              return (
                <li
                  key={person.id}
                  id={`${listboxId}-option-${optionIndex}`}
                  role="option"
                  aria-selected={isSelected}
                  aria-disabled={slotTaken}
                  onMouseEnter={() => setActiveIndex(optionIndex)}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    if (!slotTaken) {
                      handleSelectOption({ type: 'person', person, disabled: false });
                    }
                  }}
                  className={`px-3 py-2 flex items-center justify-between transition-colors ${
                    slotTaken
                      ? 'text-slate-400 bg-slate-50 cursor-not-allowed'
                      : isActive
                      ? 'bg-indigo-50 text-indigo-900 font-medium cursor-pointer'
                      : 'text-slate-800 hover:bg-slate-50 cursor-pointer'
                  } ${isSelected ? 'bg-indigo-50/60 font-semibold' : ''}`}
                >
                  <div className="flex items-center gap-2 truncate">
                    <User
                      className={`w-4 h-4 shrink-0 ${
                        isSelected ? 'text-indigo-600' : 'text-slate-400'
                      }`}
                    />
                    <span className="truncate">{person.display_name}</span>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0 ml-2">
                    {expenseCurrencies.map((cur) => (
                      <span
                        key={cur}
                        className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 border border-slate-200"
                      >
                        {cur}
                      </span>
                    ))}
                    {slotTaken && (
                      <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-amber-50 text-amber-700 border border-amber-200">
                        {targetCurrency} expense slot taken
                      </span>
                    )}
                    {isSelected && <Check className="w-4 h-4 text-indigo-600 shrink-0" />}
                  </div>
                </li>
              );
            })}

            {showCreateOption && (
              <li
                id={`${listboxId}-option-${allOptions.length - 1}`}
                role="option"
                aria-selected={false}
                onMouseEnter={() => setActiveIndex(allOptions.length - 1)}
                onMouseDown={(e) => {
                  e.preventDefault();
                  handleSelectOption({ type: 'create', name: trimmed, disabled: false });
                }}
                className={`px-3 py-2 cursor-pointer flex items-center gap-2 transition-colors border-t border-slate-100 ${
                  activeIndex === allOptions.length - 1
                    ? 'bg-indigo-50 text-indigo-900 font-medium'
                    : 'text-indigo-600 hover:bg-indigo-50/60'
                }`}
              >
                <Plus className="w-4 h-4 text-indigo-600 shrink-0" />
                <span className="truncate">
                  Create new person &quot;<strong>{trimmed}</strong>&quot;
                </span>
              </li>
            )}
          </ul>
        </div>
      )}
    </div>
  );
};
