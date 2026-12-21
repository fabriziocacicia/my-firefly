import { describe, expect, it } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { basename, join, sep } from 'node:path';

// Static guard for the "Frontend UI Invariants" listed in AGENTS.md.

const SRC_DIR = join(import.meta.dir, '..');
const BACKDROP_HOOK_FILE = 'hooks/useModalBackdropClose.ts';

interface SourceFile {
  path: string;
  content: string;
}

const BARE_BACKDROP_CHECK =
  /\.target\s*[!=]==?\s*[\w.]*currentTarget\b|\.currentTarget\s*[!=]==?\s*[\w.]*\.target\b/;
const NATIVE_SELECT = /<select[\s>]/;
const ARIA_MODAL = /aria-modal=(?:"true"|\{true\})/;

function isModalComponentFile(path: string): boolean {
  return /Modal.*\.tsx$/.test(basename(path));
}

function isModalFile(file: SourceFile): boolean {
  return isModalComponentFile(file.path) || ARIA_MODAL.test(file.content);
}

function findBareBackdropHandlers(files: SourceFile[]): string[] {
  return files
    .filter(file => file.path !== BACKDROP_HOOK_FILE && BARE_BACKDROP_CHECK.test(file.content))
    .map(
      file =>
        `${file.path}: bare "e.target === e.currentTarget" backdrop check; use useModalBackdropClose instead`,
    );
}

function findNativeSelectsInModals(files: SourceFile[]): string[] {
  return files
    .filter(file => isModalComponentFile(file.path) && NATIVE_SELECT.test(file.content))
    .map(file => `${file.path}: native <select> inside a modal; use PortalSelect instead`);
}

function findMissingModalHooks(files: SourceFile[]): string[] {
  return files.filter(isModalFile).flatMap(file =>
    ['useModalBackdropClose', 'useModalKeyboard']
      .filter(hook => !new RegExp(`\\b${hook}\\(`).test(file.content))
      .map(hook => `${file.path}: modal does not call ${hook}`),
  );
}

function hookOptions(content: string, hook: string): string[] {
  return [...content.matchAll(new RegExp(`\\b${hook}\\(\\{([\\s\\S]*?)\\}\\)`, 'g'))].map(match => match[1]);
}

function findUnboundDialogRefs(files: SourceFile[]): string[] {
  return files.flatMap(file =>
    hookOptions(file.content, 'useModalKeyboard')
      .map(options => options.match(/\bdialogRef\b(?:\s*:\s*(\w+))?/))
      .flatMap(match => (match ? [match[1] ?? 'dialogRef'] : []))
      .filter(refName => !file.content.includes(`ref={${refName}}`))
      .map(
        refName =>
          `${file.path}: useModalKeyboard dialogRef "${refName}" is never bound with ref={${refName}} on the dialog panel`,
      ),
  );
}

function disabledFlags(content: string, hook: string): string {
  const flags = hookOptions(content, hook).map(
    options => options.match(/\bdisabled\s*:\s*([^,\n}]+)/)?.[1].trim() ?? 'none',
  );
  return flags.sort().join(', ');
}

function findMismatchedDisabledFlags(files: SourceFile[]): string[] {
  return files.flatMap(file => {
    const backdrop = disabledFlags(file.content, 'useModalBackdropClose');
    const keyboard = disabledFlags(file.content, 'useModalKeyboard');
    return backdrop === keyboard
      ? []
      : [
          `${file.path}: useModalBackdropClose and useModalKeyboard must receive the same disabled flag (got [${backdrop}] vs [${keyboard}])`,
        ];
  });
}

function findAutoFocusInModals(files: SourceFile[]): string[] {
  return files
    .filter(file => isModalFile(file) && /\bautoFocus\b/.test(file.content))
    .map(file => `${file.path}: autoFocus inside a modal; pass initialFocusRef to useModalKeyboard instead`);
}

function loadSourceFiles(): SourceFile[] {
  return readdirSync(SRC_DIR, { recursive: true, encoding: 'utf8' })
    .filter(path => /\.tsx?$/.test(path) && !/\.(test|spec)\.tsx?$/.test(path))
    .map(path => ({
      path: path.split(sep).join('/'),
      content: readFileSync(join(SRC_DIR, path), 'utf8'),
    }));
}

describe('modal UI invariants (see AGENTS.md "Frontend UI Invariants")', () => {
  const sourceFiles = loadSourceFiles();

  it('scans the backdrop hook file and the modal files it is meant to guard', () => {
    expect(sourceFiles.map(file => file.path)).toContain(BACKDROP_HOOK_FILE);
    expect(sourceFiles.filter(isModalFile).length).toBeGreaterThan(0);
  });

  it('has no bare e.target === e.currentTarget backdrop handlers', () => {
    expect(findBareBackdropHandlers(sourceFiles)).toEqual([]);
  });

  it('has no native <select> elements inside *Modal*.tsx components', () => {
    expect(findNativeSelectsInModals(sourceFiles)).toEqual([]);
  });

  it('has every modal call useModalBackdropClose and useModalKeyboard', () => {
    expect(findMissingModalHooks(sourceFiles)).toEqual([]);
  });

  it('binds every useModalKeyboard dialogRef to the dialog panel', () => {
    expect(findUnboundDialogRefs(sourceFiles)).toEqual([]);
  });

  it('passes the same disabled busy flag to both modal hooks', () => {
    expect(findMismatchedDisabledFlags(sourceFiles)).toEqual([]);
  });

  it('uses initialFocusRef instead of autoFocus inside modals', () => {
    expect(findAutoFocusInModals(sourceFiles)).toEqual([]);
  });
});

describe('modal UI invariant checks detect violations', () => {
  it('flags a bare backdrop handler outside the hook file', () => {
    const files = [
      { path: 'components/FooModal.tsx', content: 'onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}' },
      { path: BACKDROP_HOOK_FILE, content: 'e.target === e.currentTarget' },
    ];

    expect(findBareBackdropHandlers(files)).toEqual([
      'components/FooModal.tsx: bare "e.target === e.currentTarget" backdrop check; use useModalBackdropClose instead',
    ]);
  });

  it('flags a native <select> in a modal component but not elsewhere', () => {
    const files = [
      { path: 'components/FooModal.tsx', content: '<select\n  value={x}>' },
      { path: 'pages/FooPage.tsx', content: '<select value={x}>' },
    ];

    expect(findNativeSelectsInModals(files)).toEqual([
      'components/FooModal.tsx: native <select> inside a modal; use PortalSelect instead',
    ]);
  });

  it('flags modals, including inline aria-modal dialogs, that skip a modal hook', () => {
    const files = [
      { path: 'components/FooModal.tsx', content: 'useModalBackdropClose({ onClose });' },
      { path: 'pages/FooPage.tsx', content: '<div role="dialog" aria-modal="true">' },
      { path: 'components/Popover.tsx', content: '<div role="dialog">' },
    ];

    expect(findMissingModalHooks(files)).toEqual([
      'components/FooModal.tsx: modal does not call useModalKeyboard',
      'pages/FooPage.tsx: modal does not call useModalBackdropClose',
      'pages/FooPage.tsx: modal does not call useModalKeyboard',
    ]);
  });

  it('flags a dialog panel that is not bound to the ref passed as dialogRef', () => {
    const files = [
      { path: 'components/FooModal.tsx', content: 'useModalKeyboard({ dialogRef: panelRef, onClose });\n<div ref={otherRef}>' },
      { path: 'components/BarModal.tsx', content: 'useModalKeyboard({ dialogRef, onClose });\n<div ref={dialogRef}>' },
    ];

    expect(findUnboundDialogRefs(files)).toEqual([
      'components/FooModal.tsx: useModalKeyboard dialogRef "panelRef" is never bound with ref={panelRef} on the dialog panel',
    ]);
  });

  it('flags modal hooks that receive different disabled busy flags', () => {
    const files = [
      {
        path: 'components/FooModal.tsx',
        content: 'useModalBackdropClose({ onClose, disabled: saving });\nuseModalKeyboard({ dialogRef, onClose });',
      },
      {
        path: 'components/BarModal.tsx',
        content: 'useModalBackdropClose({\n  onClose,\n  disabled: busy,\n});\nuseModalKeyboard({ dialogRef, disabled: busy });',
      },
    ];

    expect(findMismatchedDisabledFlags(files)).toEqual([
      'components/FooModal.tsx: useModalBackdropClose and useModalKeyboard must receive the same disabled flag (got [saving] vs [none])',
    ]);
  });

  it('flags autoFocus inside modals', () => {
    const files = [
      { path: 'components/FooModal.tsx', content: '<input autoFocus />' },
      { path: 'components/common/StoreCombobox.tsx', content: 'autoFocus={autoFocus}' },
    ];

    expect(findAutoFocusInModals(files)).toEqual([
      'components/FooModal.tsx: autoFocus inside a modal; pass initialFocusRef to useModalKeyboard instead',
    ]);
  });
});
