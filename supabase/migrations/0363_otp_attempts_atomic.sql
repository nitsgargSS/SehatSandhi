-- ============================================================================
-- 0363 — OTP guesses are counted atomically (audit H3)
-- ============================================================================
-- AFTER 0362. Safe to re-run. SANDBOX FIRST.
-- The edge functions read `attempts`, checked it, then wrote attempts+1: thousands of parallel
-- guesses all saw 0. This claims one attempt per guess in a single UPDATE (row lock), so the
-- 5-guess cap holds however many requests arrive at once. Service key only.
-- ============================================================================
create or replace function sehat_otp_claim_attempt(p_table text, p_id uuid, p_max int)
returns int language plpgsql volatile security definer set search_path = public as $$
declare v int;
begin
  if p_table = 'login_codes' then
    update login_codes set attempts = attempts + 1 where id = p_id and consumed_at is null and attempts < p_max returning attempts into v;
  elsif p_table = 'care_partner_login_codes' then
    update care_partner_login_codes set attempts = attempts + 1 where id = p_id and consumed_at is null and attempts < p_max returning attempts into v;
  elsif p_table = 'phone_verifications' then
    update phone_verifications set attempts = attempts + 1 where id = p_id and verified_at is null and attempts < p_max returning attempts into v;
  else
    raise exception 'unknown table';
  end if;
  return v;   -- null: no attempts left (or already used)
end $$;
revoke all on function sehat_otp_claim_attempt(text, uuid, int) from public, anon, authenticated;
grant execute on function sehat_otp_claim_attempt(text, uuid, int) to service_role;
notify pgrst, 'reload schema';
