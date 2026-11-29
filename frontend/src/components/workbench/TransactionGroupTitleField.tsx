import React from 'react';
import { Layers, RotateCcw } from 'lucide-react';
import { useReceiptWorkbench } from '../../context/ReceiptWorkbenchContext';
import { describeGroupTitleTargets } from './splitPreviewUtils';

export const TransactionGroupTitleField: React.FC = () => {
  const {
    groupTitle,
    setGroupTitle,
    isGroupTitleCustom,
    resetGroupTitle,
    defaultGroupTitle,
    splitPreview,
  } = useReceiptWorkbench();

  if (!splitPreview.hasMultiSplitTx) {
    return null;
  }

  const targetSummary = describeGroupTitleTargets(splitPreview);
  const inputId = 'transaction-group-title';
  const hintId = 'transaction-group-title-hint';

  return (
    <div className="pb-3.5 border-b border-slate-100 space-y-2">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-1.5">
        <div className="flex items-center gap-2 flex-wrap">
          <Layers className="w-4 h-4 text-blue-600 shrink-0" aria-hidden="true" />
          <label
            htmlFor={inputId}
            className="text-xs font-semibold text-slate-800"
          >
            Transaction Group Name
          </label>
          <span
            className={`text-[11px] font-semibold px-2 py-0.5 rounded-full border ${
              isGroupTitleCustom
                ? 'bg-blue-50 text-blue-700 border-blue-200'
                : 'bg-slate-100 text-slate-600 border-slate-200'
            }`}
          >
            {isGroupTitleCustom ? 'Custom' : 'Auto'}
          </span>
        </div>

        <p id={hintId} className="text-[11px] text-slate-500">
          {targetSummary}
        </p>
      </div>

      <div className="flex items-center gap-2">
        <input
          id={inputId}
          type="text"
          value={groupTitle}
          onChange={e => setGroupTitle(e.target.value)}
          placeholder={defaultGroupTitle || 'Store - YYYY-MM-DD'}
          aria-describedby={hintId}
          className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm bg-white text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500"
        />

        {isGroupTitleCustom && (
          <button
            type="button"
            onClick={resetGroupTitle}
            aria-label="Reset transaction group name to default"
            title={
              defaultGroupTitle
                ? `Reset to "${defaultGroupTitle}"`
                : 'Reset to default'
            }
            className="inline-flex items-center px-2.5 py-2 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-600 hover:text-slate-900 shrink-0 transition"
          >
            <RotateCcw className="w-3.5 h-3.5 sm:mr-1" aria-hidden="true" />
            <span className="hidden sm:inline">Reset</span>
          </button>
        )}
      </div>
    </div>
  );
};
