-- Flutterwave wallet funding: server-owned payment intents and atomic reconciliation.
CREATE TABLE IF NOT EXISTS public.flutterwave_wallet_payments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.user_profiles(id) ON DELETE CASCADE,
  tx_ref TEXT NOT NULL UNIQUE,
  amount NUMERIC(12,2) NOT NULL CHECK (amount >= 500 AND amount <= 500000),
  currency TEXT NOT NULL DEFAULT 'NGN' CHECK (currency = 'NGN'),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'successful', 'failed')),
  flutterwave_transaction_id BIGINT UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  paid_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_flw_wallet_payments_user_created
  ON public.flutterwave_wallet_payments(user_id, created_at DESC);

ALTER TABLE public.flutterwave_wallet_payments ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can view their Flutterwave wallet payments" ON public.flutterwave_wallet_payments;
CREATE POLICY "Users can view their Flutterwave wallet payments"
  ON public.flutterwave_wallet_payments FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id);

REVOKE INSERT, UPDATE, DELETE ON public.flutterwave_wallet_payments FROM anon, authenticated;
GRANT SELECT, INSERT ON public.flutterwave_wallet_payments TO authenticated;

DROP POLICY IF EXISTS "Users can create their own pending Flutterwave payments" ON public.flutterwave_wallet_payments;
CREATE POLICY "Users can create their own pending Flutterwave payments"
  ON public.flutterwave_wallet_payments FOR INSERT
  TO authenticated
  WITH CHECK (
    auth.uid() = user_id
    AND status = 'pending'
    AND flutterwave_transaction_id IS NULL
    AND paid_at IS NULL
  );

CREATE OR REPLACE FUNCTION public.reconcile_flutterwave_wallet_funding(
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
  v_payment public.flutterwave_wallet_payments%ROWTYPE;
  v_wallet public.wallets%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL OR auth.uid() <> p_user_id THEN
    RAISE EXCEPTION 'Unauthorized';
  END IF;

  SELECT * INTO v_payment
  FROM public.flutterwave_wallet_payments
  WHERE tx_ref = p_tx_ref AND user_id = p_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Payment reference not found';
  END IF;

  IF v_payment.status = 'successful' THEN
    RETURN jsonb_build_object('success', true, 'already_processed', true, 'amount', v_payment.amount);
  END IF;

  IF v_payment.status <> 'pending' OR v_payment.currency <> 'NGN'
     OR v_payment.amount <> p_amount OR p_amount < 500
     OR p_transaction_id IS NULL THEN
    RAISE EXCEPTION 'Payment details do not match the pending payment';
  END IF;

  SELECT * INTO v_wallet
  FROM public.wallets
  WHERE user_id = p_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Wallet not found';
  END IF;

  INSERT INTO public.wallet_transactions (
    user_id, wallet_id, transaction_type, source, amount, reference, description
  ) VALUES (
    p_user_id, v_wallet.id, 'credit'::public.transaction_type,
    'wallet_fund'::public.transaction_source, p_amount, p_tx_ref,
    'Wallet funded via Flutterwave'
  );

  UPDATE public.wallets
  SET balance = COALESCE(balance, 0) + p_amount,
      total_funded = COALESCE(total_funded, 0) + p_amount,
      updated_at = now()
  WHERE id = v_wallet.id;

  UPDATE public.flutterwave_wallet_payments
  SET status = 'successful',
      flutterwave_transaction_id = p_transaction_id,
      paid_at = now()
  WHERE id = v_payment.id;

  RETURN jsonb_build_object('success', true, 'already_processed', false, 'amount', p_amount);
END;
$$;

REVOKE ALL ON FUNCTION public.reconcile_flutterwave_wallet_funding(UUID, TEXT, NUMERIC, BIGINT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.reconcile_flutterwave_wallet_funding(UUID, TEXT, NUMERIC, BIGINT) TO authenticated;
NOTIFY pgrst, 'reload schema';
