import { timingSafeEqual } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';

function safeEqual(a: string, b: string) {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

export async function POST(request: NextRequest) {
  const secretHash = process.env.FLW_SECRET_HASH;
  const signature = request.headers.get('verif-hash') || '';

  // Flutterwave v3 sends the configured webhook secret in the verif-hash header.
  if (!secretHash || !signature || !safeEqual(signature, secretHash)) {
    return NextResponse.json({ success: false }, { status: 401 });
  }

  try {
    const payload = await request.json();
    const transactionId = Number(payload?.data?.id);
    const txRef = typeof payload?.data?.tx_ref === 'string' ? payload.data.tx_ref : '';

    if (!Number.isSafeInteger(transactionId) || transactionId <= 0 || !txRef) {
      // Acknowledge unrelated or malformed events; they must never move money.
      return NextResponse.json({ received: true });
    }

    const isWallet = txRef.startsWith('PB-FLW-WALLET-');
    const isOrder = txRef.startsWith('PB-FLW-ORDER-');
    if (!isWallet && !isOrder) return NextResponse.json({ received: true });

    const secretKey = process.env.FLW_SECRET_KEY;
    if (!secretKey) {
      console.error('Flutterwave webhook cannot verify: FLW_SECRET_KEY is missing.');
      return NextResponse.json({ success: false }, { status: 503 });
    }

    // Never trust the webhook body as proof of payment. Re-query Flutterwave.
    const verifyResponse = await fetch(
      `https://api.flutterwave.com/v3/transactions/${transactionId}/verify`,
      {
        method: 'GET',
        headers: { Authorization: `Bearer ${secretKey}`, 'Content-Type': 'application/json' },
        cache: 'no-store',
      }
    );
    const verification = await verifyResponse.json();
    const payment = verification?.data;

    if (!verifyResponse.ok || verification?.status !== 'success' || !payment ||
        payment.status !== 'successful' || String(payment.tx_ref) !== txRef ||
        String(payment.currency).toUpperCase() !== 'NGN') {
      return NextResponse.json({ received: true });
    }

    const admin = createAdminClient();

    if (isWallet) {
      const { data: intent, error } = await admin
        .from('flutterwave_wallet_payments')
        .select('user_id, amount, status')
        .eq('tx_ref', txRef)
        .maybeSingle();

      if (error) throw error;
      if (!intent || intent.status === 'successful' || Number(payment.amount) !== Number(intent.amount)) {
        return NextResponse.json({ received: true });
      }

      const { error: rpcError } = await admin.rpc('reconcile_flutterwave_wallet_funding', {
        p_user_id: intent.user_id,
        p_tx_ref: txRef,
        p_amount: Number(intent.amount),
        p_transaction_id: transactionId,
      });
      if (rpcError) throw rpcError;
    } else {
      const { data: intent, error } = await admin
        .from('flutterwave_order_payments')
        .select('user_id, amount, status')
        .eq('tx_ref', txRef)
        .maybeSingle();

      if (error) throw error;
      if (!intent || intent.status === 'successful' || Number(payment.amount) !== Number(intent.amount)) {
        return NextResponse.json({ received: true });
      }

      const { error: rpcError } = await admin.rpc('reconcile_flutterwave_order_payment', {
        p_user_id: intent.user_id,
        p_tx_ref: txRef,
        p_amount: Number(intent.amount),
        p_transaction_id: transactionId,
      });
      if (rpcError) throw rpcError;
    }

    return NextResponse.json({ received: true });
  } catch (error) {
    console.error('Flutterwave webhook processing error:', error);
    return NextResponse.json({ success: false }, { status: 500 });
  }
}
