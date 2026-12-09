import { randomUUID } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';

export async function POST(request: NextRequest) {
  try {
    const supabase = await createClient();
    const { data: { user }, error: authError } = await supabase.auth.getUser();

    if (authError || !user?.email) {
      return NextResponse.json({ success: false, error: 'Please sign in before funding your wallet.' }, { status: 401 });
    }

    const body = await request.json();
    const amount = Number(body?.amount);
    if (!Number.isFinite(amount) || !Number.isInteger(amount) || amount < 500 || amount > 500000) {
      return NextResponse.json({ success: false, error: 'Enter an amount between ₦500 and ₦500,000.' }, { status: 400 });
    }

    const secretKey = process.env.FLW_SECRET_KEY;
    if (!secretKey) {
      return NextResponse.json({ success: false, error: 'Flutterwave is not configured yet.' }, { status: 503 });
    }

    const txRef = `PB-FLW-WALLET-${randomUUID()}`;
    const siteUrl = (process.env.NEXT_PUBLIC_SITE_URL || 'https://primeboostnigeria.com').replace(/\/$/, '');

    const { error: intentError } = await supabase.from('flutterwave_wallet_payments').insert({
      user_id: user.id,
      tx_ref: txRef,
      amount,
      currency: 'NGN',
      status: 'pending',
    });

    if (intentError) {
      console.error('Flutterwave payment intent error:', intentError);
      return NextResponse.json({ success: false, error: 'Unable to prepare your payment. Please try again.' }, { status: 500 });
    }

    const response = await fetch('https://api.flutterwave.com/v3/payments', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${secretKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        tx_ref: txRef,
        amount,
        currency: 'NGN',
        redirect_url: `${siteUrl}/payment/flutterwave/callback`,
        customer: { email: user.email, name: user.user_metadata?.full_name || user.email },
        customizations: {
          title: 'PrimeBoost Nigeria',
          description: 'Wallet funding',
        },
        meta: { purpose: 'wallet_funding', user_id: user.id },
      }),
      cache: 'no-store',
    });

    const result = await response.json();
    if (!response.ok || result?.status !== 'success' || !result?.data?.link) {
      console.error('Flutterwave checkout initialization failed:', result);
      return NextResponse.json({ success: false, error: result?.message || 'Unable to start Flutterwave checkout.' }, { status: 502 });
    }

    return NextResponse.json({ success: true, payment_link: result.data.link, tx_ref: txRef });
  } catch (error) {
    console.error('Flutterwave initialize error:', error);
    return NextResponse.json({ success: false, error: 'Something went wrong while starting your payment.' }, { status: 500 });
  }
}
