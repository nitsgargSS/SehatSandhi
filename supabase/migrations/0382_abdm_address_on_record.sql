-- 0382: the address kept from an ABHA (0381) also becomes the patient's address, when the record has
-- none. It was kept only per clinic for ABHA, so the record said "No address" with one printed below.
-- An address already on the record is never overwritten: it is the family's, shared by every member.

create or replace function sehat_abdm_fill_address()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if nullif(btrim(new.address), '') is not null then
    update patients p
       set address = left(btrim(new.address), 300),
           city = coalesce(nullif(btrim(p.city), ''), nullif(btrim(new.city), ''), nullif(btrim(new.district), '')),
           pin_code = coalesce(nullif(btrim(p.pin_code), ''), case when btrim(new.pin_code) ~ '^[1-9][0-9]{5}$' then btrim(new.pin_code) end),
           updated_at = now()
      from patient_members m
     where m.id = new.patient_member_id and p.id = m.patient_id and coalesce(btrim(p.address), '') = '';
  end if;
  return null;
end $$;
revoke all on function sehat_abdm_fill_address() from public, anon, authenticated;
drop trigger if exists abdm_fill_address on abdm_patient_profiles;
create trigger abdm_fill_address after insert or update of address on abdm_patient_profiles
  for each row execute function sehat_abdm_fill_address();

-- Those already saved: touching the address runs the same rule.
update abdm_patient_profiles set address = address where nullif(btrim(address), '') is not null;
