-- Server-side aggregations so the dashboard and period pickers don't have to
-- stream every historical row into Node. SECURITY INVOKER keeps RLS enforced.

CREATE OR REPLACE FUNCTION get_available_periods(p_account_id UUID DEFAULT NULL)
RETURNS TABLE(year INT, month INT)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
  SELECT DISTINCT
    EXTRACT(YEAR FROM expense_date)::INT AS year,
    EXTRACT(MONTH FROM expense_date)::INT AS month
  FROM expenses
  WHERE (p_account_id IS NULL OR account_id = p_account_id)
  ORDER BY year DESC, month ASC;
$$;

CREATE OR REPLACE FUNCTION get_account_balance_summary(
  p_account_id UUID DEFAULT NULL,
  p_debt_category_id UUID DEFAULT NULL
)
RETURNS TABLE(
  year INT,
  neto NUMERIC,
  bank_total NUMERIC,
  cash_total NUMERIC
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
  SELECT
    EXTRACT(YEAR FROM expense_date)::INT AS year,
    COALESCE(SUM(amount), 0) AS neto,
    COALESCE(SUM(CASE WHEN payment_method = 'cash' THEN 0 ELSE amount END), 0) AS bank_total,
    COALESCE(SUM(CASE WHEN payment_method = 'cash' THEN amount ELSE 0 END), 0) AS cash_total
  FROM expenses
  WHERE excluded = FALSE
    AND (p_account_id IS NULL OR account_id = p_account_id)
    AND (p_debt_category_id IS NULL OR category_id IS DISTINCT FROM p_debt_category_id)
  GROUP BY EXTRACT(YEAR FROM expense_date)::INT
  ORDER BY year ASC;
$$;

GRANT EXECUTE ON FUNCTION get_available_periods(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION get_account_balance_summary(UUID, UUID) TO authenticated;
