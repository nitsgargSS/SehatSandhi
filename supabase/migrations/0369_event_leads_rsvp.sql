-- ============================================================================
-- 0369 — Doctors' meet: attendance (RSVP), people coming, and where the registration came from
-- ============================================================================
-- AFTER 0368. Safe to re-run. SANDBOX FIRST.
alter table event_leads add column if not exists attending text;
alter table event_leads add column if not exists guests int;
alter table event_leads add column if not exists source text;
alter table event_leads drop constraint if exists event_leads_attending_check;
alter table event_leads add constraint event_leads_attending_check check (attending is null or attending in ('yes', 'maybe', 'no'));
alter table event_leads drop constraint if exists event_leads_guests_check;
alter table event_leads add constraint event_leads_guests_check check (guests is null or guests between 0 and 20);
notify pgrst, 'reload schema';
