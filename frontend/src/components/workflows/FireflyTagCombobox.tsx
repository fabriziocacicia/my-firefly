import React, { useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Plus, Tag as TagIcon, X } from 'lucide-react';
import { usePortalDropdown } from '../../hooks/usePortalDropdown';

export interface FireflyTagComboboxProps {
  id: string;
  label: string;
  tags: string[];
  availableTags: string[];
  onChange: (nextTags: string[]) => void;
  placeholder?: string;
}

type TagOption =
  | { type: 'existing'; name: string }
  | { type: 'create'; name: string };

export const FireflyTagCombobox: React.FC<FireflyTagComboboxProps> = ({
  id,
  label,
  tags,
  availableTags,
  onChange,
  placeholder = 'Search or add Firefly tags...',
}) => {
  const listboxId = `${id}-listbox`;
  const inputRef = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState('');
  const [isOpen, setIsOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);

  const { containerRef, dropdownRef, dropdownRect } = usePortalDropdown({
    isOpen,
    onClose: () => {
      setIsOpen(false);
      setActiveIndex(-1);
    },
    minWidth: 220,
    preferredMaxHeight: 200,
    deps: [tags.length, draft],
  });

  const addTagsList = (items: string[]) => {
    const cleaned = items.map((item) => item.trim()).filter(Boolean);
    if (cleaned.length === 0) return;

    const merged = [...tags];
    for (const tag of cleaned) {
      if (!merged.some((existing) => existing.toLowerCase() === tag.toLowerCase())) {
        merged.push(tag);
      }
    }
    onChange(merged);
    setDraft('');
    setActiveIndex(-1);
  };

  const options = useMemo<TagOption[]>(() => {
    const selectedLower = new Set(tags.map((t) => t.toLowerCase()));
    const trimmed = draft.trim();
    const queryLower = trimmed.toLowerCase();

    const matchingTags = availableTags
      .filter(
        (tag) =>
          !selectedLower.has(tag.toLowerCase()) &&
          (!queryLower || tag.toLowerCase().includes(queryLower))
      )
      .slice(0, 30);

    const exactMatch =
      trimmed.length === 0 ||
      selectedLower.has(queryLower) ||
      matchingTags.some((t) => t.toLowerCase() === queryLower);

    const showCreate = trimmed.length > 0 && !exactMatch && !trimmed.includes(',');

    return [
      ...matchingTags.map((name) => ({ type: 'existing' as const, name })),
      ...(showCreate ? [{ type: 'create' as const, name: trimmed }] : []),
    ];
  }, [availableTags, draft, tags]);

  const handleSelectOption = (option: TagOption) => {
    addTagsList([option.name]);
    setIsOpen(false);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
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
      setActiveIndex(-1);
      return;
    }
    if (e.key === 'Tab') {
      setIsOpen(false);
      setActiveIndex(-1);
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      if (isOpen && activeIndex >= 0 && activeIndex < options.length) {
        handleSelectOption(options[activeIndex]);
      } else {
        addTagsList(draft.split(','));
        setIsOpen(false);
      }
    }
  };

  const portalDropdown =
    isOpen && options.length > 0 && dropdownRect && typeof document !== 'undefined'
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
              aria-label={`${label} suggestions`}
              className="divide-y divide-slate-100 text-xs py-1"
            >
              {options.map((opt, idx) => {
                const isActive = activeIndex === idx;
                return (
                  <li
                    key={`${opt.type}-${opt.name}`}
                    role="option"
                    aria-selected={isActive}
                    onMouseEnter={() => setActiveIndex(idx)}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      handleSelectOption(opt);
                    }}
                    className={`px-3 py-1.5 flex items-center gap-1.5 cursor-pointer transition-colors ${
                      opt.type === 'create'
                        ? 'bg-indigo-50/70 text-indigo-700 font-medium'
                        : isActive
                          ? 'bg-indigo-50 text-indigo-900'
                          : 'text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    {opt.type === 'create' ? (
                      <>
                        <Plus className="w-3 h-3 shrink-0" />
                        <span>Add &quot;{opt.name}&quot;</span>
                      </>
                    ) : (
                      <span>{opt.name}</span>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>,
          document.body
        )
      : null;

  return (
    <div ref={containerRef}>
      <label htmlFor={id} className="block text-xs font-semibold text-slate-700 mb-1">
        {label}
      </label>
      <div className="flex space-x-2">
        <div className="relative flex-1">
          <TagIcon className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2.5 pointer-events-none" />
          <input
            ref={inputRef}
            id={id}
            type="text"
            role="combobox"
            aria-expanded={isOpen}
            aria-controls={listboxId}
            aria-autocomplete="list"
            value={draft}
            onFocus={() => setIsOpen(true)}
            onChange={(e) => {
              setDraft(e.target.value);
              setIsOpen(true);
              setActiveIndex(-1);
            }}
            onKeyDown={handleKeyDown}
            placeholder={placeholder}
            className="w-full pl-8 pr-3 py-1.5 border border-slate-300 bg-white rounded-lg text-xs focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 outline-none"
          />
        </div>
        <button
          type="button"
          onClick={() => {
            addTagsList(draft.split(','));
            setIsOpen(false);
          }}
          disabled={!draft.trim()}
          className="px-2.5 py-1.5 bg-slate-100 hover:bg-slate-200 disabled:opacity-50 text-slate-700 rounded-lg text-xs font-medium inline-flex items-center space-x-1 transition"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>Add</span>
        </button>
      </div>
      {portalDropdown}
      {tags.length > 0 && (
        <div className="flex flex-wrap gap-1.5 mt-2">
          {tags.map((tag) => (
            <span
              key={tag}
              className="inline-flex items-center space-x-1 px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-700 border border-indigo-200 text-xs font-medium"
            >
              <span>{tag}</span>
              <button
                type="button"
                onClick={() => onChange(tags.filter((item) => item !== tag))}
                aria-label={`Remove tag ${tag}`}
                className="text-indigo-500 hover:text-indigo-800"
              >
                <X className="w-3 h-3" />
              </button>
            </span>
          ))}
        </div>
      )}
    </div>
  );
};
