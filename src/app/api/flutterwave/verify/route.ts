import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';

export async function POST(request: NextRequest) {
  try {
    const supabase = await createClient();
    const { data: { user }, error: authError } = await supabase.auth.getUser();
    if (authError || !user) {
      return NextResponse.json({ success: false, error: 'Please sign in to verify this payment.' }, { status: 401 });
    }

    const body = await request.json();
    const txRef = typeof body?.tx_ref === 'string' ? body.tx_ref : '';
    const transactionId = Number(body?.transaction_id);

    if (!txRef || !Number.isSafeInteger(transactionId) || transactionId <= 0) {
      return NextResponse.json({ success: false, error: 'A valid Flutterwave transaction reference is required.' }, { status: 400 });
    }

    const secretKey = process.env.FLW_SECRET_KEY;
    if (!secretKey) {
      return NextResponse.json({ success: false, error: 'Flutterwave is not configured yet.' }, { status: 503 });
    }

    const { data: intent, error: intentError } = await supabase
      .from('flutterwave_wallet_payments')
      .select('tx_ref, amount, currency, status')
      .eq('tx_ref', txRef)
      .eq('user_id', user.id)
      .maybeSingle();

    if (intentError || !intent) {
      return NextResponse.json({ success: false, error: 'This payment reference does not belong to your account.' }, { status: 404 });
    }

    if (intent.status === 'successful') {
      return NextResponse.json({ success: true, alreadyProcessed: true, amount: Number(intent.amount), reference: txRef });
    }

    const response = await fetch(`https://api.flutterwave.com/v3/transactions/${transactionId}/verify`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${secretKey}`, 'Content-Type': 'application/json' },
      cache: 'no-store',
    });
    const result = await response.json();
    const payment = result?.data;

    if (!response.ok || result?.status !== 'success' || !payment) {
      return NextResponse.json({ success: false, error: 'Flutterwave could not verify this transaction yet.' }, { status: 400 });
    }

    const paidAmount = Number(payment.amount);
    const expectedAmount = Number(intent.amount);
    const paidEmail = String(payment.customer?.email || '').trim().toLowerCase();
    const accountEmail = String(user.email || '').trim().toLowerCase();

    if (
      payment.status !== 'successful' ||
      String(payment.tx_ref) !== txRef ||
      String(payment.currency).toUpperCase() !== 'NGN' ||
      paidAmount !== expectedAmount ||
      (paidEmail && accountEmail && paidEmail !== accountEmail)
    ) {
      return NextResponse.json({ success: false, error: 'Payment details do not match this wallet funding request.' }, { status: 400 });
    }

    const adminSupabase = createAdminClient();
    const { data: reconciliation, error: rpcError } = await adminSupabase.rpc('reconcile_flutterwave_wallet_funding', {
      p_user_id: user.id,
      p_tx_ref: txRef,
      p_amount: expectedAmount,
      p_transaction_id: transactionId,
    });

    if (rpcError || !reconciliation?.success) {
      console.error('Flutterwave wallet reconciliation failed:', rpcError || reconciliation);
      return NextResponse.json({ success: false, error: 'Payment was verified, but wallet credit could not be completed. Contact support with reference: ' + txRef }, { status: 500 });
    }

    return NextResponse.json({
      success: true,
      alreadyProcessed: reconciliation.already_processed === true,
      amount: expectedAmount,
      reference: txRef,
    });
  } catch (error) {
    console.error('Flutterwave verification error:', error);
    return NextResponse.json({ success: false, error: 'Something went wrong while verifying your payment.' }, { status: 500 });
  }
}
