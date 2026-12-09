-- ============================================================================
-- 0357 — "Patient Connect", not "Marketing", as the plan's name
-- ============================================================================
-- AFTER 0356. Safe to re-run.
-- A business that takes Patient Connect on its own (0348) is quoted on the ₹0
-- base row code 'marketing', whose label read "Marketing". Plan screens and the
-- signup review showed that. Nobody is on the old marketing plan on prod.
-- ============================================================================
update plan_tiers set label = 'Patient Connect', updated_at = now() where code = 'marketing' and label <> 'Patient Connect';
