-- Teacher class move for the 聚光单词（grok） roster.
-- Run once in the Supabase SQL editor (project cmainasvlfdynidabunp)
-- AFTER grok/supabase/teacher_read.sql. Safe to re-run.
-- Opening a pull request does not apply this file. The roster drag
-- cannot persist until this function exists in the live project.
--
-- Own-row RLS is unchanged. There is no teacher UPDATE policy.
-- A teacher still cannot write user_progress except through this RPC,
-- and the RPC changes only:
--   user_progress.save.profile.cls
--   user_progress.save.updatedAt
--   auth.users.raw_user_meta_data.class_name
-- Cards, practice, mustPractice, and every other save key stay put.
-- The column updated_at moves only when save.updatedAt moves, via the
-- existing user_progress trigger.
--
-- Authorization reads auth.jwt() app_metadata.role inside the definer.
-- Signup class_name is identity, not a role. This file does not seed roles.
-- The browser keeps using the anon / publishable key. Do not put a
-- service_role key in the site.

create or replace function private.teacher_assign_class(student_id uuid, class_name text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  cls text;
  existing jsonb;
  next_save jsonb;
  meta jsonb;
  save_cls text;
  meta_cls text;
  stamp timestamptz;
  iso text;
  row_updated timestamptz;
begin
  perform set_config('lock_timeout', '4s', true);

  if auth.uid() is null
     or coalesce((auth.jwt() -> 'app_metadata' ->> 'role') = 'teacher', false) is not true then
    raise exception 'not_teacher' using errcode = '42501';
  end if;

  if student_id is null then
    raise exception 'student_required' using errcode = '22023';
  end if;

  -- Same rules as grok/profile-name.js validateClassName:
  -- strip controls, collapse whitespace, trim, required, at most 20 characters.
  cls := btrim(
    regexp_replace(
      regexp_replace(coalesce(class_name, ''), '[[:cntrl:]]', '', 'g'),
      '[[:space:]]+',
      ' ',
      'g'
    )
  );
  if cls is null or cls = '' then
    raise exception 'class_name_required' using errcode = '22023';
  end if;
  if char_length(cls) > 20 then
    raise exception 'class_name_too_long' using errcode = '22023';
  end if;

  select p.save
    into existing
  from public.user_progress p
  where p.user_id = student_id
  for update;
  if not found then
    raise exception 'student_save_missing' using errcode = 'P0002';
  end if;
  if jsonb_typeof(existing) is distinct from 'object' then
    raise exception 'student_save_invalid' using errcode = '22023';
  end if;

  select u.raw_user_meta_data
    into meta
  from auth.users u
  where u.id = student_id
  for update;
  if not found then
    raise exception 'student_save_missing' using errcode = 'P0002';
  end if;
  if jsonb_typeof(meta) is distinct from 'object' then
    meta := '{}'::jsonb;
  end if;

  save_cls := '';
  if jsonb_typeof(existing -> 'profile') = 'object' then
    save_cls := coalesce(existing #>> '{profile,cls}', '');
  end if;
  meta_cls := coalesce(meta ->> 'class_name', '');

  if save_cls = cls and meta_cls = cls then
    return jsonb_build_object(
      'user_id', student_id,
      'cls', cls,
      'unchanged', true
    );
  end if;

  next_save := existing;
  iso := null;
  row_updated := null;
  if save_cls is distinct from cls then
    if jsonb_typeof(next_save -> 'profile') is distinct from 'object' then
      next_save := jsonb_set(next_save, '{profile}', '{}'::jsonb, true);
    end if;
    stamp := now();
    iso := to_char(stamp at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
    next_save := jsonb_set(next_save, '{profile,cls}', to_jsonb(cls), true);
    next_save := jsonb_set(next_save, '{updatedAt}', to_jsonb(iso), true);
    if next_save is null
       or jsonb_typeof(next_save) is distinct from 'object'
       or (existing - 'profile' - 'updatedAt') is distinct from (next_save - 'profile' - 'updatedAt')
       or (
         jsonb_typeof(existing -> 'profile') = 'object'
         and (existing -> 'profile' - 'cls') is distinct from (next_save -> 'profile' - 'cls')
       ) then
      raise exception 'class_move_would_change_save' using errcode = '54000';
    end if;
    update public.user_progress
      set save = next_save
      where user_id = student_id
      returning updated_at into row_updated;
  end if;

  if meta_cls is distinct from cls then
    update auth.users
      set raw_user_meta_data = meta || jsonb_build_object('class_name', cls)
      where id = student_id;
  end if;

  return jsonb_build_object(
    'user_id', student_id,
    'cls', cls,
    'unchanged', false,
    'updated_at', row_updated,
    'updatedAt', iso
  );
end;
$$;

comment on function private.teacher_assign_class(uuid, text) is
  'Teacher-only class move. Sets save.profile.cls, save.updatedAt, and signup class_name. Refuses to rewrite any other save key.';

grant usage on schema private to authenticated;

revoke all on function private.teacher_assign_class(uuid, text) from public;
revoke all on function private.teacher_assign_class(uuid, text) from anon;
revoke all on function private.teacher_assign_class(uuid, text) from authenticated;
grant execute on function private.teacher_assign_class(uuid, text) to authenticated;

create or replace function public.teacher_assign_class(student_id uuid, class_name text)
returns jsonb
language plpgsql
volatile
security invoker
set search_path = public
as $$
begin
  if not public.is_teacher() then
    raise exception 'not_teacher' using errcode = '42501';
  end if;
  return private.teacher_assign_class(student_id, class_name);
end;
$$;

comment on function public.teacher_assign_class(uuid, text) is
  'Teacher-only class move. Callers whose app_metadata.role is not teacher get not_teacher.';

revoke all on function public.teacher_assign_class(uuid, text) from public;
revoke all on function public.teacher_assign_class(uuid, text) from anon;
grant execute on function public.teacher_assign_class(uuid, text) to authenticated;

notify pgrst, 'reload schema';
