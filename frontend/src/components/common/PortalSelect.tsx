import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Popover } from '@base-ui/react/popover';
import { Check, ChevronDown, X } from 'lucide-react';

export type PortalSelectBadgeTone = 'slate' | 'emerald' | 'indigo' | 'sky' | 'amber';

export interface PortalSelectOption {
  value: string;
  label: string;
  description?: string;
  badge?: string;
  badgeTone?: PortalSelectBadgeTone;
  keywords?: string;
  disabled?: boolean;
}

export interface PortalSelectProps {
  id?: string;
  ariaLabel?: string;
  listboxLabel: string;
  value: string;
  options: PortalSelectOption[];
  onChange: (value: string) => void;
  placeholder?: string;
  searchable?: boolean;
  clearable?: boolean;
  clearLabel?: string;
  clearAriaLabel?: string;
  disabled?: boolean;
  emptyMessage?: string;
  icon?: React.ReactNode;
  className?: string;
  buttonClassName?: string;
}

type RenderableOption =
  | { type: 'clear'; key: string; label: string }
  | { type: 'item'; key: string; option: PortalSelectOption };

// The portal may mount after the keyboard event that opened it.
function revealOption(option: HTMLLIElement | null) {
  option?.scrollIntoView({ block: 'nearest' });
}

const BADGE_CLASSES: Record<PortalSelectBadgeTone, string> = {
  slate: 'bg-slate-100 text-slate-700',
  emerald: 'bg-emerald-50 text-emerald-700',
  indigo: 'bg-indigo-50 text-indigo-700',
  sky: 'bg-sky-50 text-sky-700',
  amber: 'bg-amber-50 text-amber-800',
};

export const PortalSelect: React.FC<PortalSelectProps> = ({
  id: customId,
  ariaLabel,
  listboxLabel,
  value,
  options,
  onChange,
  placeholder = 'Select an option...',
  searchable = false,
  clearable = false,
  clearLabel = 'None (Clear)',
  clearAriaLabel = 'Clear selection',
  disabled = false,
  emptyMessage = 'No matching options found.',
  icon,
  className = '',
  buttonClassName = '',
}) => {
  const generatedId = useId();
  const controlId = customId || `portal-select-${generatedId}`;
  const listboxId = `${controlId}-listbox`;

  const containerRef = useRef<HTMLDivElement>(null);
  const portalContainerRef = useRef<HTMLElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const committedOnMouseDownRef = useRef(false);
  const selectedOption = useMemo(
    () => options.find((opt) => opt.value === value) ?? null,
    [options, value]
  );

  const [inputValue, setInputValue] = useState(selectedOption?.label ?? '');
  const [isOpen, setIsOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);

  useEffect(() => {
    // Keep the list inside the modal's accessibility tree, outside its scrolling panel.
    portalContainerRef.current = containerRef.current?.closest<HTMLElement>('[role="dialog"]') ?? document.body;
  }, []);

  useEffect(() => {
    setInputValue(selectedOption?.label ?? '');
  }, [selectedOption]);

  useEffect(() => {
    if (isOpen) {
      committedOnMouseDownRef.current = false;
    }
  }, [isOpen]);

  const closeMenu = () => {
    setIsOpen(false);
    setInputValue(selectedOption?.label ?? '');
    setActiveIndex(-1);
  };

  const isTypingQuery =
    searchable &&
    isOpen &&
    inputValue.trim().toLowerCase() !== (selectedOption?.label ?? '').trim().toLowerCase();

  const matchingOptions = useMemo(() => {
    const query = isTypingQuery ? inputValue.trim().toLowerCase() : '';
    if (!query) return options;
    return options.filter((opt) => {
      const haystack = [opt.label, opt.description ?? '', opt.badge ?? '', opt.keywords ?? '']
        .join(' ')
        .toLowerCase();
      return haystack.includes(query);
    });
  }, [options, inputValue, isTypingQuery]);

  const renderOptions: RenderableOption[] = useMemo(
    () => [
      ...(clearable && value !== ''
        ? [{ type: 'clear' as const, key: '__clear__', label: clearLabel }]
        : []),
      ...matchingOptions.map((option) => ({
        type: 'item' as const,
        key: option.value || '__empty__',
        option,
      })),
    ],
    [clearable, value, clearLabel, matchingOptions]
  );

  const isOptionDisabled = (entry: RenderableOption): boolean =>
    entry.type === 'item' && Boolean(entry.option.disabled);

  const activeOption = renderOptions[activeIndex];
  const activeOptionId = isOpen && activeOption && !isOptionDisabled(activeOption)
    ? `${listboxId}-option-${activeIndex}`
    : undefined;

  const openSelect = () => {
    const selected = renderOptions.findIndex(
      entry => entry.type === 'item' && entry.option.value === value && !entry.option.disabled
    );
    setActiveIndex(selected >= 0 ? selected : renderOptions.findIndex(entry => !isOptionDisabled(entry)));
    setIsOpen(true);
  };

  const moveActiveIndex = (step: 1 | -1) => {
    if (renderOptions.length === 0) return;
    const len = renderOptions.length;
    const start =
      activeIndex >= 0 && activeIndex < len ? activeIndex : step === 1 ? -1 : 0;
    for (let offset = 1; offset <= len; offset += 1) {
      const candidate = (((start + offset * step) % len) + len) % len;
      if (!isOptionDisabled(renderOptions[candidate])) {
        setActiveIndex(candidate);
        return;
      }
    }
  };

  const commitEntry = (entry: RenderableOption) => {
    if (isOptionDisabled(entry)) return;
    if (entry.type === 'clear') {
      setInputValue('');
      setIsOpen(false);
      setActiveIndex(-1);
      onChange('');
      return;
    }
    setInputValue(entry.option.label);
    setIsOpen(false);
    setActiveIndex(-1);
    onChange(entry.option.value);
  };

  const handleKeyDown = (
    e: React.KeyboardEvent<HTMLInputElement | HTMLButtonElement>
  ) => {
    if (disabled) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (!isOpen) {
        setIsOpen(true);
        const firstEnabled = renderOptions.findIndex((opt) => !isOptionDisabled(opt));
        setActiveIndex(firstEnabled);
      } else {
        moveActiveIndex(1);
      }
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (!isOpen) {
        setIsOpen(true);
        const revIndex = [...renderOptions]
          .reverse()
          .findIndex((opt) => !isOptionDisabled(opt));
        setActiveIndex(revIndex >= 0 ? renderOptions.length - 1 - revIndex : -1);
      } else {
        moveActiveIndex(-1);
      }
      return;
    }
    if (e.key === 'Escape' && isOpen) {
      e.preventDefault();
      e.nativeEvent.preventDefault?.();
      e.stopPropagation();
      e.nativeEvent.stopPropagation?.();
      closeMenu();
      return;
    }
    if (e.key === 'Tab') {
      setIsOpen(false);
      setInputValue(selectedOption?.label ?? '');
      setActiveIndex(-1);
      return;
    }
    if (!searchable && (e.key === ' ' || e.key === 'Enter')) {
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      e.preventDefault();
      if (e.repeat) return;
      if (isOpen) {
        if (activeOption) commitEntry(activeOption);
      } else {
        openSelect();
      }
      return;
    }
    if (searchable && e.key === 'Enter' && isOpen) {
      e.preventDefault();
      if (!e.repeat && activeOption) commitEntry(activeOption);
    }
  };

  // Powered by Base UI Popover positioning & dismissal
  // Source: https://base-ui.com/react/components/popover
  const popoverDropdown = (
    <Popover.Portal container={portalContainerRef}>
      <Popover.Positioner
        anchor={containerRef}
        side="bottom"
        align="start"
        sideOffset={4}
        collisionPadding={8}
        className="z-[60]"
      >
        <Popover.Popup
          id={listboxId}
          role="listbox"
          aria-label={listboxLabel}
          initialFocus={false}
          finalFocus={false}
          className="w-[max(var(--anchor-width,220px),220px)] max-h-[min(256px,var(--available-height,256px))] bg-white border border-slate-200 rounded-lg shadow-lg overflow-y-auto outline-none"
        >
          <ul role="presentation" className="divide-y divide-slate-100 text-xs py-1">
            {renderOptions.length === 0 ? (
              <li role="option" aria-disabled="true" className="px-3 py-2.5 text-slate-600 text-center italic">
                {searchable && inputValue.trim()
                  ? `No matches for "${inputValue.trim()}".`
                  : emptyMessage}
              </li>
            ) : (
              renderOptions.map((entry, idx) => {
                const optionId = `${listboxId}-option-${idx}`;
                const isActive = activeOptionId === optionId;
                if (entry.type === 'clear') {
                  return (
                    <li
                      key={entry.key}
                      ref={isActive ? revealOption : undefined}
                      id={optionId}
                      role="option"
                      aria-selected={false}
                      onMouseEnter={() => setActiveIndex(idx)}
                      onMouseDown={(e) => {
                        e.preventDefault();
                        committedOnMouseDownRef.current = true;
                        commitEntry(entry);
                      }}
                      onClick={() => {
                        if (committedOnMouseDownRef.current) {
                          committedOnMouseDownRef.current = false;
                          return;
                        }
                        commitEntry(entry);
                      }}
                      className={`px-3 py-2 cursor-pointer text-slate-600 italic transition-colors ${
                        isActive ? 'bg-slate-100 outline-2 -outline-offset-2 outline-indigo-600' : 'hover:bg-slate-50'
                      }`}
                    >
                      {entry.label}
                    </li>
                  );
                }

                const opt = entry.option;
                const isCurrent = opt.value === value;
                const optDisabled = Boolean(opt.disabled);
                const badgeClass = BADGE_CLASSES[opt.badgeTone ?? 'slate'];

                return (
                  <li
                    key={entry.key}
                    ref={isActive ? revealOption : undefined}
                    id={optionId}
                    role="option"
                    aria-selected={isCurrent}
                    aria-disabled={optDisabled || undefined}
                    onMouseEnter={() => {
                      if (!optDisabled) setActiveIndex(idx);
                    }}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      if (!optDisabled) {
                        committedOnMouseDownRef.current = true;
                      }
                      commitEntry(entry);
                    }}
                    onClick={() => {
                      if (committedOnMouseDownRef.current) {
                        committedOnMouseDownRef.current = false;
                        return;
                      }
                      commitEntry(entry);
                    }}
                    className={`px-3 py-2 flex items-center justify-between gap-2 transition-colors ${
                      optDisabled
                        ? 'opacity-50 cursor-not-allowed text-slate-400'
                        : isActive
                          ? 'bg-indigo-50 text-indigo-900 cursor-pointer outline-2 -outline-offset-2 outline-indigo-600'
                          : isCurrent
                            ? 'bg-slate-50 text-slate-900 font-medium cursor-pointer'
                            : 'text-slate-700 hover:bg-slate-50 cursor-pointer'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="font-medium truncate">{opt.label}</div>
                      {opt.description && (
                        <div className="text-[11px] text-slate-600 truncate">
                          {opt.description}
                        </div>
                      )}
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {opt.badge && (
                        <span
                          className={`px-1.5 py-0.5 rounded text-[11px] font-semibold tabular-nums ${badgeClass}`}
                        >
                          {opt.badge}
                        </span>
                      )}
                      {isCurrent && <Check className="w-3.5 h-3.5 text-indigo-600 shrink-0" />}
                    </div>
                  </li>
                );
              })
            )}
          </ul>
        </Popover.Popup>
      </Popover.Positioner>
    </Popover.Portal>
  );

  return (
    <Popover.Root
      open={isOpen}
      onOpenChange={(nextOpen, eventDetails) => {
        if (disabled && nextOpen) return;
        if (!nextOpen && eventDetails.reason === 'outside-press') {
          const target = eventDetails.event?.target as Node | null;
          if (target && containerRef.current?.contains(target)) {
            return;
          }
        }
        if (nextOpen) {
          committedOnMouseDownRef.current = false;
          setIsOpen(true);
        } else {
          closeMenu();
        }
      }}
    >
      <div ref={containerRef} className={className}>
      {searchable ? (
        <div className="relative">
          {icon && (
            <span className="absolute left-2.5 top-2.5 pointer-events-none flex items-center">
              {icon}
            </span>
          )}
          <input
            ref={inputRef}
            id={controlId}
            type="text"
            role="combobox"
            aria-label={ariaLabel}
            disabled={disabled}
            aria-expanded={isOpen}
            aria-controls={isOpen ? listboxId : undefined}
            aria-activedescendant={activeOptionId}
            aria-autocomplete="list"
            value={inputValue}
            onFocus={() => {
              if (!disabled) setIsOpen(true);
            }}
            onChange={(e) => {
              setInputValue(e.target.value);
              setIsOpen(true);
              setActiveIndex(-1);
            }}
            onKeyDown={handleKeyDown}
            placeholder={placeholder}
            className={`w-full ${
              icon ? 'pl-8' : 'pl-3'
            } pr-8 py-2 border border-slate-300 bg-white rounded-lg text-sm focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 outline-none disabled:bg-slate-100 disabled:text-slate-500`}
          />
          {clearable && value !== '' && !disabled ? (
            <button
              type="button"
              aria-label={clearAriaLabel}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                setInputValue('');
                setIsOpen(false);
                setActiveIndex(-1);
                onChange('');
              }}
              className="absolute inset-y-0 right-0 pr-2.5 flex items-center text-slate-400 hover:text-slate-600"
            >
              <X className="w-4 h-4" />
            </button>
          ) : (
            <button
              type="button"
              tabIndex={-1}
              disabled={disabled}
              aria-label={`Toggle ${listboxLabel}`}
              onMouseDown={(e) => {
                e.preventDefault();
                if (!disabled) {
                  setIsOpen((prev) => !prev);
                  inputRef.current?.focus();
                }
              }}
              className="absolute inset-y-0 right-0 pr-2.5 flex items-center text-slate-400 hover:text-slate-600 disabled:opacity-50"
            >
              <ChevronDown
                className={`w-4 h-4 transition-transform motion-reduce:transition-none ${isOpen ? 'rotate-180' : ''}`}
              />
            </button>
          )}
        </div>
      ) : (
        <button
          id={controlId}
          type="button"
          role="combobox"
          aria-label={ariaLabel}
          aria-haspopup="listbox"
          aria-expanded={isOpen}
          aria-controls={isOpen ? listboxId : undefined}
          aria-activedescendant={activeOptionId}
          disabled={disabled}
          onClick={isOpen ? closeMenu : openSelect}
          onKeyDown={handleKeyDown}
          onKeyUp={(e) => {
            if (!disabled && e.key === ' ' && !e.altKey && !e.ctrlKey && !e.metaKey) {
              e.preventDefault();
            }
          }}
          className={`w-full px-3 py-2 border border-slate-300 bg-white rounded-lg text-sm text-left flex items-center justify-between gap-2 focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 outline-none disabled:bg-slate-100 disabled:text-slate-500 ${buttonClassName}`}
        >
          <span className="flex items-center space-x-2 min-w-0 flex-1">
            {icon && <span className="shrink-0 flex items-center">{icon}</span>}
            <span
              className={`truncate ${
                selectedOption ? 'text-slate-900' : 'text-slate-600'
              }`}
            >
              {selectedOption?.label ?? placeholder}
            </span>
          </span>
          <span className="flex items-center space-x-1.5 shrink-0">
            {selectedOption?.badge && (
              <span
                className={`px-1.5 py-0.5 rounded text-[11px] font-semibold tabular-nums ${
                  BADGE_CLASSES[selectedOption.badgeTone ?? 'slate']
                }`}
              >
                {selectedOption.badge}
              </span>
            )}
            <ChevronDown
              className={`w-4 h-4 text-slate-400 transition-transform motion-reduce:transition-none ${
                isOpen ? 'rotate-180' : ''
              }`}
            />
          </span>
        </button>
      )}
      {popoverDropdown}
    </div>
    </Popover.Root>
  );
};
