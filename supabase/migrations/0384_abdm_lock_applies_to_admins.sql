-- 0384: the ABDM identity lock (0383) had let Sehatsandhi admins through. An owner who is also an admin
-- could rename a verified patient from the clinic's own screen. Nobody signed in can now; a genuinely
-- wrong record is repaired in the database (no signed-in user there).

create or replace function sehat_abdm_lock_verified()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  -- A confirmation by ABDM (the gateway, or any write that newly sets it) records the number.
  if new.abha_verified_at is not null and new.abha_verified_at is distinct from old.abha_verified_at then
    new.abha_confirmed_number := new.abha_number;
  end if;
  if old.abha_confirmed_number is not null and auth.uid() is not null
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
