-- Student & teacher class leaderboard snapshot for 聚光单词（grok）.
-- Run once in the Supabase SQL editor (Dashboard → SQL → New query) for project
-- cmainasvlfdynidabunp. Safe to re-run: function is replaced in place.
--
-- Security & privacy:
--   - Does NOT modify user_progress RLS or any teacher_read / overview function.
--   - Authenticated callers only (revoked from public and anon).
--   - Excludes teacher account `andyisback@163.com` from the ranked pool.
--   - Returns ONLY Top 3 display names + values and the caller's own rank/gap.
--     Never returns other students' emails, user_ids, raw saves, or weak words.
--
-- Metrics (matching grok/study-metrics.js & commit 5f0ee6d):
--   1. today_answers (今日答题量): save.daily[local_today]: c + w + unk
--   2. learned_words (累计已学会): cards where state='review' AND interval>=1
--      AND (mastered=true OR (mastered is not false AND mastery>=3))

create or replace function public.class_leaderboard_snapshot(tz_offset_minutes integer default 0)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, auth
set statement_timeout = '10s'
as $$
declare
  caller_id uuid := auth.uid();
  caller_email text := '';
  tz_off integer := greatest(-840, least(840, coalesce(tz_offset_minutes, 0)));
  excluded_email constant text := 'andyisback@163.com';
  is_excluded boolean := false;
  today_key text;
  body jsonb;
begin
  if caller_id is null then
    raise exception 'not_authenticated' using errcode = '42501';
  end if;

  select lower(coalesce(u.email, ''))
    into caller_email
  from auth.users u
  where u.id = caller_id;

  is_excluded := (coalesce(caller_email, '') = excluded_email);
  today_key := to_char((now() at time zone 'UTC') - make_interval(mins => tz_off), 'YYYY-MM-DD');

  with eligible as materialized (
    select
      p.user_id,
      p.updated_at,
      case
        when jsonb_typeof(p.save->'profile') = 'object'
          and btrim(coalesce(p.save->'profile'->>'name', '')) <> ''
          then btrim(p.save->'profile'->>'name')
        when coalesce(u.email, '') <> '' and strpos(u.email, '@') > 1
          then left(split_part(u.email, '@', 1), 2) || '***'
        else '同学'
      end as display_name,
      case
        when jsonb_typeof(p.save->'daily') = 'object'
          and jsonb_typeof(p.save->'daily'->today_key) = 'object'
          then
            greatest(0, coalesce((p.save->'daily'->today_key->>'c')::int, 0))
            + greatest(0, coalesce((p.save->'daily'->today_key->>'w')::int, 0))
            + greatest(0, coalesce((p.save->'daily'->today_key->>'unk')::int, 0))
        else 0
      end as today_answers,
      coalesce((
        select count(*)::int
        from jsonb_each(
          case when jsonb_typeof(p.save->'cards') = 'object'
            then p.save->'cards' else '{}'::jsonb end
        ) c(k, v)
        where jsonb_typeof(c.v) = 'object'
          and c.v->>'state' = 'review'
          and coalesce((c.v->>'interval')::numeric, 0) >= 1
          and (
            c.v->>'mastered' = 'true'
            or (
              coalesce(c.v->>'mastered', '') <> 'false'
              and coalesce((c.v->>'mastery')::numeric, 0) >= 3
            )
          )
      ), 0) as learned_words
    from public.user_progress p
    join auth.users u on u.id = p.user_id
    where lower(coalesce(u.email, '')) <> excluded_email
  ),
  ranked_today as (
    select
      e.user_id,
      e.display_name,
      e.today_answers as val,
      row_number() over (
        order by e.today_answers desc, e.learned_words desc, e.updated_at asc, e.user_id asc
      )::int as rnk,
      lag(e.today_answers) over (
        order by e.today_answers desc, e.learned_words desc, e.updated_at asc, e.user_id asc
      )::int as above_val,
      lead(e.today_answers) over (
        order by e.today_answers desc, e.learned_words desc, e.updated_at asc, e.user_id asc
      )::int as below_val,
      count(*) over ()::int as total_n
    from eligible e
  ),
  ranked_learned as (
    select
      e.user_id,
      e.display_name,
      e.learned_words as val,
      row_number() over (
        order by e.learned_words desc, e.today_answers desc, e.updated_at asc, e.user_id asc
      )::int as rnk,
      lag(e.learned_words) over (
        order by e.learned_words desc, e.today_answers desc, e.updated_at asc, e.user_id asc
      )::int as above_val,
      lead(e.learned_words) over (
        order by e.learned_words desc, e.today_answers desc, e.updated_at asc, e.user_id asc
      )::int as below_val,
      count(*) over ()::int as total_n
    from eligible e
  )
  select jsonb_build_object(
    'version', 'class-leaderboard-v1',
    'generated_at', now(),
    'day', today_key,
    'total_students', coalesce((select count(*)::int from eligible), 0),
    'is_excluded_self', is_excluded,
    'today', jsonb_build_object(
      'top3', coalesce((
        select jsonb_agg(
          jsonb_build_object(
            'rank', rt.rnk,
            'name', rt.display_name,
            'value', rt.val,
            'is_me', (rt.user_id = caller_id)
          ) order by rt.rnk
        )
        from ranked_today rt
        where rt.rnk <= 3
      ), '[]'::jsonb),
      'me', (
        select jsonb_build_object(
          'rank', rt.rnk,
          'name', rt.display_name,
          'value', rt.val,
          'above_rank', case when rt.rnk > 1 then rt.rnk - 1 else null end,
          'above_value', rt.above_val,
          'gap_to_above', case when rt.rnk > 1 then greatest(0, coalesce(rt.above_val, 0) - rt.val) else null end,
          'lead_over_second', case when rt.rnk = 1 and rt.below_val is not null then greatest(0, rt.val - rt.below_val) else null end,
          'total_students', rt.total_n
        )
        from ranked_today rt
        where rt.user_id = caller_id
      )
    ),
    'learned', jsonb_build_object(
      'top3', coalesce((
        select jsonb_agg(
          jsonb_build_object(
            'rank', rl.rnk,
            'name', rl.display_name,
            'value', rl.val,
            'is_me', (rl.user_id = caller_id)
          ) order by rl.rnk
        )
        from ranked_learned rl
        where rl.rnk <= 3
      ), '[]'::jsonb),
      'me', (
        select jsonb_build_object(
          'rank', rl.rnk,
          'name', rl.display_name,
          'value', rl.val,
          'above_rank', case when rl.rnk > 1 then rl.rnk - 1 else null end,
          'above_value', rl.above_val,
          'gap_to_above', case when rl.rnk > 1 then greatest(0, coalesce(rl.above_val, 0) - rl.val) else null end,
          'lead_over_second', case when rl.rnk = 1 and rl.below_val is not null then greatest(0, rl.val - rl.below_val) else null end,
          'total_students', rl.total_n
        )
        from ranked_learned rl
        where rl.user_id = caller_id
      )
    )
  )
  into body;

  return body;
end;
$$;

comment on function public.class_leaderboard_snapshot(integer) is
  'Read-only class leaderboard (Top 3 + caller rank/gap) for 今日答题量 and 累计已学会, excluding andyisback@163.com.';

revoke all on function public.class_leaderboard_snapshot(integer) from public;
revoke all on function public.class_leaderboard_snapshot(integer) from anon;
grant execute on function public.class_leaderboard_snapshot(integer) to authenticated;

notify pgrst, 'reload schema';
