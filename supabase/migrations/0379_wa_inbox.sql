-- ============================================================================
-- 0379 — WhatsApp inbox: conversations people have with the bot number, and "I want to speak to someone"
-- ============================================================================
-- AFTER 0378. Safe to re-run. SANDBOX FIRST.
--
-- wa_inbox_threads  one row per person (phone) who is in a conversation we keep: name, last message, and
--                   needs_human (they asked for a person) until an admin marks it resolved.
-- wa_inbox_messages the messages themselves, both ways.
-- PRIVACY: only the doctors' meet conversation and a request for a person are kept (written by the
-- whatsapp-inbound function with the service key). Ordinary patient chats are NOT stored here.
-- Nobody but an admin can read them (RLS closed; admin functions only).
-- ============================================================================
create table if not exists wa_inbox_threads (
  phone text primary key,
  name text,
  topic text not null default 'doctors-meet',
  needs_human boolean not null default false,
  needs_human_at timestamptz,
  resolved_at timestamptz,
  last_in_at timestamptz,
  last_text text,
  updated_at timestamptz not null default now()
);
create table if not exists wa_inbox_messages (
  id bigserial primary key,
  phone text not null references wa_inbox_threads(phone) on delete cascade,
  direction text not null check (direction in ('in', 'out')),
  body text not null,
  by_admin boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists wa_inbox_messages_phone_idx on wa_inbox_messages (phone, created_at);
alter table wa_inbox_threads enable row level security;
alter table wa_inbox_messages enable row level security;
revoke all on wa_inbox_threads, wa_inbox_messages from anon, authenticated;

create or replace function sehat_admin_wa_threads()
returns setof wa_inbox_threads language plpgsql stable security definer set search_path = public as $$
begin
  if not sehat_is_admin() then raise exception 'Admins only.' using errcode = '42501'; end if;
  return query select * from wa_inbox_threads order by (needs_human and resolved_at is null) desc, coalesce(last_in_at, updated_at) desc limit 300;
end $$;

create or replace function sehat_admin_wa_thread(p_phone text)
returns setof wa_inbox_messages language plpgsql stable security definer set search_path = public as $$
begin
  if not sehat_is_admin() then raise exception 'Admins only.' using errcode = '42501'; end if;
  return query select * from wa_inbox_messages where phone = p_phone order by created_at limit 500;
end $$;

create or replace function sehat_admin_wa_resolve(p_phone text, p_open boolean default false)
returns void language plpgsql volatile security definer set search_path = public as $$
begin
  if not sehat_is_admin() then raise exception 'Admins only.' using errcode = '42501'; end if;
  update wa_inbox_threads set resolved_at = case when p_open then null else now() end,
         needs_human = case when p_open then true else needs_human end, updated_at = now() where phone = p_phone;
end $$;
revoke all on function sehat_admin_wa_threads(), sehat_admin_wa_thread(text), sehat_admin_wa_resolve(text, boolean) from public, anon;
grant execute on function sehat_admin_wa_threads(), sehat_admin_wa_thread(text), sehat_admin_wa_resolve(text, boolean) to authenticated;
notify pgrst, 'reload schema';
