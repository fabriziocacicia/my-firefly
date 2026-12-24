import React, { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api/client';
import { invalidateAfterAssetOrSubscriptionMutation, queryKeys } from '../lib/queryKeys';
import type { FireflyAssetAccount } from '../types';
import { Ticket, Send, CheckCircle2, Calculator } from 'lucide-react';
import { StoreCombobox } from '../components/common/StoreCombobox';
import { SharedSubscriptionsSection } from '../components/workflows/SharedSubscriptionsSection';

export const WorkflowsPage: React.FC = () => {
  const queryClient = useQueryClient();
  const assets = useQuery({
    queryKey: queryKeys.assetAccounts.all,
    queryFn: api.firefly.getAssetAccounts,
  });
  const assetAccounts = assets.data ?? [];
  const refreshBalances = () => invalidateAfterAssetOrSubscriptionMutation(queryClient);

  // Buoni Pasto State
  const [destAccountId, setDestAccountId] = useState<number | ''>('');
  const [destAccountName, setDestAccountName] = useState<string>('');
  const [ticketAccountId, setTicketAccountId] = useState<number | ''>('');
  const [cardAccountId, setCardAccountId] = useState<number | ''>('');
  const [totalAmount, setTotalAmount] = useState('15.00');
  const [ticketCount, setTicketCount] = useState('1');
  const [ticketValue, setTicketValue] = useState('5.16');
  const [voucherSubmitting, setVoucherSubmitting] = useState(false);
  const [voucherSuccess, setVoucherSuccess] = useState<string | null>(null);

  useEffect(() => {
    if (!assetAccounts.length) return;
    setTicketAccountId(current => current || assetAccounts[0].id);
    setCardAccountId(current => current || (assetAccounts[1] ?? assetAccounts[0]).id);
  }, [assetAccounts]);

  // Compute live breakdown for Buoni Pasto
  const numericTotal = parseFloat(totalAmount) || 0;
  const count = parseInt(ticketCount) || 0;
  const singleValue = parseFloat(ticketValue) || 5.16;
  const calculatedTicketTotal = Math.min(numericTotal, Math.round(count * singleValue * 100) / 100);
  const calculatedCardRemainder = Math.max(0, Math.round((numericTotal - calculatedTicketTotal) * 100) / 100);
  const hasTicketAccount = assetAccounts.some(account => account.id === ticketAccountId);
  const hasCardAccount = assetAccounts.some(account => account.id === cardAccountId);
  const canSubmit = !voucherSubmitting && Boolean(destAccountId) && hasTicketAccount && hasCardAccount && numericTotal > 0;

  const handleExecuteMealVoucher = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;
    // Query notifications can reach React after the cache has already changed.
    const latest = queryClient.getQueryData<FireflyAssetAccount[]>(queryKeys.assetAccounts.all);
    if (
      !latest?.some(account => account.id === ticketAccountId) ||
      !latest.some(account => account.id === cardAccountId)
    ) {
      alert('Payment accounts changed. Check both accounts before submitting again.');
      return;
    }

    setVoucherSubmitting(true);
    setVoucherSuccess(null);
    try {
      const res = await api.workflows.mealVoucherSplit({
        purchase_date: new Date().toISOString().split('T')[0],
        destination_account_id: Number(destAccountId),
        destination_account_name: destAccountName || 'Supermarket',
        ticket_account_id: Number(ticketAccountId),
        ticket_count: count,
        ticket_unit_value: singleValue,
        card_account_id: Number(cardAccountId),
        total_amount: numericTotal,
        description: `Grocery Shopping at ${destAccountName || 'Supermarket'}`
      });
      setVoucherSuccess(`Successfully created 2 split transactions in Firefly! (Vouchers: €${res.ticket_amount.toFixed(2)}, Card: €${res.card_remainder.toFixed(2)})`);
    } catch (err: any) {
      alert(`Error: ${err.message}`);
    } finally {
      await refreshBalances();
      setVoucherSubmitting(false);
    }
  };

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
      {/* Header */}
      <div className="pb-6 border-b border-slate-200">
        <h1 className="text-2xl font-bold text-slate-900 tracking-tight">Quick Workflows & Automation</h1>
        <p className="text-sm text-slate-500 mt-1">
          Eliminate repetitive financial math: manage shared subscriptions with live member/credit splitting, and balance meal vouchers with card remainders.
        </p>
      </div>

      <div className="mt-8 space-y-10">
        {/* WORKFLOW 1: SHARED SUBSCRIPTIONS */}
        <SharedSubscriptionsSection
          assetAccounts={assetAccounts}
          assetAccountsLoading={assets.isPending}
          assetAccountsError={assets.error?.message ?? null}
          onMutation={refreshBalances}
        />

        {/* WORKFLOW 2: BUONI PASTO SPLITTER */}
        <div className="max-w-2xl bg-white rounded-2xl border border-slate-200 p-6 shadow-sm flex flex-col justify-between">
          <div>
            <div className="flex items-center space-x-3 pb-4 border-b border-slate-100">
              <div className="p-2.5 rounded-xl bg-amber-50 text-amber-700">
                <Ticket className="w-6 h-6" />
              </div>
              <div>
                <h2 className="text-base font-bold text-slate-900">Buoni Pasto / Split Payment Wizard</h2>
                <p className="text-xs text-slate-500">Auto-balances voucher limit + card remainder into 2 Firefly transactions</p>
              </div>
            </div>

            {voucherSuccess && (
              <div className="mt-4 p-3 bg-emerald-50 border border-emerald-200 rounded-xl text-xs text-emerald-800 flex items-start space-x-2">
                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                <span>{voucherSuccess}</span>
              </div>
            )}

            <form onSubmit={handleExecuteMealVoucher} className="mt-5 space-y-4">
              <div>
                <label htmlFor="split-store" className="block text-xs font-semibold text-slate-700 mb-1">Supermarket / Expense Account</label>
                <StoreCombobox
                  id="split-store"
                  value={destAccountId ? Number(destAccountId) : null}
                  accountNameHint={destAccountName}
                  onChange={(id, name) => {
                    setDestAccountId(id ?? '');
                    setDestAccountName(name);
                  }}
                  placeholder="Search store / expense account..."
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="split-total" className="block text-xs font-semibold text-slate-700 mb-1">Total Cart Amount (€)</label>
                  <input
                    id="split-total"
                    inputMode="decimal"
                    type="number"
                    step="0.01"
                    required
                    value={totalAmount}
                    onChange={e => setTotalAmount(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm font-semibold"
                  />
                </div>
                <div>
                  <label htmlFor="split-value" className="block text-xs font-semibold text-slate-700 mb-1">Voucher Value (€)</label>
                  <input
                    id="split-value"
                    inputMode="decimal"
                    type="number"
                    step="0.01"
                    value={ticketValue}
                    onChange={e => setTicketValue(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="split-count" className="block text-xs font-semibold text-slate-700 mb-1">Ticket Count (Quantity)</label>
                  <input
                    id="split-count"
                    inputMode="numeric"
                    type="number"
                    min="1"
                    max="10"
                    value={ticketCount}
                    onChange={e => setTicketCount(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
                  />
                </div>
                <div>
                  <label htmlFor="split-ticket" className="block text-xs font-semibold text-slate-700 mb-1">Ticket Asset Account</label>
                  <select
                    id="split-ticket"
                    value={hasTicketAccount ? ticketAccountId : ''}
                    onChange={e => setTicketAccountId(Number(e.target.value))}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
                  >
                    {!hasTicketAccount && <option value="" disabled>Select a ticket account</option>}
                    {assetAccounts.map(a => (
                      <option key={a.id} value={a.id}>{a.name}</option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <label htmlFor="split-card" className="block text-xs font-semibold text-slate-700 mb-1">Remaining Balance Card / Cash Account</label>
                <select
                  id="split-card"
                  value={hasCardAccount ? cardAccountId : ''}
                  onChange={e => setCardAccountId(Number(e.target.value))}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
                >
                  {!hasCardAccount && <option value="" disabled>Select a card or cash account</option>}
                  {assetAccounts.map(a => (
                    <option key={a.id} value={a.id}>{a.name}</option>
                  ))}
                </select>
              </div>

              {/* Live Calculation Preview */}
              <div className="p-3.5 bg-amber-50/60 rounded-xl border border-amber-200/80 text-xs">
                <span className="font-semibold text-amber-900 block mb-1.5 flex items-center">
                  <Calculator className="w-3.5 h-3.5 mr-1" /> Firefly Split Preview
                </span>
                <div className="flex justify-between py-0.5 text-slate-700">
                  <span>1. Ticket Account Withdrawal:</span>
                  <strong>€{calculatedTicketTotal.toFixed(2)}</strong>
                </div>
                <div className="flex justify-between py-0.5 text-slate-700">
                  <span>2. Card Account Remainder:</span>
                  <strong>€{calculatedCardRemainder.toFixed(2)}</strong>
                </div>
                <div className="mt-1 pt-1 border-t border-amber-200/60 flex justify-between font-bold text-slate-900">
                  <span>Total Balanced:</span>
                  <span>€{numericTotal.toFixed(2)}</span>
                </div>
              </div>

              <button
                type="submit"
                disabled={!canSubmit}
                className="w-full py-2.5 bg-amber-600 hover:bg-amber-700 disabled:opacity-50 text-white rounded-xl text-xs font-bold shadow-sm transition flex items-center justify-center space-x-1.5"
              >
                <Send className="w-4 h-4" />
                <span>{voucherSubmitting ? 'Posting to Firefly...' : 'Create Both Transactions in Firefly'}</span>
              </button>
            </form>
          </div>
        </div>
      </div>
    </div>
  );
};
