import { randomUUID } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';

export async function POST(request: NextRequest) {
  try {
    const supabase = await createClient();
    const { data: { user }, error: authError } = await supabase.auth.getUser();
    if (authError || !user?.email) {
      return NextResponse.json({ success: false, error: 'Please sign in before placing an order.' }, { status: 401 });
    }

    const body = await request.json();
    const serviceId = typeof body?.service_id === 'string' ? body.service_id : '';
    const platform = typeof body?.platform === 'string' ? body.platform : '';
    const targetUrl = typeof body?.target_url === 'string' ? body.target_url.trim() : '';
    const quantity = Number(body?.quantity);
    const discountCode = typeof body?.discount_code === 'string' ? body.discount_code.trim().toUpperCase() : '';

    if (!serviceId || !platform || !targetUrl || targetUrl.length > 2048 ||
        !Number.isSafeInteger(quantity) || quantity <= 0) {
      return NextResponse.json({ success: false, error: 'Please check the service, link and quantity.' }, { status: 400 });
    }
    try {
      const parsedUrl = new URL(targetUrl);
      if (!['http:', 'https:'].includes(parsedUrl.protocol)) throw new Error('Invalid URL');
    } catch {
      return NextResponse.json({ success: false, error: 'Enter a valid public profile, post or channel URL.' }, { status: 400 });
    }
    if (discountCode && discountCode !== 'PRIME10') {
      return NextResponse.json({ success: false, error: 'The discount code is invalid.' }, { status: 400 });
    }

    const { data: service, error: serviceError } = await supabase
      .from('services')
      .select('id, platform, name, price_per_unit, min_qty, max_qty, is_active')
      .eq('id', serviceId)
      .eq('is_active', true)
      .maybeSingle();

    if (serviceError || !service || service.platform !== platform) {
      return NextResponse.json({ success: false, error: 'This service is unavailable. Please refresh and choose another.' }, { status: 400 });
    }
    if (quantity < Number(service.min_qty) || quantity > Number(service.max_qty)) {
      return NextResponse.json({ success: false, error: `Quantity must be between ${service.min_qty} and ${service.max_qty.toLocaleString()}.` }, { status: 400 });
    }

    const originalAmount = Math.round(Number(service.price_per_unit) * quantity);
    const amount = discountCode === 'PRIME10'
      ? Math.max(0, originalAmount - Math.round(originalAmount * 0.1))
      : originalAmount;

    if (!Number.isSafeInteger(amount) || amount <= 0) {
      return NextResponse.json({ success: false, error: 'Unable to calculate this order total.' }, { status: 400 });
    }

    const secretKey = process.env.FLW_SECRET_KEY;
    if (!secretKey) {
      return NextResponse.json({ success: false, error: 'Flutterwave is not configured yet.' }, { status: 503 });
    }

    const txRef = `PB-FLW-ORDER-${randomUUID()}`;
    const siteUrl = (process.env.NEXT_PUBLIC_SITE_URL || 'https://primeboostnigeria.com').replace(/\/$/, '');

    const { error: intentError } = await supabase.from('flutterwave_order_payments').insert({
      user_id: user.id,
      tx_ref: txRef,
      service_id: service.id,
      platform: service.platform,
      target_url: targetUrl,
      quantity,
      amount,
      currency: 'NGN',
      discount_code: discountCode || null,
      status: 'pending',
    });
    if (intentError) {
      console.error('Flutterwave order intent error:', intentError);
      return NextResponse.json({ success: false, error: 'Unable to prepare this order payment.' }, { status: 500 });
    }

    const response = await fetch('https://api.flutterwave.com/v3/payments', {
      method: 'POST',
      headers: { Authorization: `Bearer ${secretKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        tx_ref: txRef,
        amount,
        currency: 'NGN',
        redirect_url: `${siteUrl}/payment/flutterwave/callback`,
        customer: { email: user.email, name: user.user_metadata?.full_name || user.email },
        customizations: { title: 'PrimeBoost Nigeria', description: `Order payment - ${service.platform} ${service.name}` },
        meta: { purpose: 'service_order', user_id: user.id, service_id: service.id },
      }),
      cache: 'no-store',
    });
    const result = await response.json();
    if (!response.ok || result?.status !== 'success' || !result?.data?.link) {
      console.error('Flutterwave order checkout initialization failed:', result);
      return NextResponse.json({ success: false, error: result?.message || 'Unable to start Flutterwave checkout.' }, { status: 502 });
    }

    return NextResponse.json({ success: true, payment_link: result.data.link, tx_ref: txRef, amount });
  } catch (error) {
    console.error('Flutterwave order initialize error:', error);
    return NextResponse.json({ success: false, error: 'Something went wrong while preparing your order.' }, { status: 500 });
  }
}
