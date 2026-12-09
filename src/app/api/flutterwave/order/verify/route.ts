import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';

export async function POST(request: NextRequest) {
  try {
    const supabase = await createClient();
    const { data: { user }, error: authError } = await supabase.auth.getUser();
    if (authError || !user) {
      return NextResponse.json({ success: false, error: 'Please sign in to verify this order payment.' }, { status: 401 });
    }

    const body = await request.json();
    const txRef = typeof body?.tx_ref === 'string' ? body.tx_ref : '';
    const transactionId = Number(body?.transaction_id);
    if (!txRef.startsWith('PB-FLW-ORDER-') || !Number.isSafeInteger(transactionId) || transactionId <= 0) {
      return NextResponse.json({ success: false, error: 'A valid Flutterwave order reference is required.' }, { status: 400 });
    }

    const secretKey = process.env.FLW_SECRET_KEY;
    if (!secretKey) return NextResponse.json({ success: false, error: 'Flutterwave is not configured yet.' }, { status: 503 });

    const { data: intent, error: intentError } = await supabase
      .from('flutterwave_order_payments')
      .select('tx_ref, amount, currency, status')
      .eq('tx_ref', txRef)
      .eq('user_id', user.id)
      .maybeSingle();
    if (intentError || !intent) {
      return NextResponse.json({ success: false, error: 'This payment reference does not belong to your account.' }, { status: 404 });
    }
    if (intent.status === 'successful') {
      const { data: existing } = await supabase.from('flutterwave_order_payments')
        .select('order_id').eq('tx_ref', txRef).eq('user_id', user.id).maybeSingle();
      return NextResponse.json({ success: true, alreadyProcessed: true, order_id: existing?.order_id });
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

    const paidEmail = String(payment.customer?.email || '').trim().toLowerCase();
    const accountEmail = String(user.email || '').trim().toLowerCase();
    if (
      payment.status !== 'successful' ||
      String(payment.tx_ref) !== txRef ||
      String(payment.currency).toUpperCase() !== 'NGN' ||
      Number(payment.amount) !== Number(intent.amount) ||
      (paidEmail && accountEmail && paidEmail !== accountEmail)
    ) {
      return NextResponse.json({ success: false, error: 'Payment details do not match this order.' }, { status: 400 });
    }

    const adminSupabase = createAdminClient();
    const { data: reconciliation, error: rpcError } = await adminSupabase.rpc('reconcile_flutterwave_order_payment', {
      p_user_id: user.id,
      p_tx_ref: txRef,
      p_amount: Number(intent.amount),
      p_transaction_id: transactionId,
    });
    if (rpcError || !reconciliation?.success || !reconciliation?.order_id) {
      console.error('Flutterwave order reconciliation failed:', rpcError || reconciliation);
      return NextResponse.json({ success: false, error: 'Payment was verified, but the order could not be created. Contact support with reference: ' + txRef }, { status: 500 });
    }

    return NextResponse.json({
      success: true,
      alreadyProcessed: reconciliation.already_processed === true,
      order_id: reconciliation.order_id,
      reference: txRef,
      amount: Number(intent.amount),
    });
  } catch (error) {
    console.error('Flutterwave order verification error:', error);
    return NextResponse.json({ success: false, error: 'Something went wrong while verifying this order payment.' }, { status: 500 });
  }
}
