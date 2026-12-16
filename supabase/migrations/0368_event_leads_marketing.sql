-- ============================================================================
-- 0368 — Doctors' meet survey: partial/other systems and online marketing answers
-- ============================================================================
-- AFTER 0367. Safe to re-run. SANDBOX FIRST.
alter table event_leads add column if not exists marketing_channels text[] not null default '{}';
alter table event_leads add column if not exists marketing_tool text;
alter table event_leads add column if not exists marketing_wish text;
alter table event_leads drop constraint if exists event_leads_current_system_check;
alter table event_leads add constraint event_leads_current_system_check
  check (current_system is null or current_system in ('none', 'paper', 'software', 'partial', 'other'));
notify pgrst, 'reload schema';
