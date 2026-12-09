'use client';

import { Suspense, useEffect, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { CheckCircle, XCircle, Loader2 } from 'lucide-react';

function FlutterwaveCallbackContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [status, setStatus] = useState<'loading' | 'success' | 'failed'>('loading');
  const [message, setMessage] = useState('Verifying your Flutterwave payment...');

  useEffect(() => {
    let active = true;
    const verify = async () => {
      const txRef = searchParams.get('tx_ref');
      const transactionId = searchParams.get('transaction_id');
      const paymentStatus = searchParams.get('status');

      if (paymentStatus === 'cancelled') {
        if (active) {
          setStatus('failed');
          setMessage('Payment was cancelled. No wallet funds or service order were created.');
        }
        return;
      }

      if (!txRef || !transactionId) {
        if (active) {
          setStatus('failed');
          setMessage('The payment reference is missing. If you were charged, contact support before trying again.');
        }
        return;
      }

      try {
        const isOrderPayment = txRef.startsWith('PB-FLW-ORDER-');
        const response = await fetch(
          isOrderPayment ? '/api/flutterwave/order/verify' : '/api/flutterwave/verify',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ tx_ref: txRef, transaction_id: transactionId }),
          }
        );
        const result = await response.json();

        if (!response.ok || !result?.success) {
          throw new Error(result?.error || 'Payment verification failed.');
        }

        if (active) {
          setStatus('success');
          setMessage(
            txRef.startsWith('PB-FLW-ORDER-')
              ? 'Your payment is confirmed and your service order has been created.'
              : `₦${Number(result.amount || 0).toLocaleString('en-NG')} has been added to your wallet.`
          );
          window.setTimeout(() => router.push('/user-dashboard'), 2500);
        }
      } catch (error) {
        if (active) {
          setStatus('failed');
          setMessage(error instanceof Error ? error.message : 'We could not verify your payment. If money was deducted, contact support.');
        }
      }
    };

    verify();
    return () => { active = false; };
  }, [router, searchParams]);

  return (
    <main className="min-h-screen flex items-center justify-center p-6">
      <section className="w-full max-w-md text-center card-base card-gradient-bg p-8 rounded-2xl">
        {status === 'loading' && (
          <>
            <Loader2 size={50} className="mx-auto mb-5 text-primary animate-spin" />
            <h1 className="text-xl font-bold mb-2">Verifying Payment</h1>
            <p className="text-sm text-muted-foreground">Please wait while we confirm your Flutterwave payment.</p>
          </>
        )}
        {status === 'success' && (
          <>
            <CheckCircle size={55} className="mx-auto mb-5 text-green-400" />
            <h1 className="text-xl font-bold mb-2">Payment Successful</h1>
            <p className="text-sm text-muted-foreground">{message}</p>
            <p className="text-xs text-muted-foreground mt-4">Redirecting to your dashboard...</p>
          </>
        )}
        {status === 'failed' && (
          <>
            <XCircle size={55} className="mx-auto mb-5 text-red-400" />
            <h1 className="text-xl font-bold mb-2">Payment Not Confirmed</h1>
            <p className="text-sm text-muted-foreground">{message}</p>
            <button onClick={() => router.push('/user-dashboard')} className="btn-primary mt-6 px-5 py-3 rounded-xl text-sm font-semibold">
              Back to Dashboard
            </button>
          </>
        )}
      </section>
    </main>
  );
}

export default function FlutterwaveCallbackPage() {
  return (
    <Suspense fallback={<main className="min-h-screen flex items-center justify-center"><Loader2 size={42} className="animate-spin text-primary" /></main>}>
      <FlutterwaveCallbackContent />
    </Suspense>
  );
}
