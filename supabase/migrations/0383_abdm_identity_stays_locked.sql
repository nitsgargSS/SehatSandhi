-- 0383: once ABDM has confirmed who a patient is, that stays true. The 0381 lock looked only at
-- abha_verified_at, which "Change" clears: alter the ABHA number, and name, date of birth and gender
-- were editable again. Now the confirmed number is remembered, and it is locked with them. The ABHA
-- address may still be changed or removed, and verified again. A Sehatsandhi admin can repair a record.

alter table patient_members add column if not exists abha_confirmed_number text;

create or replace function sehat_abdm_lock_verified()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  -- A confirmation by ABDM (the gateway, or any write that newly sets it) records the number.
  if new.abha_verified_at is not null and new.abha_verified_at is distinct from old.abha_verified_at then
    new.abha_confirmed_number := new.abha_number;
  end if;
  if old.abha_confirmed_number is not null and auth.uid() is not null and not coalesce(sehat_is_admin(), false)
     and coalesce(current_setting('sehat.merging', true), '') = '' then
    if (new.full_name is distinct from old.full_name)
       or (old.gender is not null and new.gender is distinct from old.gender)
       or (old.date_of_birth is not null and new.date_of_birth is distinct from old.date_of_birth) then
      raise exception 'Name, date of birth and gender are confirmed by ABDM (ABHA) and cannot be edited.' using errcode = '42501';
    end if;
    if new.abha_number is distinct from old.abha_confirmed_number and new.abha_number is distinct from old.abha_number then
      raise exception 'This ABHA number was confirmed by ABDM and cannot be changed.' using errcode = '42501';
    end if;
    new.abha_confirmed_number := old.abha_confirmed_number;
  end if;
  return new;
end $$;
drop trigger if exists abdm_lock_verified on patient_members;
create trigger abdm_lock_verified before update on patient_members
  for each row execute function sehat_abdm_lock_verified();

update patient_members set abha_confirmed_number = abha_number
 where abha_verified_at is not null and abha_confirmed_number is null;
