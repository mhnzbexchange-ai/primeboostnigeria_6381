'use client';

import React, { useState, useEffect } from 'react';
import {
  Wallet,
  ShoppingBag,
  TrendingUp,
  Gift,
  AlertCircle,
  CheckCircle,
  Clock,
  Plus,
} from 'lucide-react';
import Modal from '@/components/ui/Modal';
import { toast } from 'sonner';
import { createClient } from '@/lib/supabase/client';
import { useAuth } from '@/contexts/AuthContext';

interface DashboardStats {
  walletBalance: number;
  totalOrders: number;
  activeOrders: number;
  completedOrders: number;
  failedOrders: number;
  referralEarnings: number;
  pendingReferralWithdrawal: number;
  thisMonthSpend: number;
}

const BANK_DETAILS = {
  bankName: 'Kuda Microfinance Bank',
  accountName: 'CHUKWUDI AWA MBA',
  accountNumber: '3004047015',
};

const MAX_RECEIPT_SIZE = 5 * 1024 * 1024;
const ALLOWED_RECEIPT_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'application/pdf',
];

export default function DashboardBentoGrid() {
  const [fundModalOpen, setFundModalOpen] = useState(false);
  const [fundAmount, setFundAmount] = useState('');
  const [fundLoading, setFundLoading] = useState(false);
  const [proofFile, setProofFile] = useState<File | null>(null);
  const [transferReference, setTransferReference] = useState('');

  const [stats, setStats] = useState<DashboardStats>({
    walletBalance: 0,
    totalOrders: 0,
    activeOrders: 0,
    completedOrders: 0,
    failedOrders: 0,
    referralEarnings: 0,
    pendingReferralWithdrawal: 0,
    thisMonthSpend: 0,
  });

  const [statsLoading, setStatsLoading] = useState(true);

  const { user } = useAuth();
  const supabase = createClient();

  useEffect(() => {
    if (!user?.id) return;
    fetchStats();
  }, [user?.id]);

  useEffect(() => {
    if (!user?.id) return;

    const ordersChannel = supabase
      .channel(`bento_orders_rt_${user.id}`)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'orders',
          filter: `user_id=eq.${user.id}`,
        },
        () => fetchStats()
      )
      .subscribe();

    const walletChannel = supabase
      .channel(`bento_wallet_rt_${user.id}`)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'wallets',
          filter: `user_id=eq.${user.id}`,
        },
        () => fetchStats()
      )
      .subscribe();

    return () => {
      supabase.removeChannel(ordersChannel);
      supabase.removeChannel(walletChannel);
    };
  }, [user?.id]);

  const fetchStats = async () => {
    if (!user?.id) return;

    setStatsLoading(true);

    try {
      const { data: wallet } = await supabase
        .from('wallets')
        .select('balance, referral_earnings, pending_referral_withdrawal')
        .eq('user_id', user.id)
        .maybeSingle();

      const { data: orders } = await supabase
        .from('orders')
        .select('order_status, amount, created_at')
        .eq('user_id', user.id);

      const now = new Date();
      const monthStart = new Date(
        now.getFullYear(),
        now.getMonth(),
        1
      ).toISOString();

      const totalOrders = orders?.length || 0;

      const activeOrders =
        orders?.filter(
          (o) =>
            o.order_status === 'active' ||
            o.order_status === 'processing'
        ).length || 0;

      const completedOrders =
        orders?.filter((o) => o.order_status === 'completed').length || 0;

      const failedOrders =
        orders?.filter((o) => o.order_status === 'failed').length || 0;

      const thisMonthSpend =
        orders
          ?.filter(
            (o) =>
              o.created_at >= monthStart &&
              (o.order_status === 'completed' ||
                o.order_status === 'active' ||
                o.order_status === 'processing')
          )
          ?.reduce((sum, o) => sum + Number(o.amount), 0) || 0;

      setStats({
        walletBalance: Number(wallet?.balance || 0),
        totalOrders,
        activeOrders,
        completedOrders,
        failedOrders,
        referralEarnings: Number(wallet?.referral_earnings || 0),
        pendingReferralWithdrawal: Number(
          wallet?.pending_referral_withdrawal || 0
        ),
        thisMonthSpend,
      });
    } catch (err: any) {
      console.log('Stats fetch error:', err?.message);
    } finally {
      setStatsLoading(false);
    }
  };

  const handleFundWallet = async () => {
    const amount = Number(fundAmount);

    if (
      !fundAmount ||
      !Number.isFinite(amount) ||
      amount < 500
    ) {
      toast.error('Minimum funding amount is ₦500');
      return;
    }

    if (amount > 500000) {
      toast.error('Maximum funding amount is ₦500,000');
      return;
    }

    if (!user?.id) {
      toast.error('Please log in again before funding your wallet.');
      return;
    }

    if (!proofFile) {
      toast.error('Please upload your payment receipt.');
      return;
    }

    if (!ALLOWED_RECEIPT_TYPES.includes(proofFile.type)) {
      toast.error('Receipt must be JPG, PNG, WEBP or PDF.');
      return;
    }

    if (proofFile.size > MAX_RECEIPT_SIZE) {
      toast.error('Receipt must not exceed 5MB.');
      return;
    }

    setFundLoading(true);

    const fileExtension = proofFile.name.split('.').pop()?.toLowerCase() || 'file';
    const filePath = `${user.id}/${Date.now()}-${Math.random()
      .toString(36)
      .slice(2)}.${fileExtension}`;

    try {
      const { error: uploadError } = await supabase.storage
        .from('payment-proofs')
        .upload(filePath, proofFile, {
          contentType: proofFile.type,
          upsert: false,
        });

      if (uploadError) throw uploadError;

      const reference =
        transferReference.trim() || `BT-${Date.now()}`;

      const { error: insertError } = await supabase
        .from('bank_transfer_payments')
        .insert({
          user_id: user.id,
          amount,
          reference,
          proof_path: filePath,
          status: 'pending',
        });

      if (insertError) {
        await supabase.storage.from('payment-proofs').remove([filePath]);
        throw insertError;
      }

      toast.success('Receipt submitted. Your payment is awaiting verification.');
      setFundModalOpen(false);
      setFundAmount('');
      setProofFile(null);
      setTransferReference('');
    } catch (error: any) {
      console.error('Bank transfer submission error:', error);
      toast.error(
        error?.message || 'Unable to submit payment proof. Please try again.'
      );
    } finally {
      setFundLoading(false);
    }
  };


  const handleFlutterwaveFunding = async () => {
    const amount = Number(fundAmount);
    if (!Number.isInteger(amount) || amount < 500 || amount > 500000) {
      toast.error('Enter an amount between ₦500 and ₦500,000.');
      return;
    }
    if (!user?.id) {
      toast.error('Please log in again before funding your wallet.');
      return;
    }

    setFundLoading(true);
    try {
      const response = await fetch('/api/flutterwave/initialize', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ amount }),
      });
      const result = await response.json();
      if (!response.ok || !result?.success || !result?.payment_link) {
        throw new Error(result?.error || 'Unable to start Flutterwave checkout.');
      }

      const checkoutUrl = new URL(result.payment_link);
      if (checkoutUrl.protocol !== 'https:' || checkoutUrl.hostname !== 'checkout.flutterwave.com') {
        throw new Error('Flutterwave returned an invalid checkout link.');
      }
      window.location.assign(checkoutUrl.toString());
    } catch (error: any) {
      console.error('Flutterwave wallet funding error:', error);
      toast.error(error?.message || 'Unable to start payment. Please try again.');
      setFundLoading(false);
    }
  };

  const quickAmounts = [1000, 2000, 5000, 10000, 20000, 50000];

  const closeFundModal = () => {
    if (fundLoading) return;
    setFundModalOpen(false);
    setProofFile(null);
    setTransferReference('');
  };

  return (
    <>
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        {/* Wallet Balance */}
        <div className="sm:col-span-2 xl:col-span-2 card-base card-gradient-bg border-primary/30 glow-gold-sm relative overflow-hidden">
          <div
            className="absolute top-0 right-0 w-40 h-40 rounded-full opacity-10 blur-2xl"
            style={{
              background: 'var(--primary)',
              transform: 'translate(30%, -30%)',
            }}
          />

          <div className="flex items-start justify-between mb-4 relative z-10">
            <div>
              <p className="section-label mb-1">WALLET BALANCE</p>
              <div className="text-3xl sm:text-4xl font-extrabold tabular-nums gold-gradient-text break-all">
                {statsLoading
                  ? '...'
                  : `₦${stats.walletBalance.toLocaleString('en-NG')}`}
              </div>
              <p className="text-xs text-muted-foreground mt-1">
                Available to spend
              </p>
            </div>

            <div className="p-3 rounded-xl bg-primary/10">
              <Wallet size={24} className="text-primary" />
            </div>
          </div>

          <div className="flex flex-wrap gap-2 relative z-10">
            <button
              onClick={() => setFundModalOpen(true)}
              className="btn-primary flex min-h-[44px] flex-1 sm:flex-none items-center justify-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold"
            >
              <Plus size={13} />
              Fund Wallet
            </button>

            <button className="btn-outline-gold min-h-[44px] flex-1 sm:flex-none px-4 py-2 rounded-lg text-xs font-semibold">
              Withdraw
            </button>
          </div>
        </div>

        {/* Total Orders */}
        <div className="card-base card-gradient-bg hover:border-primary/20 transition-all">
          <div className="flex items-center justify-between mb-3">
            <p className="section-label">TOTAL ORDERS</p>
            <div className="p-2 rounded-lg bg-blue-400/10">
              <ShoppingBag size={16} className="text-blue-400" />
            </div>
          </div>
          <div className="text-3xl font-extrabold tabular-nums mb-1">
            {statsLoading ? '...' : stats.totalOrders}
          </div>
          <p className="text-xs text-muted-foreground">All time</p>
          <div className="mt-3 flex gap-1.5">
            <span className="badge-base status-completed">
              {stats.completedOrders} done
            </span>
            <span className="badge-base status-failed">
              {stats.failedOrders} failed
            </span>
          </div>
        </div>

        {/* Active Orders */}
        <div
          className={`card-base card-gradient-bg transition-all ${
            stats.activeOrders > 0 ? 'border-yellow-500/30' : ''
          }`}
        >
          <div className="flex items-center justify-between mb-3">
            <p className="section-label">ACTIVE ORDERS</p>
            <div className="p-2 rounded-lg bg-yellow-400/10">
              <Clock size={16} className="text-yellow-400 animate-pulse" />
            </div>
          </div>
          <div className="text-3xl font-extrabold tabular-nums mb-1">
            {statsLoading ? '...' : stats.activeOrders}
          </div>
          <p className="text-xs text-muted-foreground">Currently processing</p>
          {stats.activeOrders > 0 && (
            <div className="mt-3">
              <span className="badge-base status-processing">In progress</span>
            </div>
          )}
        </div>

        {/* This Month */}
        <div className="card-base card-gradient-bg hover:border-primary/20 transition-all">
          <div className="flex items-center justify-between mb-3">
            <p className="section-label">THIS MONTH</p>
            <div className="p-2 rounded-lg bg-green-400/10">
              <TrendingUp size={16} className="text-green-400" />
            </div>
          </div>
          <div className="text-2xl font-extrabold tabular-nums mb-1 text-green-400">
            {statsLoading
              ? '...'
              : `₦${stats.thisMonthSpend.toLocaleString('en-NG')}`}
          </div>
          <p className="text-xs text-muted-foreground">Total spent this month</p>
          <div className="mt-3 w-full bg-muted rounded-full h-1.5 overflow-hidden">
            <div
              className="h-full gold-gradient-bg rounded-full"
              style={{ width: '68%' }}
            />
          </div>
        </div>

        {/* Referral Earnings */}
        <div className="card-base card-gradient-bg hover:border-primary/20 transition-all">
          <div className="flex items-center justify-between mb-3">
            <p className="section-label">REFERRAL EARNINGS</p>
            <div className="p-2 rounded-lg bg-primary/10">
              <Gift size={16} className="text-primary" />
            </div>
          </div>
          <div className="text-2xl font-extrabold tabular-nums mb-1 gold-gradient-text">
            {statsLoading
              ? '...'
              : `₦${stats.referralEarnings.toLocaleString('en-NG')}`}
          </div>
          <p className="text-xs text-muted-foreground">Total earned</p>
          <div className="mt-2 flex items-center gap-1.5">
            <span className="badge-base status-pending">
              ₦{stats.pendingReferralWithdrawal.toLocaleString('en-NG')} pending
            </span>
          </div>
        </div>

        {/* Needs Attention */}
        <div
          className={`card-base card-gradient-bg border-red-500/30 transition-all ${
            stats.failedOrders > 0 ? 'bg-red-500/5' : ''
          }`}
        >
          <div className="flex items-center justify-between mb-3">
            <p className="section-label text-red-400/70">NEEDS ATTENTION</p>
            <div className="p-2 rounded-lg bg-red-400/10">
              <AlertCircle size={16} className="text-red-400" />
            </div>
          </div>
          <div className="text-2xl font-extrabold tabular-nums mb-1 text-red-400">
            {statsLoading ? '...' : stats.failedOrders}
          </div>
          <p className="text-xs text-muted-foreground">
            Failed orders · Refunds pending
          </p>
          <div className="mt-3">
            <button className="text-xs text-red-400 hover:underline font-medium">
              View failed orders →
            </button>
          </div>
        </div>

        {/* Completed */}
        <div className="card-base card-gradient-bg hover:border-primary/20 transition-all">
          <div className="flex items-center justify-between mb-3">
            <p className="section-label">COMPLETED</p>
            <div className="p-2 rounded-lg bg-primary/10">
              <CheckCircle size={16} className="text-primary" />
            </div>
          </div>
          <div className="text-2xl font-extrabold tabular-nums mb-1 text-primary">
            {statsLoading ? '...' : stats.completedOrders}
          </div>
          <p className="text-xs text-muted-foreground">Orders fulfilled</p>
          <div className="mt-2">
            <div className="flex items-center gap-1.5">
              <div className="flex-1 h-1.5 bg-muted rounded-full overflow-hidden">
                <div
                  className="h-full bg-green-400 rounded-full"
                  style={{
                    width: `${
                      stats.totalOrders > 0
                        ? Math.round(
                            (stats.completedOrders / stats.totalOrders) * 100
                          )
                        : 0
                    }%`,
                  }}
                />
              </div>
              <span className="text-xs text-muted-foreground tabular-nums w-8 text-right">
                {stats.totalOrders > 0
                  ? Math.round(
                      (stats.completedOrders / stats.totalOrders) * 100
                    )
                  : 0}
                %
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* Fund Wallet Modal */}
      <Modal
        open={fundModalOpen}
        onClose={closeFundModal}
        title="Fund Your Wallet"
      >
        <div className="space-y-5">
          {/* Amount */}
          <div>
            <label className="block text-sm font-medium mb-2">
              Enter Amount (₦)
            </label>
            <input
              type="number"
              className="input-field text-lg font-bold"
              placeholder="5,000"
              value={fundAmount}
              onChange={(e) => setFundAmount(e.target.value)}
              min={500}
              max={500000}
            />
            <p className="text-xs text-muted-foreground mt-1.5">
              Minimum: ₦500 · Maximum: ₦500,000
            </p>
          </div>

          {/* Quick Amounts */}
          <div>
            <p className="text-xs font-medium text-muted-foreground mb-2">
              Quick amounts
            </p>
            <div className="grid grid-cols-3 gap-2">
              {quickAmounts.map((amt) => (
                <button
                  key={`quick-${amt}`}
                  type="button"
                  onClick={() => setFundAmount(String(amt))}
                  className={`py-2 rounded-lg text-xs font-semibold border transition-all ${
                    fundAmount === String(amt)
                      ? 'border-primary bg-primary/10 text-primary'
                      : 'border-border hover:border-primary/50 text-muted-foreground hover:text-foreground'
                  }`}
                >
                  ₦{amt.toLocaleString('en-NG')}
                </button>
              ))}
            </div>
          </div>

          {/* Flutterwave Checkout */}
          <button
            type="button"
            onClick={handleFlutterwaveFunding}
            disabled={fundLoading || !fundAmount || !Number.isInteger(Number(fundAmount)) || Number(fundAmount) < 500 || Number(fundAmount) > 500000}
            className="btn-primary w-full py-3 rounded-xl text-sm font-semibold disabled:opacity-60 disabled:cursor-not-allowed"
          >
            {fundLoading ? 'Connecting to Flutterwave...' : 'Pay Securely with Flutterwave'}
          </button>
          <div className="flex items-center gap-3 text-xs text-muted-foreground">
            <span className="h-px flex-1 bg-border" />
            <span>OR PAY BY BANK TRANSFER</span>
            <span className="h-px flex-1 bg-border" />
          </div>

          {/* Bank Transfer Details */}
          <div className="space-y-3">
            <div className="p-4 rounded-lg bg-yellow-500/5 border border-yellow-500/20">
              <p className="text-sm font-semibold text-yellow-400 mb-3">
                Transfer to this account
              </p>
              <div className="space-y-2 text-sm">
                <div className="flex justify-between gap-3">
                  <span className="text-muted-foreground">Bank</span>
                  <span className="font-semibold text-right">
                    {BANK_DETAILS.bankName}
                  </span>
                </div>
                <div className="flex justify-between gap-3">
                  <span className="text-muted-foreground">Account name</span>
                  <span className="font-semibold text-right">
                    {BANK_DETAILS.accountName}
                  </span>
                </div>
                <div className="flex justify-between gap-3">
                  <span className="text-muted-foreground">Account number</span>
                  <span className="font-semibold text-right">
                    {BANK_DETAILS.accountNumber}
                  </span>
                </div>
              </div>
              <p className="text-xs text-muted-foreground mt-3">
                Transfer the exact amount entered above. Your wallet will only
                be credited after PrimeBoost verifies that the money has been
                received.
              </p>
            </div>

            {/* Transfer Reference */}
            <div>
              <label className="block text-sm font-medium mb-2">
                Transfer Reference (optional)
              </label>
              <input
                type="text"
                className="input-field"
                placeholder="Enter your bank transfer reference"
                value={transferReference}
                onChange={(e) => setTransferReference(e.target.value)}
              />
            </div>

            {/* Receipt Upload */}
            <div>
              <label className="block text-sm font-medium mb-2">
                Upload Payment Receipt
              </label>
              <input
                type="file"
                accept="image/jpeg,image/png,image/webp,application/pdf"
                className="input-field"
                onChange={(e) =>
                  setProofFile(e.target.files?.[0] || null)
                }
              />
              <p className="text-xs text-muted-foreground mt-1.5">
                JPG, PNG, WEBP or PDF · Maximum 5MB.
              </p>
              {proofFile && (
                <p className="text-xs text-green-400 mt-2">
                  Selected: {proofFile.name}
                </p>
              )}
            </div>
          </div>

          {/* Amount Summary */}
          {fundAmount && Number(fundAmount) >= 500 && (
            <div className="p-3 rounded-lg bg-primary/5 border border-primary/20">
              <div className="flex justify-between text-sm">
                <span className="text-muted-foreground">Amount</span>
                <span className="font-semibold tabular-nums">
                  ₦{Number(fundAmount).toLocaleString('en-NG')}
                </span>
              </div>
              <div className="flex justify-between text-sm mt-1">
                <span className="text-muted-foreground">Processing fee</span>
                <span className="font-semibold tabular-nums text-green-400">
                  ₦0
                </span>
              </div>
              <div className="border-t border-border mt-2 pt-2 flex justify-between">
                <span className="font-semibold text-sm">Total</span>
                <span className="font-extrabold gold-gradient-text tabular-nums">
                  ₦{Number(fundAmount).toLocaleString('en-NG')}
                </span>
              </div>
            </div>
          )}

          {/* Submit Payment Proof */}
          <button
            onClick={handleFundWallet}
            disabled={
              fundLoading ||
              !fundAmount ||
              !Number.isFinite(Number(fundAmount)) ||
              Number(fundAmount) < 500 ||
              Number(fundAmount) > 500000 ||
              !proofFile
            }
            className="btn-primary w-full py-3 rounded-xl text-sm font-semibold disabled:opacity-60 disabled:cursor-not-allowed"
          >
            {fundLoading ? 'Submitting...' : 'I Have Made the Transfer'}
          </button>
        </div>
      </Modal>
    </>
  );
}
