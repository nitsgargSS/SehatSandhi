-- ============================================================================
-- 0343 — Care Partners write to partners@sehatsandhi.com
-- ============================================================================
-- AFTER 0342. Safe to re-run.
--
-- Nitin, 22 Nov 2026: one address for everything to do with partners, kept
-- apart from the general contact@ inbox. The partner pages, the Help Center and
-- the fake-partner warning on /verify read partner_contact_email; partner
-- emails (fee receipt, renewal) reply to it. The privacy Grievance Officer
-- stays at contact@ (the company's legal contact).
--
-- Before production: create the partners@sehatsandhi.com mailbox (or alias) in
-- Zoho Mail, so replies and notices actually arrive.
-- ============================================================================

update site_settings set value = 'partners@sehatsandhi.com', updated_at = now()
 where key = 'partner_contact_email' and value in ('contact@sehatsandhi.com', '');
insert into site_settings (key, value) values ('partner_contact_email', 'partners@sehatsandhi.com')
on conflict (key) do nothing;
