import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, ReceiptText, X } from 'lucide-react';
import { usePortalDropdown } from '../../hooks/usePortalDropdown';
import { FireflyBillBrief } from '../../types';

export interface FireflyBillComboboxProps {
  id?: string;
  value: number | null;
  bills: FireflyBillBrief[];
  onChange: (billId: number | null) => void;
  disabled?: boolean;
  placeholder?: string;
}

function formatBillAmount(bill: FireflyBillBrief): string | null {
  const minNum = bill.amount_min ? Number(bill.amount_min) : NaN;
  const maxNum = bill.amount_max ? Number(bill.amount_max) : NaN;
  const symbol =
    !bill.currency_code || bill.currency_code.toUpperCase() === 'EUR'
      ? '€'
      : `${bill.currency_code.toUpperCase()} `;

  if (Number.isFinite(minNum) && Number.isFinite(maxNum)) {
    if (Math.abs(minNum - maxNum) < 0.005) {
      return `${symbol}${minNum.toFixed(2)}`;
    }
    return `${symbol}${minNum.toFixed(2)}–${maxNum.toFixed(2)}`;
  }
  if (Number.isFinite(minNum)) return `${symbol}${minNum.toFixed(2)}`;
  if (Number.isFinite(maxNum)) return `${symbol}${maxNum.toFixed(2)}`;
  return null;
}

function formatBillMeta(bill: FireflyBillBrief): string | null {
  const parts: string[] = [];
  const amt = formatBillAmount(bill);
  if (amt) parts.push(amt);
  if (bill.repeat_freq) parts.push(bill.repeat_freq);
  return parts.length > 0 ? parts.join(' • ') : null;
}

type BillOption = { type: 'clear' } | { type: 'bill'; bill: FireflyBillBrief };

export const FireflyBillCombobox: React.FC<FireflyBillComboboxProps> = ({
  id: customId,
  value,
  bills,
  onChange,
  disabled = false,
  placeholder = 'Search Firefly bill (optional)...',
}) => {
  const generatedId = useId();
  const inputId = customId || `firefly-bill-combobox-${generatedId}`;
  const listboxId = `${inputId}-listbox`;

  const inputRef = useRef<HTMLInputElement>(null);
  const selectedBill = useMemo(
    () => bills.find((b) => b.id === value) ?? null,
    [bills, value]
  );

  const [inputValue, setInputValue] = useState(selectedBill?.name ?? '');
  const [isOpen, setIsOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);

  useEffect(() => {
    setInputValue(selectedBill?.name ?? '');
  }, [selectedBill]);

  const { containerRef, dropdownRef, dropdownRect } = usePortalDropdown({
    isOpen,
    onClose: () => {
      setIsOpen(false);
      setInputValue(selectedBill?.name ?? '');
      setActiveIndex(-1);
    },
    minWidth: 260,
    preferredMaxHeight: 240,
    deps: [bills.length, inputValue],
  });

  const isTypingQuery =
    isOpen &&
    inputValue.trim().toLowerCase() !== (selectedBill?.name ?? '').trim().toLowerCase();

  const matchingBills = useMemo(() => {
    const query = isTypingQuery ? inputValue.trim().toLowerCase() : '';
    if (!query) return bills;
    return bills.filter((bill) => {
      const freq = bill.repeat_freq?.toLowerCase() ?? '';
      return (
        bill.name.toLowerCase().includes(query) ||
        freq.includes(query) ||
        String(bill.id).includes(query)
      );
    });
  }, [bills, inputValue, isTypingQuery]);

  const options: BillOption[] = useMemo(
    () => [
      ...(value !== null ? [{ type: 'clear' as const }] : []),
      ...matchingBills.map((bill) => ({ type: 'bill' as const, bill })),
    ],
    [matchingBills, value]
  );

  const selectOption = (opt: BillOption) => {
    if (opt.type === 'clear') {
      setInputValue('');
      setIsOpen(false);
      setActiveIndex(-1);
      onChange(null);
      return;
    }
    setInputValue(opt.bill.name);
    setIsOpen(false);
    setActiveIndex(-1);
    onChange(opt.bill.id);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (disabled) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (!isOpen) {
        setIsOpen(true);
        setActiveIndex(options.length > 0 ? 0 : -1);
      } else if (options.length > 0) {
        setActiveIndex((prev) => (prev < options.length - 1 ? prev + 1 : 0));
      }
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (!isOpen) {
        setIsOpen(true);
        setActiveIndex(options.length > 0 ? options.length - 1 : -1);
      } else if (options.length > 0) {
        setActiveIndex((prev) => (prev > 0 ? prev - 1 : options.length - 1));
      }
      return;
    }
    if (e.key === 'Escape' && isOpen) {
      e.preventDefault();
      e.nativeEvent.preventDefault?.();
      setIsOpen(false);
      setInputValue(selectedBill?.name ?? '');
      setActiveIndex(-1);
      return;
    }
    if (e.key === 'Tab') {
      setIsOpen(false);
      setInputValue(selectedBill?.name ?? '');
      setActiveIndex(-1);
      return;
    }
    if (e.key === 'Enter' && isOpen) {
      e.preventDefault();
      if (activeIndex >= 0 && activeIndex < options.length) {
        selectOption(options[activeIndex]);
      }
    }
  };

  const selectedMeta = selectedBill ? formatBillMeta(selectedBill) : null;

  const portalDropdown =
    isOpen && dropdownRect && typeof document !== 'undefined'
      ? createPortal(
          <div
            ref={dropdownRef}
            style={{
              position: 'fixed',
              top: dropdownRect.top,
              left: dropdownRect.left,
              width: dropdownRect.width,
              maxHeight: dropdownRect.maxHeight,
              zIndex: 60,
            }}
            className="bg-white border border-slate-200 rounded-lg shadow-lg overflow-y-auto"
          >
            <ul
              id={listboxId}
              role="listbox"
              aria-label="Firefly bill suggestions"
              className="divide-y divide-slate-100 text-xs py-1"
            >
              {options.length === 0 ? (
                <li className="px-3 py-2.5 text-slate-400 text-center italic">
                  {bills.length === 0
                    ? 'No bills found in Firefly III.'
                    : `No bills match "${inputValue.trim()}".`}
                </li>
              ) : (
                options.map((opt, idx) => {
                  const isActive = activeIndex === idx;
                  if (opt.type === 'clear') {
                    return (
                      <li
                        key="clear-bill"
                        role="option"
                        aria-selected={false}
                        onMouseEnter={() => setActiveIndex(idx)}
                        onMouseDown={(e) => {
                          e.preventDefault();
                          selectOption(opt);
                        }}
                        className={`px-3 py-2 cursor-pointer text-slate-500 italic transition-colors ${
                          isActive ? 'bg-slate-100' : 'hover:bg-slate-50'
                        }`}
                      >
                        No bill linked (Clear)
                      </li>
                    );
                  }

                  const bill = opt.bill;
                  const isCurrent = bill.id === value;
                  const meta = formatBillMeta(bill);

                  return (
                    <li
                      key={bill.id}
                      role="option"
                      aria-selected={isCurrent}
                      onMouseEnter={() => setActiveIndex(idx)}
                      onMouseDown={(e) => {
                        e.preventDefault();
                        selectOption(opt);
                      }}
                      className={`px-3 py-2 flex items-center justify-between gap-2 cursor-pointer transition-colors ${
                        isActive
                          ? 'bg-indigo-50 text-indigo-900'
                          : isCurrent
                            ? 'bg-slate-50 text-slate-900 font-medium'
                            : 'text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span className="font-medium truncate">{bill.name}</span>
                          {bill.active === false && (
                            <span className="px-1.5 py-0.5 rounded bg-slate-200 text-slate-600 text-[10px] font-semibold">
                              Inactive
                            </span>
                          )}
                        </div>
                        {meta && (
                          <div className="text-[11px] text-slate-500 truncate">{meta}</div>
                        )}
                      </div>
                      {isCurrent && (
                        <Check className="w-3.5 h-3.5 text-indigo-600 shrink-0" />
                      )}
                    </li>
                  );
                })
              )}
            </ul>
          </div>,
          document.body
        )
      : null;

  return (
    <div ref={containerRef}>
      <div className="relative">
        <ReceiptText className="w-4 h-4 text-slate-400 absolute left-2.5 top-2.5 pointer-events-none" />
        <input
          ref={inputRef}
          id={inputId}
          type="text"
          role="combobox"
          disabled={disabled}
          aria-expanded={isOpen}
          aria-controls={listboxId}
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
          className="w-full pl-8 pr-8 py-2 border border-slate-300 bg-white rounded-lg text-sm focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 outline-none disabled:bg-slate-100"
        />
        {value !== null && !disabled ? (
          <button
            type="button"
            aria-label="Clear Firefly bill"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => selectOption({ type: 'clear' })}
            className="absolute inset-y-0 right-0 pr-2.5 flex items-center text-slate-400 hover:text-slate-600"
          >
            <X className="w-4 h-4" />
          </button>
        ) : (
          <button
            type="button"
            tabIndex={-1}
            disabled={disabled}
            aria-label="Toggle Firefly bills list"
            onMouseDown={(e) => {
              e.preventDefault();
              if (!disabled) {
                setIsOpen((prev) => !prev);
                inputRef.current?.focus();
              }
            }}
            className="absolute inset-y-0 right-0 pr-2.5 flex items-center text-slate-400 hover:text-slate-600"
          >
            <ChevronDown className="w-4 h-4" />
          </button>
        )}
      </div>
      {portalDropdown}
      {selectedMeta && (
        <p className="mt-1 text-[11px] text-slate-500">
          Linked bill: <span className="font-medium text-slate-700">{selectedMeta}</span>
        </p>
      )}
    </div>
  );
};
