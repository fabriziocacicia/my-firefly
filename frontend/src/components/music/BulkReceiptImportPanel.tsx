import React, { useEffect, useRef, useState } from 'react';
import { AlertCircle, FileText, Sparkles, Upload, X } from 'lucide-react';
import { api } from '../../api/client';
import type { MusicOrderParseResponse, MusicStoreInfo } from '../../types';

interface BulkReceiptImportPanelProps {
  store: MusicStoreInfo;
  onParsed: (result: MusicOrderParseResponse) => void;
}

export const BulkReceiptImportPanel: React.FC<BulkReceiptImportPanelProps> = ({
  store,
  onParsed,
}) => {
  const [rawText, setRawText] = useState('');
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [parsing, setParsing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abortControllerRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    abortControllerRef.current?.abort();
    setParsing(false);
  }, [store.id]);

  const handleClearFile = () => {
    setSelectedFile(null);
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  };

  const handleParse = async () => {
    setError(null);
    if (!rawText.trim() && !selectedFile) {
      setError('Paste receipt text or choose a .rtf, .txt, or .eml file first.');
      return;
    }

    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;

    setParsing(true);
    try {
      const parsed = await api.musicOrders.parseReceipt({
        store_account_id: store.id,
        raw_text: rawText,
        file: selectedFile,
        signal: controller.signal,
      });
      if (!mountedRef.current || controller.signal.aborted) {
        return;
      }
      onParsed(parsed);
    } catch (err: any) {
      if (!mountedRef.current || controller.signal.aborted || err?.name === 'AbortError') {
        return;
      }
      setError(err?.message || 'Could not parse receipt input.');
    } finally {
      if (mountedRef.current && abortControllerRef.current === controller) {
        setParsing(false);
      }
    }
  };

  return (
    <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <div className="p-2 rounded-lg bg-rose-50 text-rose-600">
            <Sparkles className="w-4 h-4" />
          </div>
          <div>
            <h2 className="text-sm font-bold text-slate-900">
              Bulk Import from Receipt — {store.name}
            </h2>
            <p className="text-xs text-slate-500">
              Pre-fills the editable order form below so you can review and tweak tracks or totals before posting.
            </p>
          </div>
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="p-3 bg-rose-50 border border-rose-200 rounded-xl text-xs text-rose-800 flex items-start gap-2"
        >
          <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
          <span>{error}</span>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <div className="lg:col-span-2">
          <label
            htmlFor="bulk-receipt-text"
            className="block text-xs font-semibold text-slate-700 mb-1"
          >
            Paste confirmation email text
          </label>
          <textarea
            id="bulk-receipt-text"
            rows={5}
            value={rawText}
            onChange={(e) => setRawText(e.target.value)}
            placeholder={`Paste ${store.name} receipt email content here...`}
            className="w-full px-3 py-2 border border-slate-300 rounded-xl text-xs font-mono bg-slate-50/50 focus:bg-white focus:outline-none focus:ring-2 focus:ring-rose-500"
          />
        </div>

        <div className="flex flex-col justify-between gap-3">
          <div>
            <label
              htmlFor="bulk-receipt-file"
              className="block text-xs font-semibold text-slate-700 mb-1"
            >
              Upload receipt file (.rtf, .txt, .eml)
            </label>
            <div className="border border-dashed border-slate-300 rounded-xl p-3 bg-slate-50/60 space-y-2">
              <div className="flex items-center gap-2 text-xs text-slate-600">
                <Upload className="w-4 h-4 text-slate-400 shrink-0" />
                <input
                  ref={fileInputRef}
                  id="bulk-receipt-file"
                  type="file"
                  accept=".rtf,.txt,.eml,text/plain,application/rtf,message/rfc822"
                  onChange={(e) => setSelectedFile(e.target.files?.[0] ?? null)}
                  className="block w-full text-xs text-slate-600 file:mr-2 file:py-1 file:px-2.5 file:rounded-md file:border-0 file:text-xs file:font-semibold file:bg-rose-50 file:text-rose-700 hover:file:bg-rose-100 cursor-pointer"
                />
              </div>

              {selectedFile && (
                <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 bg-white border border-slate-200 rounded-lg text-xs text-slate-700">
                  <span className="inline-flex items-center gap-1.5 truncate">
                    <FileText className="w-3.5 h-3.5 text-rose-500 shrink-0" />
                    <span className="truncate">{selectedFile.name}</span>
                  </span>
                  <button
                    type="button"
                    onClick={handleClearFile}
                    aria-label="Clear selected file"
                    className="text-slate-400 hover:text-slate-600 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}
            </div>
          </div>

          <button
            type="button"
            onClick={handleParse}
            disabled={parsing}
            className="w-full py-2.5 px-4 bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-white rounded-xl text-xs font-bold shadow-xs transition flex items-center justify-center gap-1.5 cursor-pointer"
          >
            <Sparkles className="w-4 h-4" />
            <span>{parsing ? 'Parsing Receipt...' : 'Parse & Fill Form'}</span>
          </button>
        </div>
      </div>
    </div>
  );
};
