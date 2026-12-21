-- ============================================================================
-- 0378 — Doctors' meet: RSVP, demo and questions by WhatsApp (replies to the group invite)
-- ============================================================================
-- AFTER 0377. Safe to re-run. SANDBOX FIRST.
--
-- The invite is posted by hand in the doctors' WhatsApp group with wa.me links to the bot number. A doctor's
-- reply ("RSVP Dr Sharma, Sharma Hospital") is saved as an event_leads row (source 'whatsapp'); where they are
-- in the little conversation (asking for the hospital, typing a question) lives on that row for an hour.
-- Questions typed in WhatsApp land in event_questions with the sender's number.
-- ============================================================================
alter table event_leads add column if not exists wa_state text;
alter table event_leads add column if not exists wa_state_at timestamptz;
alter table event_leads drop constraint if exists event_leads_wa_state_check;
alter table event_leads add constraint event_leads_wa_state_check check (wa_state is null or wa_state in ('name', 'clinic', 'ask'));
alter table event_questions add column if not exists phone text;
notify pgrst, 'reload schema';
