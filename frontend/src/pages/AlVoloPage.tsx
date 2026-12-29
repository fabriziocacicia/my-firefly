import React from 'react';
import { ArrowRight, Receipt, Sparkles, Tag, Zap } from 'lucide-react';

export interface AlVoloPageProps {
  onNavigate?: (path: '/catalog/items' | '/workflows' | '/workbench') => void;
}

export const AlVoloPage: React.FC<AlVoloPageProps> = ({ onNavigate }) => {
  const cards: Array<{
    title: string;
    description: string;
    path: '/catalog/items' | '/workflows' | '/workbench';
    icon: React.FC<{ className?: string; 'aria-hidden'?: boolean }>;
    accent: string;
  }> = [
    {
      title: 'Products & Prices',
      description: 'Search items, unit rates, and historical prices.',
      path: '/catalog/items',
      icon: Tag,
      accent: 'bg-blue-50 text-blue-700',
    },
    {
      title: 'Meal Voucher Helper',
      description: 'Split totals across usable meal vouchers and card remainder.',
      path: '/workflows',
      icon: Sparkles,
      accent: 'bg-emerald-50 text-emerald-700',
    },
    {
      title: 'Receipt Workbench',
      description: 'Capture full grocery slips with attachments and Firefly splits.',
      path: '/workbench',
      icon: Receipt,
      accent: 'bg-indigo-50 text-indigo-700',
    },
  ];

  return (
    <div className="max-w-3xl mx-auto px-4 sm:px-6 py-4 sm:py-6 lg:py-8 space-y-5">
      <div className="flex items-start gap-3">
        <div className="w-10 h-10 rounded-xl bg-blue-600 text-white flex items-center justify-center shrink-0 shadow-xs">
          <Zap className="w-5 h-5" aria-hidden="true" />
        </div>
        <div>
          <h1 className="text-xl sm:text-2xl font-bold text-slate-900 tracking-tight">
            Al Volo
          </h1>
          <p className="text-xs sm:text-sm text-slate-600 mt-0.5">
            Quick Supermarket Hub for fast price checks and meal-voucher splits.
          </p>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-3">
        {cards.map((card) => {
          const Icon = card.icon;
          return (
            <button
              key={card.path}
              type="button"
              onClick={() => onNavigate?.(card.path)}
              className="w-full min-h-[60px] text-left bg-white border border-slate-200 rounded-xl p-4 shadow-xs hover:border-blue-300 hover:bg-slate-50 transition motion-reduce:transition-none flex items-center justify-between gap-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
            >
              <div className="flex items-center gap-3 min-w-0">
                <div className={`w-10 h-10 rounded-lg flex items-center justify-center shrink-0 ${card.accent}`}>
                  <Icon className="w-5 h-5" aria-hidden />
                </div>
                <div className="min-w-0">
                  <div className="text-sm font-semibold text-slate-900">
                    {card.title}
                  </div>
                  <div className="text-xs text-slate-500 mt-0.5">
                    {card.description}
                  </div>
                </div>
              </div>
              <ArrowRight className="w-4 h-4 text-slate-400 shrink-0" aria-hidden="true" />
            </button>
          );
        })}
      </div>
    </div>
  );
};
