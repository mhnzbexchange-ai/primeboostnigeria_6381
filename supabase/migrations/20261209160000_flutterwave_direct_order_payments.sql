-- Direct Flutterwave service-order payments. Orders are created only after provider verification.
CREATE TABLE IF NOT EXISTS public.flutterwave_order_payments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.user_profiles(id) ON DELETE CASCADE,
  tx_ref TEXT NOT NULL UNIQUE,
  service_id TEXT NOT NULL REFERENCES public.services(id),
  platform TEXT NOT NULL,
  target_url TEXT NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  amount NUMERIC(12,2) NOT NULL CHECK (amount > 0),
  currency TEXT NOT NULL DEFAULT 'NGN' CHECK (currency = 'NGN'),
  discount_code TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'successful', 'failed')),
  flutterwave_transaction_id BIGINT UNIQUE,
  order_id UUID REFERENCES public.orders(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  paid_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_flw_order_payments_user_created
  ON public.flutterwave_order_payments(user_id, created_at DESC);

ALTER TABLE public.flutterwave_order_payments ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Users can view their Flutterwave order payments" ON public.flutterwave_order_payments;
CREATE POLICY "Users can view their Flutterwave order payments"
  ON public.flutterwave_order_payments FOR SELECT TO authenticated
  USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can create their own pending Flutterwave orders" ON public.flutterwave_order_payments;
CREATE POLICY "Users can create their own pending Flutterwave orders"
  ON public.flutterwave_order_payments FOR INSERT TO authenticated
  WITH CHECK (
    auth.uid() = user_id AND status = 'pending'
    AND flutterwave_transaction_id IS NULL AND order_id IS NULL AND paid_at IS NULL
  );

GRANT SELECT, INSERT ON public.flutterwave_order_payments TO authenticated;
REVOKE UPDATE, DELETE ON public.flutterwave_order_payments FROM anon, authenticated;

CREATE OR REPLACE FUNCTION public.reconcile_flutterwave_order_payment(
  p_user_id UUID,
  p_tx_ref TEXT,
  p_amount NUMERIC,
  p_transaction_id BIGINT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_payment public.flutterwave_order_payments%ROWTYPE;
  v_service public.services%ROWTYPE;
  v_order_id UUID;
BEGIN
  SELECT * INTO v_payment
  FROM public.flutterwave_order_payments
  WHERE tx_ref = p_tx_ref AND user_id = p_user_id
  FOR UPDATE;

  IF NOT FOUND THEN RAISE EXCEPTION 'Payment reference not found'; END IF;

  IF v_payment.status = 'successful' AND v_payment.order_id IS NOT NULL THEN
    RETURN jsonb_build_object('success', true, 'already_processed', true, 'order_id', v_payment.order_id);
  END IF;

  IF v_payment.status <> 'pending' OR v_payment.currency <> 'NGN'
     OR v_payment.amount <> p_amount OR p_transaction_id IS NULL THEN
    RAISE EXCEPTION 'Payment details do not match the pending order';
  END IF;

  SELECT * INTO v_service FROM public.services
  WHERE id = v_payment.service_id AND is_active = true;

  IF NOT FOUND OR v_service.platform <> v_payment.platform
     OR v_payment.quantity < v_service.min_qty
     OR v_payment.quantity > v_service.max_qty THEN
    RAISE EXCEPTION 'The selected service is no longer available';
  END IF;

  INSERT INTO public.orders (
    user_id, service_id, platform, service_name, target_url,
    quantity, amount, order_status, progress
  ) VALUES (
    v_payment.user_id, v_payment.service_id, v_payment.platform,
    v_service.name, v_payment.target_url, v_payment.quantity,
    v_payment.amount, 'pending'::public.order_status, 0
  ) RETURNING id INTO v_order_id;

  UPDATE public.flutterwave_order_payments
  SET status = 'successful',
      flutterwave_transaction_id = p_transaction_id,
      order_id = v_order_id,
      paid_at = now()
  WHERE id = v_payment.id;

  RETURN jsonb_build_object('success', true, 'already_processed', false, 'order_id', v_order_id);
END;
$$;

REVOKE ALL ON FUNCTION public.reconcile_flutterwave_order_payment(UUID, TEXT, NUMERIC, BIGINT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reconcile_flutterwave_order_payment(UUID, TEXT, NUMERIC, BIGINT) TO service_role;
NOTIFY pgrst, 'reload schema';
