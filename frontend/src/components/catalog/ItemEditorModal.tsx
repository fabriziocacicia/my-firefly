import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, Package, RefreshCw } from 'lucide-react';
import { api } from '../../api/client';
import { useModalBackdropClose } from '../../hooks/useModalBackdropClose';
import { useModalKeyboard } from '../../hooks/useModalKeyboard';
import {
  Brand,
  FireflyCategoryBrief,
  FireflySyncJob,
  MeasureUnit,
  Product,
  SaleMode,
  Tag,
  TagImplication,
} from '../../types';
import { PortalSelect, PortalSelectOption } from '../common/PortalSelect';
import { TagMultiCombobox } from '../common/TagMultiCombobox';
import {
  formatFireflyDescriptionPreview,
  pruneRedundantAncestorTagIds,
  toMeasureUnit,
} from '../workbench/productUtils';

const PACKAGED_UNIT_OPTIONS: PortalSelectOption[] = [
  { value: 'g', label: 'g (→ €/kg)' },
  { value: 'kg', label: 'kg' },
  { value: 'ml', label: 'ml (→ €/L)' },
  { value: 'l', label: 'L' },
  { value: 'pcs', label: 'pcs' },
];

const LOOSE_WEIGHT_UNIT_OPTIONS: PortalSelectOption[] = [
  { value: 'kg', label: 'kg' },
  { value: 'g', label: 'g (→ €/kg)' },
  { value: 'l', label: 'L' },
  { value: 'ml', label: 'ml (→ €/L)' },
];

interface ItemEditorModalProps {
  isOpen: boolean;
  editingProduct?: Product | null;
  initialName?: string;
  initialCategoryName?: string | null;
  initialTagNames?: string[];
  onClose: () => void;
  onSaved: (product: Product, wasEdited: boolean) => void | Promise<void>;
  onPropagationJobStarted?: (job: FireflySyncJob) => void;
}

export const ItemEditorModal: React.FC<ItemEditorModalProps> = ({
  isOpen,
  editingProduct = null,
  initialName = '',
  initialCategoryName = null,
  initialTagNames = [],
  onClose,
  onSaved,
  onPropagationJobStarted,
}) => {
  const [name, setName] = useState('');
  const [brands, setBrands] = useState<Brand[]>([]);
  const [selectedBrandId, setSelectedBrandId] = useState('');
  const [newBrandName, setNewBrandName] = useState('');
  const [showNewBrand, setShowNewBrand] = useState(false);

  const [saleMode, setSaleMode] = useState<SaleMode>('packaged');
  const [packCount, setPackCount] = useState('1');
  const [unitSize, setUnitSize] = useState('500');
  const [defaultUnit, setDefaultUnit] = useState<MeasureUnit>('g');

  const [categories, setCategories] = useState<FireflyCategoryBrief[]>([]);
  const [selectedCategoryName, setSelectedCategoryName] = useState('');

  const [tags, setTags] = useState<Tag[]>([]);
  const [implications, setImplications] = useState<TagImplication[]>([]);
  const [selectedTagIds, setSelectedTagIds] = useState<number[]>([]);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [pendingPropagationProduct, setPendingPropagationProduct] = useState<Product | null>(null);
  const [propagating, setPropagating] = useState(false);
  const [propagationNotice, setPropagationNotice] = useState<string | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const nameInputRef = useRef<HTMLInputElement>(null);

  const initialTagNamesKey = initialTagNames.join('\0');

  useEffect(() => {
    // Reset on close too, so a reopen renders the form (and its focus target) immediately.
    setPendingPropagationProduct(null);
    setPropagationNotice(null);
    if (!isOpen) return;
    setError(null);
    setNewBrandName('');
    setShowNewBrand(false);

    if (editingProduct) {
      setName(editingProduct.name);
      setSelectedBrandId(editingProduct.brand_id ? String(editingProduct.brand_id) : '');
      setSaleMode(editingProduct.sale_mode || 'packaged');
      setPackCount(String(editingProduct.pack_count || 1));
      setUnitSize(String(editingProduct.unit_size || editingProduct.package_size || 1));
      setDefaultUnit(toMeasureUnit(editingProduct.default_unit));
      setSelectedCategoryName(editingProduct.firefly_category_name || '');
      setSelectedTagIds(editingProduct.tags.map(t => t.id));
    } else {
      setName(initialName);
      setSelectedBrandId('');
      setSaleMode('packaged');
      setPackCount('1');
      setUnitSize('500');
      setDefaultUnit('g');
      setSelectedCategoryName(initialCategoryName || '');
      setSelectedTagIds([]);
    }

    let cancelled = false;
    Promise.allSettled([
      api.products.listBrands(),
      api.firefly.getCategories(),
      api.tags.list(),
      api.tags.listImplications(),
    ]).then(async ([brandsRes, catsRes, tagsRes, impsRes]) => {
      if (cancelled) return;
      if (brandsRes.status === 'fulfilled') setBrands(brandsRes.value);
      if (catsRes.status === 'fulfilled') setCategories(catsRes.value);
      const loadedImplications = impsRes.status === 'fulfilled' ? impsRes.value : [];
      if (impsRes.status === 'fulfilled') {
        setImplications(loadedImplications);
        if (editingProduct) {
          setSelectedTagIds(prev => pruneRedundantAncestorTagIds(prev, loadedImplications));
        }
      }
      if (tagsRes.status === 'fulfilled') {
        let loadedTags = tagsRes.value;
        if (!editingProduct && initialTagNames.length > 0) {
          const cleanInitial = initialTagNames
            .map(n => n.trim())
            .filter(Boolean);
          const hasMissing = cleanInitial.some(
            name => !loadedTags.some(t => t.name.trim().toLowerCase() === name.toLowerCase())
          );
          if (hasMissing) {
            try {
              const syncRes = await api.tags.syncFirefly();
              if (!cancelled && syncRes.tags) {
                loadedTags = syncRes.tags;
              }
            } catch {
              // Keep locally loaded tags if Firefly tag sync fails
            }
          }
          if (!cancelled) {
            const byLower = new Map(
              loadedTags.map(t => [t.name.trim().toLowerCase(), t.id])
            );
            const preselectedIds: number[] = [];
            for (const rawName of cleanInitial) {
              const matchedId = byLower.get(rawName.toLowerCase());
              if (matchedId !== undefined && !preselectedIds.includes(matchedId)) {
                preselectedIds.push(matchedId);
              }
            }
            setSelectedTagIds(pruneRedundantAncestorTagIds(preselectedIds, loadedImplications));
          }
        }
        if (!cancelled) setTags(loadedTags);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [isOpen, editingProduct, initialName, initialCategoryName, initialTagNamesKey]);

  const activeBrandName = useMemo(() => {
    if (showNewBrand && newBrandName.trim()) return newBrandName.trim();
    return brands.find(b => String(b.id) === selectedBrandId)?.name || null;
  }, [showNewBrand, newBrandName, brands, selectedBrandId]);

  const fireflyPreview = useMemo(
    () =>
      formatFireflyDescriptionPreview({
        name,
        brandName: activeBrandName,
        saleMode,
        packCount: parseInt(packCount, 10) || 1,
        unitSize: parseFloat(unitSize) || 1,
        defaultUnit,
      }),
    [name, activeBrandName, saleMode, packCount, unitSize, defaultUnit]
  );

  const brandOptions = useMemo<PortalSelectOption[]>(
    () => brands.map(b => ({ value: String(b.id), label: b.name })),
    [brands]
  );

  const categoryOptions = useMemo<PortalSelectOption[]>(() => {
    const options = categories.map(cat => ({ value: cat.name, label: cat.name }));
    const isCustomCategory =
      selectedCategoryName &&
      !categories.some(c => c.name.toLowerCase() === selectedCategoryName.toLowerCase());
    return isCustomCategory
      ? [{ value: selectedCategoryName, label: selectedCategoryName }, ...options]
      : options;
  }, [categories, selectedCategoryName]);

  const busy = submitting || propagating;
  const backdropHandlers = useModalBackdropClose({ onClose, disabled: busy });
  useModalKeyboard({
    dialogRef,
    onClose,
    isOpen,
    disabled: busy,
    initialFocusRef: nameInputRef,
  });

  if (!isOpen) return null;

  const handleQuickCreateBrand = async () => {
    if (!newBrandName.trim()) return;
    try {
      const created = await api.products.createBrand({ name: newBrandName.trim() });
      setBrands(prev => (prev.some(b => b.id === created.id) ? prev : [...prev, created]));
      setSelectedBrandId(String(created.id));
      setNewBrandName('');
      setShowNewBrand(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create brand');
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;

    const parsedPackCount = saleMode === 'loose_weight' ? 1 : parseInt(packCount, 10);
    const parsedUnitSize = saleMode === 'loose_weight' ? 1 : parseFloat(unitSize);

    if (saleMode === 'packaged') {
      if (isNaN(parsedPackCount) || parsedPackCount < 1) {
        setError('Pack count must be at least 1.');
        return;
      }
      if (isNaN(parsedUnitSize) || parsedUnitSize <= 0) {
        setError('Unit size must be greater than zero.');
        return;
      }
    }

    setSubmitting(true);
    setError(null);
    try {
      let brandId: number | null = selectedBrandId ? Number(selectedBrandId) : null;
      if (showNewBrand && newBrandName.trim()) {
        const createdBrand = await api.products.createBrand({ name: newBrandName.trim() });
        brandId = createdBrand.id;
      }

      const matchedCat = categories.find(
        c => c.name.toLowerCase() === selectedCategoryName.trim().toLowerCase()
      );

      if (editingProduct) {
        const updated = await api.products.update(editingProduct.id, {
          name: name.trim(),
          brand_id: brandId,
          sale_mode: saleMode,
          pack_count: parsedPackCount,
          unit_size: parsedUnitSize,
          default_unit: defaultUnit,
          firefly_category_id: matchedCat?.id ?? null,
          firefly_category_name: selectedCategoryName.trim() || null,
          tag_ids: selectedTagIds,
        });
        await onSaved(updated, true);
        if ((updated.affected_firefly_count ?? 0) > 0) {
          setPendingPropagationProduct(updated);
        } else {
          onClose();
        }
      } else {
        const created = await api.products.create({
          name: name.trim(),
          brand_id: brandId ?? undefined,
          sale_mode: saleMode,
          pack_count: parsedPackCount,
          unit_size: parsedUnitSize,
          default_unit: defaultUnit,
          firefly_category_id: matchedCat?.id ?? null,
          firefly_category_name: selectedCategoryName.trim() || null,
          tag_ids: selectedTagIds,
        });
        await onSaved(created, false);
        onClose();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save item');
    } finally {
      setSubmitting(false);
    }
  };

  const handleConfirmPropagate = async () => {
    if (!pendingPropagationProduct) return;
    setPropagating(true);
    setError(null);
    try {
      const job = await api.products.propagateFirefly(pendingPropagationProduct.id);
      onPropagationJobStarted?.(job);
      setPropagationNotice(
        `Started background Firefly sync for ${job.total_splits} linked entries. Live progress is visible on the item card and Associated tab.`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to start Firefly sync');
    } finally {
      setPropagating(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="item-editor-title"
      {...backdropHandlers}
      className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-xs flex items-center justify-center p-4"
    >
      <div
        ref={dialogRef}
        className="bg-white rounded-2xl max-w-lg w-full p-6 shadow-xl border border-slate-200 max-h-[90vh] overflow-y-auto"
      >
        <div className="flex items-center justify-between mb-4">
          <div className="flex items-center space-x-2">
            <Package className="w-5 h-5 text-blue-600" />
            <h2 id="item-editor-title" className="text-lg font-bold text-slate-900">
              {editingProduct ? 'Edit Canonical Item' : 'New Canonical Item'}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close item editor"
            className="min-w-8 min-h-8 text-slate-600 hover:text-slate-900 text-lg font-bold"
          >
            &times;
          </button>
        </div>

        {pendingPropagationProduct ? (
          <div className="space-y-4">
            <div className="p-4 rounded-xl bg-amber-50 border border-amber-200 flex items-start space-x-3">
              <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
              <div className="text-xs text-amber-900 space-y-1">
                <p className="font-bold text-sm">Propagate changes to Firefly III?</p>
                <p>
                  <strong>
                    {pendingPropagationProduct.firefly_description || pendingPropagationProduct.name}
                  </strong>{' '}
                  has <strong>{pendingPropagationProduct.affected_firefly_count}</strong> linked
                  transaction(s) in Firefly III. Confirm if you want to overwrite their
                  description, category, and expanded tags to match this item card.
                </p>
              </div>
            </div>

            {propagationNotice && (
              <div className="p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-800 flex items-center">
                <CheckCircle2 className="w-4 h-4 mr-2 shrink-0" />
                {propagationNotice}
              </div>
            )}

            {error && (
              <div className="p-2.5 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-700">
                {error}
              </div>
            )}

            <div className="flex justify-end space-x-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-100 rounded-lg"
              >
                {propagationNotice ? 'Close' : 'Skip (Keep Local Only)'}
              </button>
              {!propagationNotice && (
                <button
                  type="button"
                  disabled={propagating}
                  onClick={handleConfirmPropagate}
                  className="px-4 py-2 bg-blue-600 hover:bg-blue-700 disabled:bg-slate-300 text-white rounded-lg text-xs font-semibold inline-flex items-center"
                >
                  <RefreshCw className={`w-3.5 h-3.5 mr-1.5 ${propagating ? 'animate-spin' : ''}`} />
                  {propagating
                    ? 'Updating Firefly...'
                    : `Update ${pendingPropagationProduct.affected_firefly_count} Firefly Transaction(s)`}
                </button>
              )}
            </div>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label htmlFor="item-name" className="block text-xs font-semibold text-slate-700 mb-1">
                Item Name (without brand or size) *
              </label>
              <input
                id="item-name"
                type="text"
                required
                ref={nameInputRef}
                value={name}
                onChange={e => setName(e.target.value)}
                placeholder="e.g. Fusilli Integrali Bio, Uova Bio, Mele Rosse"
                className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
              {fireflyPreview && (
                <p className="mt-1 text-[11px] text-slate-500">
                  Firefly transaction title:{' '}
                  <strong className="text-slate-800">{fireflyPreview}</strong>
                </p>
              )}
            </div>

            <div className="grid grid-cols-2 items-end gap-3">
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label
                    htmlFor="item-brand"
                    className="block text-xs font-semibold text-slate-700"
                  >
                    Brand
                  </label>
                  <button
                    type="button"
                    onClick={() => setShowNewBrand(v => !v)}
                    className="min-h-6 text-[11px] font-semibold text-blue-700 hover:text-blue-800"
                  >
                    {showNewBrand ? 'Choose existing' : '+ New'}
                  </button>
                </div>
                {showNewBrand ? (
                  <div className="flex space-x-1.5">
                    <input
                      id="item-brand"
                      type="text"
                      value={newBrandName}
                      onChange={e => setNewBrandName(e.target.value)}
                      placeholder="Brand..."
                      className="flex-1 min-w-0 px-2.5 py-2 border border-slate-300 rounded-lg text-xs"
                    />
                    <button
                      type="button"
                      onClick={handleQuickCreateBrand}
                      className="px-2.5 py-2 bg-slate-800 text-white rounded-lg text-xs font-semibold hover:bg-slate-900"
                    >
                      Add
                    </button>
                  </div>
                ) : (
                  <PortalSelect
                    id="item-brand"
                    searchable
                    clearable
                    clearLabel="No Brand / Generic"
                    clearAriaLabel="Clear brand"
                    listboxLabel="Brands"
                    placeholder="No Brand / Generic"
                    value={selectedBrandId}
                    options={brandOptions}
                    onChange={setSelectedBrandId}
                  />
                )}
              </div>

              <div>
                <label
                  htmlFor="item-category"
                  className="block text-xs font-semibold text-slate-700 mb-1"
                >
                  Firefly Category
                </label>
                <PortalSelect
                  id="item-category"
                  searchable
                  clearable
                  clearLabel="No Category"
                  clearAriaLabel="Clear category"
                  listboxLabel="Firefly categories"
                  placeholder="No Category"
                  value={selectedCategoryName}
                  options={categoryOptions}
                  onChange={setSelectedCategoryName}
                />
              </div>
            </div>

            <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-700">
                  Sale Mode &amp; Packaging
                </span>
                <div className="inline-flex rounded-lg bg-slate-200/80 p-0.5 text-[11px] font-semibold">
                  <button
                    type="button"
                    aria-pressed={saleMode === 'packaged'}
                    onClick={() => setSaleMode('packaged')}
                    className={`px-2.5 py-1 rounded-md transition ${
                      saleMode === 'packaged'
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600'
                    }`}
                  >
                    Packaged
                  </button>
                  <button
                    type="button"
                    aria-pressed={saleMode === 'loose_weight'}
                    onClick={() => {
                      setSaleMode('loose_weight');
                      if (defaultUnit === 'pcs') setDefaultUnit('kg');
                    }}
                    className={`px-2.5 py-1 rounded-md transition ${
                      saleMode === 'loose_weight'
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600'
                    }`}
                  >
                    Loose Weight
                  </button>
                </div>
              </div>

              {saleMode === 'packaged' ? (
                <div className="grid grid-cols-3 gap-2.5">
                  <div>
                    <label htmlFor="item-pack-count" className="block text-[11px] font-semibold text-slate-600 mb-1">
                      Units / Pack
                    </label>
                    <input
                      id="item-pack-count"
                      inputMode="numeric"
                      type="number"
                      min="1"
                      step="1"
                      required
                      value={packCount}
                      onChange={e => setPackCount(e.target.value)}
                      className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg text-sm bg-white"
                    />
                  </div>
                  <div>
                    <label htmlFor="item-unit-size" className="block text-[11px] font-semibold text-slate-600 mb-1">
                      Size / Unit
                    </label>
                    <input
                      id="item-unit-size"
                      inputMode="decimal"
                      type="number"
                      step="any"
                      min="0.001"
                      required
                      value={unitSize}
                      onChange={e => setUnitSize(e.target.value)}
                      className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg text-sm bg-white"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="item-measure-unit"
                      className="block text-[11px] font-semibold text-slate-600 mb-1"
                    >
                      Measure
                    </label>
                    <PortalSelect
                      id="item-measure-unit"
                      listboxLabel="Measure units"
                      value={defaultUnit}
                      options={PACKAGED_UNIT_OPTIONS}
                      onChange={value => setDefaultUnit(value as MeasureUnit)}
                    />
                  </div>
                </div>
              ) : (
                <div>
                  <label
                    htmlFor="item-weighed-unit"
                    className="block text-[11px] font-semibold text-slate-600 mb-1"
                  >
                    Weighed Unit
                  </label>
                  <PortalSelect
                    id="item-weighed-unit"
                    listboxLabel="Weighed units"
                    value={defaultUnit}
                    options={LOOSE_WEIGHT_UNIT_OPTIONS}
                    onChange={value => setDefaultUnit(value as MeasureUnit)}
                  />
                </div>
              )}
            </div>

            <div className="space-y-1.5">
              <label htmlFor="item-tags" className="block text-xs font-semibold text-slate-700">Firefly Tags</label>
              <TagMultiCombobox
                id="item-tags"
                tags={tags}
                implications={implications}
                selectedTagIds={selectedTagIds}
                onChange={setSelectedTagIds}
                onTagCreated={created =>
                  setTags(prev =>
                    prev.some(t => t.id === created.id) ? prev : [...prev, created]
                  )
                }
              />
            </div>

            {editingProduct?.aliases && editingProduct.aliases.length > 0 && (
              <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200 text-[11px] text-slate-600">
                <span className="font-semibold block mb-1">Linked Firefly Aliases:</span>
                <div className="flex flex-wrap gap-1">
                  {editingProduct.aliases.map(a => (
                    <span
                      key={a.id}
                      className="bg-white border border-slate-200 px-2 py-0.5 rounded"
                    >
                      {a.raw_description}
                    </span>
                  ))}
                </div>
              </div>
            )}

            {error && (
              <div className="p-2.5 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-700">
                {error}
              </div>
            )}

            <div className="flex justify-end space-x-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-100 rounded-lg"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting || !name.trim()}
                className="px-4 py-2 bg-blue-600 hover:bg-blue-700 disabled:bg-slate-300 text-white rounded-lg text-xs font-semibold"
              >
                {submitting ? 'Saving...' : editingProduct ? 'Save Changes' : 'Create Item'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
};
