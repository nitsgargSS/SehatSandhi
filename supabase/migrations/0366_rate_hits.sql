-- ============================================================================
-- 0366 — A shared rate limiter for public endpoints (audit F-09)
-- ============================================================================
-- AFTER 0365. Safe to re-run. SANDBOX FIRST.
-- sehat_rate_hit(key, limit, window) records one hit and says whether the caller is still within
-- the limit. Service key only. Used by the login-code endpoints so one address cannot make us send
-- unlimited paid WhatsApp messages. Old rows are swept on the way.
-- ============================================================================
create table if not exists rate_hits (
  id bigserial primary key,
  key text not null,
  at timestamptz not null default now()
);
create index if not exists rate_hits_key_idx on rate_hits (key, at desc);
alter table rate_hits enable row level security;
revoke all on rate_hits from anon, authenticated;

create or replace function sehat_rate_hit(p_key text, p_limit int, p_window_seconds int)
returns boolean language plpgsql volatile security definer set search_path = public as $$
declare n int;
begin
  perform pg_advisory_xact_lock(hashtext('rate:' || p_key));
  select count(*) into n from rate_hits where key = p_key and at > now() - make_interval(secs => p_window_seconds);
  if n >= p_limit then return false; end if;
  insert into rate_hits (key) values (p_key);
  if random() < 0.02 then delete from rate_hits where at < now() - interval '2 days'; end if;
  return true;
end $$;
revoke all on function sehat_rate_hit(text, int, int) from public, anon, authenticated;
grant execute on function sehat_rate_hit(text, int, int) to service_role;
notify pgrst, 'reload schema';
