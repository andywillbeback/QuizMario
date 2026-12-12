-- Teacher board first paint. NOT applied by opening the pull request.
-- Run this file once in the Supabase SQL editor for project cmainasvlfdynidabunp
-- BEFORE the matching grok/teacher.js is deployed. Until then the page still
-- calls public.teacher_class_board() and can still hit the 25s browser deadline.
--
-- Do not merge until a teacher cold-loads official /grok/teacher.html (empty
-- cache) and a student account is still rejected. This file does not change
-- RLS, passwords, learner rows, or public.teacher_class_board().
--
-- Why: the live v2 snapshot is about 4.5MB of JSON (events ~3MB, touched cards
-- ~1.5MB). Building it is about a second. The browser's sync-core deadline is
-- 25s and includes the response body, so a cold or slow download aborts before
-- any KPI is drawn. This function returns only the facts the class overview
-- needs (roster, KPIs, and the six class charts). The heavy snapshot stays
-- available for per-student detail and 一键下载, and is loaded after first paint.
--
-- Authorization stays security invoker. is_teacher() runs first and raises
-- not_teacher (42501) for everyone else. Reads use the existing teacher SELECT
-- policies. EXECUTE is granted to authenticated only.
-- statement_timeout is 20s, inside the 25s browser deadline. The response is the
-- small overview, so the deadline is no longer spent downloading the full snapshot.
--
-- Day buckets use tz_offset_minutes from Date.getTimezoneOffset() (minutes
-- added to local time to get UTC; China is -480). Forget nodes use that same
-- local midnight. The event set matches the live v2 snapshot the board already
-- shows: rolling 7 days, session.start omitted, vocab.due_review counted only
-- when it is among that learner's latest 12 non-session events (到期信号).
-- Weak scores use max(card wrongs, wrong-answer events), not the sum, and a
-- wrong-book mark alone scores 1. That is the study-metrics.js rule.
--
-- accuracy_correct / accuracy_attempts are lifetime save.daily sums: c, and
-- c + w + unk, for every day in the save. 不会 counts in the denominator.
-- rc, rw, and n are not answers. This is not the 7-day daily object below.

create or replace function public.teacher_class_board_overview(tz_offset_minutes integer default 0)
returns jsonb
language plpgsql
volatile
security invoker
set search_path = public
set statement_timeout = '20s'
as $$
declare
  tz_off integer := greatest(-840, least(840, coalesce(tz_offset_minutes, 0)));
  body jsonb;
begin
  if not public.is_teacher() then
    raise exception 'not_teacher' using errcode = '42501';
  end if;

  with params as (
    select
      tz_off as off,
      now() as now_at,
      now() - interval '7 days' as since_at
  ),
  bounds as (
    select
      p.off,
      p.now_at,
      p.since_at,
      date_trunc('day', (p.now_at at time zone 'UTC') - make_interval(mins => p.off)) as local_today,
      (extract(epoch from p.now_at) * 1000)::bigint as now_ms,
      (extract(epoch from (
        (date_trunc('day', (p.now_at at time zone 'UTC') - make_interval(mins => p.off))
          + make_interval(mins => p.off)) at time zone 'UTC'
      )) * 1000)::bigint as start_ms
    from params p
  ),
  days as (
    select
      to_char(gs::date, 'YYYY-MM-DD') as day,
      (6 - ((select local_today::date from bounds) - gs::date))::int as idx
    from generate_series(
      (select local_today::date - 6 from bounds),
      (select local_today::date from bounds),
      interval '1 day'
    ) gs
  ),
  window_events as materialized (
    select
      e.event_id,
      coalesce(e.user_id, e.learner_id) as user_id,
      e.event_type,
      e.created_at,
      e.item_id,
      e.headword,
      e.evidence_kind,
      e.task_direction,
      e.payload,
      to_char((e.created_at at time zone 'UTC') - make_interval(mins => (select off from bounds)), 'YYYY-MM-DD') as local_day
    from public.learner_events e
    where e.created_at >= (select since_at from bounds)
      and e.created_at <= (select now_at from bounds)
      and coalesce(e.user_id, e.learner_id) is not null
  ),
  ranked_nonsession as (
    select
      w.user_id,
      w.event_type,
      row_number() over (partition by w.user_id order by w.created_at desc, w.event_id desc) as rn
    from window_events w
    where w.event_type not in ('session.start', 'session.end')
  ),
  touched_cards as materialized (
    select
      p.user_id,
      c.key,
      c.value as card,
      lower(trim(regexp_replace(c.key, '^.*::', ''))) as word,
      coalesce(c.value->>'state', '') as state,
      coalesce((c.value->>'interval')::numeric, 0) as interval,
      coalesce((c.value->>'mastery')::numeric, 0) as mastery,
      coalesce((c.value->>'reps')::numeric, 0) as reps,
      coalesce((c.value->>'correct')::numeric, 0) as correct,
      coalesce((c.value->>'wrong')::numeric, 0) as wrong,
      coalesce((c.value->>'unknown')::numeric, 0) as unknown,
      coalesce((c.value->>'due')::numeric, 0) as due,
      case
        when c.key ~ '^([A-Za-z0-9][A-Za-z0-9_-]*)\|[0-9]+::'
          then lower((regexp_match(c.key, '^([A-Za-z0-9][A-Za-z0-9_-]*)\|[0-9]+::'))[1])
        when c.key ~ '^[0-9]+::' then 'core'
        else ''
      end as track
    from public.user_progress p
    cross join lateral jsonb_each(coalesce(p.save->'cards', '{}'::jsonb)) c(key, value)
    where c.value->>'state' in ('learning', 'review')
       or coalesce((c.value->>'reps')::numeric, 0) > 0
       or coalesce((c.value->>'correct')::numeric, 0) > 0
       or coalesce((c.value->>'wrong')::numeric, 0) > 0
       or coalesce((c.value->>'unknown')::numeric, 0) > 0
       or coalesce((c.value->>'mastery')::numeric, 0) > 0
       or coalesce((c.value #>> '{polysemy,correct}')::numeric, 0)
          + coalesce((c.value #>> '{polysemy,wrong}')::numeric, 0)
          + coalesce((c.value #>> '{polysemy,unknown}')::numeric, 0) > 0
       or coalesce((c.value #>> '{collocationEvidence,correct}')::numeric, 0)
          + coalesce((c.value #>> '{collocationEvidence,wrong}')::numeric, 0)
          + coalesce((c.value #>> '{collocationEvidence,unknown}')::numeric, 0) > 0
       or coalesce((c.value #>> '{spelling,correct}')::numeric, 0)
          + coalesce((c.value #>> '{spelling,wrong}')::numeric, 0)
          + coalesce((c.value #>> '{spelling,unknown}')::numeric, 0) > 0
       or coalesce((c.value #>> '{spelling,typed,correct}')::numeric, 0)
          + coalesce((c.value #>> '{spelling,typed,wrong}')::numeric, 0)
          + coalesce((c.value #>> '{spelling,typed,unknown}')::numeric, 0) > 0
       or coalesce((c.value #>> '{spelling,mc,correct}')::numeric, 0)
          + coalesce((c.value #>> '{spelling,mc,wrong}')::numeric, 0)
          + coalesce((c.value #>> '{spelling,mc,unknown}')::numeric, 0) > 0
  ),
  card_facts as (
    select
      t.user_id,
      t.word,
      t.track,
      case when t.state = 'review' and t.interval >= 1 then 1 else 0.5 end as credit,
      case
        when t.mastery >= 3 then 4
        when t.mastery >= 2 then 3
        when t.mastery >= 1 then 2
        when t.mastery >= 0.5 then 1
        else 0
      end as bin,
      case
        when t.state in ('learning', 'review') then false
        when t.state = 'new' then true
        else t.reps = 0 and t.correct = 0 and t.wrong = 0 and not (t.unknown > 0)
      end as is_new,
      (t.state = 'review' and t.interval >= 1) as solid,
      t.due,
      t.wrong
        + case
            when t.card #> '{spelling,wrong}' is not null and jsonb_typeof(t.card #> '{spelling,wrong}') <> 'null'
              then coalesce((t.card #>> '{spelling,wrong}')::numeric, 0)
            when t.card #> '{spelling,typed,wrong}' is not null and jsonb_typeof(t.card #> '{spelling,typed,wrong}') <> 'null'
              then coalesce((t.card #>> '{spelling,typed,wrong}')::numeric, 0)
            else 0
          end
        + coalesce((t.card #>> '{polysemy,wrong}')::numeric, 0)
        + coalesce((t.card #>> '{collocationEvidence,wrong}')::numeric, 0) as card_wrong
    from touched_cards t
  ),
  card_forget as (
    select
      c.*,
      case
        when c.is_new then ''
        when c.due > 0 and c.due < (select start_ms from bounds) then 'overdue'
        when c.due = 0 or c.due <= (select now_ms from bounds) then 'due'
        when c.solid then 'solid'
        else 'learning'
      end as bucket
    from card_facts c
  ),
  card_roll as (
    select
      user_id,
      count(*)::int as touched,
      coalesce(sum(credit), 0) as credit,
      count(*) filter (where bin = 0)::int as b0,
      count(*) filter (where bin = 1)::int as b1,
      count(*) filter (where bin = 2)::int as b2,
      count(*) filter (where bin = 3)::int as b3,
      count(*) filter (where bin = 4)::int as b4,
      count(*) filter (where bucket = 'due')::int as due_n,
      count(*) filter (where bucket = 'overdue')::int as overdue_n,
      count(*) filter (where bucket = 'learning')::int as learning_n,
      count(*) filter (where bucket = 'solid')::int as solid_n
    from card_forget
    group by user_id
  ),
  card_practice as (
    select
      user_id,
      sum(correct + wrong + unknown) as ordinary,
      sum(greatest(
        coalesce((card #>> '{spelling,correct}')::numeric, 0)
          + coalesce((card #>> '{spelling,wrong}')::numeric, 0)
          + coalesce((card #>> '{spelling,unknown}')::numeric, 0),
        coalesce((card #>> '{spelling,typed,correct}')::numeric, 0)
          + coalesce((card #>> '{spelling,typed,wrong}')::numeric, 0)
          + coalesce((card #>> '{spelling,typed,unknown}')::numeric, 0)
          + coalesce((card #>> '{spelling,mc,correct}')::numeric, 0)
          + coalesce((card #>> '{spelling,mc,wrong}')::numeric, 0)
          + coalesce((card #>> '{spelling,mc,unknown}')::numeric, 0)
      )) as spelling,
      sum(
        coalesce((card #>> '{polysemy,correct}')::numeric, 0)
        + coalesce((card #>> '{polysemy,wrong}')::numeric, 0)
        + coalesce((card #>> '{polysemy,unknown}')::numeric, 0)
        + coalesce((card #>> '{collocationEvidence,correct}')::numeric, 0)
        + coalesce((card #>> '{collocationEvidence,wrong}')::numeric, 0)
        + coalesce((card #>> '{collocationEvidence,unknown}')::numeric, 0)
      ) as other
    from touched_cards
    group by user_id
  ),
  practice_roll as (
    select p.user_id,
      greatest(coalesce(daily.n, 0), coalesce(c.ordinary, 0),
        coalesce((p.save #>> '{practice,hint,n}')::numeric, 0),
        coalesce((p.save #>> '{practice,meaning,n}')::numeric, 0))
      + greatest(coalesce(c.spelling, 0),
        coalesce((p.save #>> '{practice,spelling,n}')::numeric, 0))
      + coalesce(c.other, 0) as total
    from public.user_progress p
    left join card_practice c on c.user_id = p.user_id
    cross join lateral (
      select sum(coalesce((b.value->>'c')::numeric, 0)
        + coalesce((b.value->>'w')::numeric, 0)
        + coalesce((b.value->>'unk')::numeric, 0)) as n
      from jsonb_each(case when jsonb_typeof(p.save->'daily') = 'object'
        then p.save->'daily' else '{}'::jsonb end) b
    ) daily
  ),
  accuracy_roll as (
    select p.user_id,
      coalesce(daily.correct, 0) as correct,
      coalesce(daily.attempts, 0) as attempts
    from public.user_progress p
    cross join lateral (
      select
        sum(coalesce((b.value->>'c')::numeric, 0)) as correct,
        sum(
          coalesce((b.value->>'c')::numeric, 0)
          + coalesce((b.value->>'w')::numeric, 0)
          + coalesce((b.value->>'unk')::numeric, 0)
        ) as attempts
      from jsonb_each(case when jsonb_typeof(p.save->'daily') = 'object'
        then p.save->'daily' else '{}'::jsonb end) b
    ) daily
  ),
  card_tracks as (
    select distinct user_id, track
    from card_facts
    where track <> ''
  ),
  answer_tracks as (
    select s.user_id, s.created_at, s.track
    from (
      select
        w.user_id,
        w.created_at,
        w.event_id,
        count(distinct cand.track) filter (where cand.track <> '') as track_n,
        min(cand.track) filter (where cand.track <> '') as track
      from window_events w
      cross join lateral (
        select case
          when btrim(coalesce(w.payload->>'track', '')) ~ '^[A-Za-z0-9][A-Za-z0-9_-]*$'
            then lower(btrim(w.payload->>'track'))
          else ''
        end as track
        union all
        select case
          when item.key ~ '^([A-Za-z0-9][A-Za-z0-9_-]*)\|[0-9]+::'
            then lower((regexp_match(item.key, '^([A-Za-z0-9][A-Za-z0-9_-]*)\|[0-9]+::'))[1])
          when item.key ~ '^[0-9]+::' then 'core'
          else ''
        end
        from (select coalesce(nullif(btrim(w.item_id), ''), nullif(btrim(w.payload->>'item_id'), ''), '') as key) item
      ) cand(track)
      where w.event_type in ('vocab.answer_correct', 'vocab.answer_wrong', 'vocab.answer_unknown')
      group by w.user_id, w.created_at, w.event_id
    ) s
    where s.track_n = 1
  ),
  latest_answer as (
    select user_id, max(created_at) as at
    from answer_tracks
    group by user_id
  ),
  recent_tracks as (
    select a.user_id, array_agg(distinct a.track) as tracks
    from answer_tracks a
    join latest_answer l on l.user_id = a.user_id and a.created_at = l.at
    group by a.user_id
  ),
  observed_tracks as (
    select user_id, track from card_tracks
    union
    select user_id, track from answer_tracks
  ),
  track_label as (
    select
      o.user_id,
      case
        when coalesce(array_length(r.tracks, 1), 0) = 1 then
          case r.tracks[1]
            when 'core' then '原版核心'
            when 'zhongkao' then '中考'
            when 'gaokao' then '高考'
            when 'ielts' then '雅思'
            when 'ket' then 'KET'
            when 'pet' then 'PET'
            when 'cet4' then '四级'
            else r.tracks[1]
          end
        when count(*) = 1 then
          case min(o.track)
            when 'core' then '原版核心'
            when 'zhongkao' then '中考'
            when 'gaokao' then '高考'
            when 'ielts' then '雅思'
            when 'ket' then 'KET'
            when 'pet' then 'PET'
            when 'cet4' then '四级'
            else min(o.track)
          end
        else '多词库（' || string_agg(
          case o.track
            when 'core' then '原版核心'
            when 'zhongkao' then '中考'
            when 'gaokao' then '高考'
            when 'ielts' then '雅思'
            when 'ket' then 'KET'
            when 'pet' then 'PET'
            when 'cet4' then '四级'
            else o.track
          end,
          '、' order by o.track
        ) || '）'
      end as label
    from observed_tracks o
    left join recent_tracks r on r.user_id = o.user_id
    group by o.user_id, r.tracks
  ),
  card_weak as (
    select user_id, word, sum(card_wrong) as wrong
    from card_facts
    where word <> '' and card_wrong > 0
    group by user_id, word
  ),
  book_weak as (
    select
      p.user_id,
      lower(trim(case
        when coalesce(e.value->>'lemma', '') <> '' then e.value->>'lemma'
        else regexp_replace(e.key, '^.*::', '')
      end)) as word,
      count(*)::numeric as book
    from public.user_progress p
    cross join lateral jsonb_each(coalesce(p.save->'wrongBook', '{}'::jsonb)) e(key, value)
    where coalesce(e.value->>'active', '') = 'true'
    group by p.user_id, 2
  ),
  event_weak as (
    select
      w.user_id,
      lower(trim(coalesce(
        nullif(w.headword, ''),
        nullif(w.payload->>'headword', ''),
        nullif(w.payload->>'lemma', ''),
        ''
      ))) as word,
      count(*) filter (where w.event_type = 'vocab.answer_wrong')::numeric as events,
      count(*) filter (where w.event_type = 'vocab.wrong_book_add')::numeric as book
    from window_events w
    where w.event_type in ('vocab.answer_wrong', 'vocab.wrong_book_add')
    group by w.user_id, 2
  ),
  weak_rows as (
    select
      user_id,
      word,
      coalesce(sum(wrong), 0) as wrong,
      coalesce(sum(events), 0) as events,
      coalesce(sum(book), 0) as book
    from (
      select user_id, word, wrong, 0::numeric as events, 0::numeric as book from card_weak
      union all
      select user_id, word, 0::numeric, 0::numeric, book from book_weak where word <> ''
      union all
      select user_id, word, 0::numeric, events, book from event_weak where word <> ''
    ) parts
    group by user_id, word
  ),
  weak_json as (
    select
      user_id,
      coalesce(jsonb_agg(jsonb_build_object(
        'word', word,
        'wrong', wrong,
        'events', events,
        'book', book
      ) order by word) filter (
        where greatest(wrong, events) > 0 or book > 0
      ), '[]'::jsonb) as weak
    from weak_rows
    group by user_id
  ),
  mode_label as (
    select
      w.user_id,
      case
        when coalesce(nullif(w.task_direction, ''), nullif(w.payload->>'task_direction', ''), '') in ('recognition', 'meaning')
          or coalesce(w.payload->>'task_direction_detail', '') = 'meaning'
          or coalesce(nullif(w.evidence_kind, ''), nullif(w.payload->>'evidence_kind', ''), '') = 'mc_recognition'
          then '看英选义'
        when coalesce(nullif(w.task_direction, ''), nullif(w.payload->>'task_direction', ''), '') = 'spelling'
          or coalesce(w.payload->>'task_direction_detail', '') = 'spelling'
          or coalesce(nullif(w.evidence_kind, ''), nullif(w.payload->>'evidence_kind', ''), '') = 'typed_spelling'
          then '拼写'
        when coalesce(nullif(w.task_direction, ''), nullif(w.payload->>'task_direction', ''), '') = 'cloze'
          or coalesce(w.payload->>'task_direction_detail', '') = 'cloze'
          or coalesce(nullif(w.evidence_kind, ''), nullif(w.payload->>'evidence_kind', ''), '') = 'cloze'
          then '完形'
        when coalesce(nullif(w.task_direction, ''), nullif(w.payload->>'task_direction', ''), '') in ('production', 'form')
          or coalesce(w.payload->>'task_direction_detail', '') = 'form'
          or coalesce(nullif(w.evidence_kind, ''), nullif(w.payload->>'evidence_kind', ''), '') = 'mc_production'
          then '看义产出'
        when coalesce(nullif(w.task_direction, ''), nullif(w.payload->>'task_direction', ''), '') in ('collocation', 'related', 'related_item', 'phrase')
          or coalesce(w.payload->>'task_direction_detail', '') in ('collocation', 'phrase')
          then '搭配'
        when coalesce(nullif(w.task_direction, ''), nullif(w.payload->>'task_direction', ''), '') = 'polysemy'
          or coalesce(nullif(w.evidence_kind, ''), nullif(w.payload->>'evidence_kind', ''), '') = 'mc_polysemy'
          then '一词多义'
        when coalesce(nullif(w.task_direction, ''), nullif(w.payload->>'task_direction', ''), '') <> ''
          then coalesce(nullif(w.task_direction, ''), w.payload->>'task_direction')
        when w.event_type = 'vocab.answer_correct' then '答对'
        when w.event_type = 'vocab.answer_wrong' then '答错'
        when w.event_type = 'vocab.answer_unknown' then '不会'
        when w.event_type = 'vocab.wrong_book_add' then '错词本'
        when w.event_type = 'vocab.notebook_add' then '加入笔记本'
        when w.event_type = 'vocab.due_review' then '到期信号'
        when w.event_type <> '' then w.event_type
        else '其他'
      end as label
    from window_events w
    where w.event_type not in ('session.start', 'session.end', 'vocab.due_review')
    union all
    select r.user_id, '到期信号'
    from ranked_nonsession r
    where r.event_type = 'vocab.due_review' and r.rn <= 12
  ),
  mode_json as (
    select user_id, jsonb_object_agg(label, n) as modes
    from (
      select user_id, label, count(*)::int as n
      from mode_label
      group by user_id, label
    ) counted
    group by user_id
  ),
  event_counts as (
    select w.user_id, d.idx, count(*)::int as n
    from window_events w
    join days d on d.day = w.local_day
    where w.event_type in (
      'vocab.answer_correct', 'vocab.answer_wrong', 'vocab.answer_unknown', 'vocab.wrong_book_add'
    )
    group by w.user_id, d.idx
  ),
  event_series as (
    select
      u.user_id,
      jsonb_agg(coalesce(c.n, 0) order by d.idx) as event7,
      bool_or(coalesce(c.n, 0) > 0) as practice_active
    from (select distinct user_id from window_events) u
    cross join days d
    left join event_counts c on c.user_id = u.user_id and c.idx = d.idx
    group by u.user_id
  ),
  session_active as (
    select w.user_id, true as active
    from window_events w
    join days d on d.day = w.local_day
    where w.event_type = 'session.end'
    group by w.user_id
  ),
  session_ms as (
    select
      w.user_id,
      coalesce(jsonb_object_agg(w.local_day, w.ms) filter (where w.ms > 0), '{}'::jsonb) as session_end_ms
    from (
      select
        e.user_id,
        e.local_day,
        sum(
          case
            when coalesce((e.payload->>'duration_ms')::numeric, 0) > 0 then (e.payload->>'duration_ms')::numeric
            else coalesce((e.payload->>'duration_sec')::numeric, 0) * 1000
          end
        ) as ms
      from window_events e
      join days d on d.day = e.local_day
      where e.event_type = 'session.end'
      group by e.user_id, e.local_day
    ) w
    group by w.user_id
  ),
  people as (
    select user_id from public.user_progress
    union
    select user_id from window_events
  ),
  directory as (
    select d.user_id, d.masked_email
    from public.teacher_directory() d
  ),
  students as (
    select coalesce(jsonb_agg(row_to_json(s)::jsonb order by s.id), '[]'::jsonb) as rows
    from (
      select
        p.user_id as id,
        coalesce(up.updated_at::text, '') as updated_at,
        coalesce(dir.masked_email, '') as email,
        case
          when jsonb_typeof(up.save->'profile') = 'object' then btrim(coalesce(up.save->'profile'->>'name', ''))
          else ''
        end as name,
        case
          when jsonb_typeof(up.save->'profile') = 'object' then btrim(coalesce(up.save->'profile'->>'cls', ''))
          else ''
        end as cls,
        coalesce(tl.label, '待核对') as track_label,
        coalesce(cr.touched, 0) as touched,
        case when pr.total = 0 and coalesce(cr.touched, 0) > 0 then null else pr.total end as practice_total,
        coalesce(ar.correct, 0) as accuracy_correct,
        coalesce(ar.attempts, 0) as accuracy_attempts,
        coalesce(cr.credit, 0) as credit,
        jsonb_build_array(
          coalesce(cr.b0, 0), coalesce(cr.b1, 0), coalesce(cr.b2, 0), coalesce(cr.b3, 0), coalesce(cr.b4, 0)
        ) as mastery_bins,
        jsonb_build_object(
          'due', coalesce(cr.due_n, 0),
          'overdue', coalesce(cr.overdue_n, 0),
          'learning', coalesce(cr.learning_n, 0),
          'solid', coalesce(cr.solid_n, 0)
        ) as forget,
        coalesce(es.event7, '[0,0,0,0,0,0,0]'::jsonb) as event7,
        (coalesce(es.practice_active, false) or coalesce(sa.active, false)) as event_active,
        coalesce(mj.modes, '{}'::jsonb) as modes,
        coalesce(wj.weak, '[]'::jsonb) as weak,
        coalesce((
          select jsonb_object_agg(d.day, up.save->'daily'->d.day)
          from days d
          where up.save->'daily' ? d.day
        ), '{}'::jsonb) as daily,
        coalesce((
          select jsonb_object_agg(d.day, up.save->'studyDaily'->d.day)
          from days d
          where up.save->'studyDaily' ? d.day
        ), '{}'::jsonb) as study_daily,
        coalesce(sm.session_end_ms, '{}'::jsonb) as session_end_ms
      from people p
      left join public.user_progress up on up.user_id = p.user_id
      left join directory dir on dir.user_id = p.user_id
      left join card_roll cr on cr.user_id = p.user_id
      left join practice_roll pr on pr.user_id = p.user_id
      left join accuracy_roll ar on ar.user_id = p.user_id
      left join track_label tl on tl.user_id = p.user_id
      left join event_series es on es.user_id = p.user_id
      left join session_active sa on sa.user_id = p.user_id
      left join mode_json mj on mj.user_id = p.user_id
      left join weak_json wj on wj.user_id = p.user_id
      left join session_ms sm on sm.user_id = p.user_id
    ) s
  )
  select jsonb_build_object(
    'snapshot_version', 'teacher-board-overview-v1',
    'calculation_version', 'teacher-metrics-2026-11-09.ielts1',
    'practice_total_version', 'recorded-practice-v1',
    'generated_at', (select now_at from bounds),
    'event_since', (select since_at from bounds),
    'tz_offset_minutes', tz_off,
    'days', coalesce((select jsonb_agg(day order by idx) from days), '[]'::jsonb),
    'source_counts', jsonb_build_object(
      'progress', (select count(*) from public.user_progress),
      'cards', (select count(*) from touched_cards),
      'practice_total', (select coalesce(sum(total), 0) from practice_roll),
      'events', (select count(*) from window_events)
    ),
    'students', (select rows from students)
  )
  into body;

  return coalesce(body, jsonb_build_object(
    'snapshot_version', 'teacher-board-overview-v1',
    'calculation_version', 'teacher-metrics-2026-11-09.ielts1',
    'students', '[]'::jsonb,
    'days', '[]'::jsonb
  ));
end;
$$;

comment on function public.teacher_class_board_overview(integer) is
  'Teacher-only class overview for first paint. Small roster and chart facts, not the full snapshot. Requires app_metadata.role=teacher. Students get not_teacher. security invoker.';

revoke all on function public.teacher_class_board_overview(integer) from public;
revoke all on function public.teacher_class_board_overview(integer) from anon;
grant execute on function public.teacher_class_board_overview(integer) to authenticated;

notify pgrst, 'reload schema';
