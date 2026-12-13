-- Backfill historical QuizMario answer events from public.learner_events
-- into public.spotlight_revlog for FSRS-5 personalized weight fitting.
--
-- Prerequisites:
--   1. public.spotlight_revlog already exists (run supabase/spotlight_revlog.sql first).
--   2. Run in Supabase SQL Editor (Dashboard -> SQL -> New query).
--
-- Idempotent & safe to re-run:
--   Uses learner_events.event_id as spotlight_revlog.id with ON CONFLICT (id) DO NOTHING.
--   Only imports actual student answers (vocab.answer_correct / answer_wrong / answer_unknown);
--   excludes scheduling/bookmark events (vocab.due_review, vocab.wrong_book_add, etc.).

with raw_answers as (
  select
    le.event_id,
    le.learner_id as user_id,
    coalesce(
      nullif(trim(le.payload->>'canonical_sense_id'), ''),
      nullif(trim(le.payload->>'sense_id'), ''),
      nullif(trim(le.item_id), '')
    ) as sense_id,
    coalesce(
      nullif(trim(le.headword), ''),
      nullif(trim(le.payload->>'word'), ''),
      nullif(trim(le.item_id), '')
    ) as word,
    coalesce(
      nullif(trim(le.payload->>'track'), ''),
      nullif(trim(le.payload->>'exam_track'), '')
    ) as track,
    case
      when le.event_type = 'vocab.answer_correct' then 3::smallint
      else 1::smallint
    end as rating,
    le.created_at as reviewed_at,
    lower(
      coalesce(
        nullif(trim(le.payload->>'canonical_sense_id'), ''),
        nullif(trim(le.payload->>'sense_id'), ''),
        nullif(trim(le.headword), ''),
        nullif(trim(le.payload->>'word'), ''),
        le.event_id::text
      )
    ) as card_key,
    (le.created_at at time zone 'Asia/Shanghai')::date as cn_day
  from public.learner_events le
  where le.source = 'quizmario'
    and le.event_type in (
      'vocab.answer_correct',
      'vocab.answer_wrong',
      'vocab.answer_unknown'
    )
),
sequenced as (
  select
    r.*,
    lag(r.reviewed_at) over (
      partition by r.user_id, r.card_key
      order by r.reviewed_at asc, r.event_id asc
    ) as prev_reviewed_at,
    lag(r.cn_day) over (
      partition by r.user_id, r.card_key
      order by r.reviewed_at asc, r.event_id asc
    ) as prev_cn_day
  from raw_answers r
),
classified as (
  select
    s.event_id as id,
    s.user_id,
    s.sense_id,
    s.word,
    s.track,
    case
      when s.prev_reviewed_at is null then 'new'
      when s.cn_day > s.prev_cn_day then 'review'
      else 'learning'
    end as source,
    s.rating,
    (s.prev_reviewed_at is null or s.cn_day > s.prev_cn_day) as is_first_attempt,
    case
      when s.prev_reviewed_at is null then 0.0
      else greatest(0.0, extract(epoch from (s.reviewed_at - s.prev_reviewed_at)) / 86400.0)
    end as elapsed_days,
    0.0 as scheduled_days,
    case
      when s.prev_reviewed_at is null then 'new'
      when s.cn_day > s.prev_cn_day then 'review'
      else 'learning'
    end as fsrs_state,
    'fsrs-5-backfill' as model_version,
    s.reviewed_at
  from sequenced s
)
insert into public.spotlight_revlog (
  id,
  user_id,
  sense_id,
  word,
  track,
  source,
  rating,
  is_first_attempt,
  elapsed_days,
  scheduled_days,
  fsrs_state,
  model_version,
  reviewed_at
)
select
  c.id,
  c.user_id,
  c.sense_id,
  c.word,
  c.track,
  c.source,
  c.rating,
  c.is_first_attempt,
  c.elapsed_days,
  c.scheduled_days,
  c.fsrs_state,
  c.model_version,
  c.reviewed_at
from classified c
on conflict (id) do nothing;

-- Verification summary: per-student cross-day review counts after backfill
select
  user_id,
  count(*) as total_revlog_rows,
  count(*) filter (where source = 'review') as cross_day_reviews,
  count(distinct (reviewed_at at time zone 'Asia/Shanghai')::date)
    filter (where source = 'review') as review_days,
  (
    count(*) filter (where source = 'review') >= 300
    and count(distinct (reviewed_at at time zone 'Asia/Shanghai')::date)
      filter (where source = 'review') >= 2
  ) as fsrs_eligible
from public.spotlight_revlog
group by user_id
order by cross_day_reviews desc;
