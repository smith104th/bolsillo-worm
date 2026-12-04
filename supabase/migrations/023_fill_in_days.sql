-- Dec 4 (Manu): fill in missed Soil days. wh_daily takes answers for any day back to the day
-- the pocket was dug (it used to refuse anything older than two days). Photos still only within
-- two days. Same signature, so nothing else changes. Re-runnable.

create or replace function public.wh_daily(p_day date, p_answer text default null, p_photo text default null,
                                            p_mime text default null, p_thumb text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  m members; d dailies; mid bigint; part text; fresh boolean := false; is_both boolean := false;
begin
  select * into m from members where user_id = auth.uid();
  if not found then raise exception 'no_hole'; end if;
  -- Answers can fill in any missed day back to the day the pocket was dug (Manu, Dec 4: "no
  -- gaps"); photos stay within two days, they're taken from Today.
  if p_day > current_date + 2
     or p_day < least(current_date - 2, (select (h.created_at - interval '1 day')::date from holes h where h.id = m.hole_id))
     or (p_photo is not null and p_day < current_date - 2) then raise exception 'bad_day'; end if;
  if p_answer is null and p_photo is null then raise exception 'empty'; end if;

  insert into dailies (hole_id, day, slot) values (m.hole_id, p_day, m.slot)
  on conflict (hole_id, day, slot) do nothing;
  select * into d from dailies where hole_id = m.hole_id and day = p_day and slot = m.slot;

  if p_answer is not null and length(trim(p_answer)) > 0 then
    part := 'answer';
    fresh := d.answered_at is null;
    update dailies set answer = left(trim(p_answer), 1000), answered_at = coalesce(answered_at, now())
    where hole_id = m.hole_id and day = p_day and slot = m.slot;
    is_both := (select count(*) from dailies where hole_id = m.hole_id and day = p_day and answered_at is not null) = 2;
  end if;

  if p_photo is not null then
    part := 'photo';
    fresh := d.photographed_at is null;
    if p_photo like 'media:%' then
      mid := wh_media_ref(m, p_photo);
    else
      if length(p_photo) > 2500000 then raise exception 'too_big'; end if;
      insert into media (hole_id, mime, data, slot) values (m.hole_id, coalesce(p_mime, 'image/jpeg'), p_photo, m.slot) returning id into mid;
    end if;
    update dailies set photo = mid, thumb = left(p_thumb, 60000), photographed_at = coalesce(photographed_at, now())
    where hole_id = m.hole_id and day = p_day and slot = m.slot;
    is_both := (select count(*) from dailies where hole_id = m.hole_id and day = p_day and photographed_at is not null) = 2;
  end if;

  if fresh then
    insert into events (hole_id, from_slot, kind, payload)
    values (m.hole_id, m.slot, 'daily', jsonb_build_object('day', p_day, 'part', part, 'both', is_both));
    update members set love = love + 4 where hole_id = m.hole_id and slot = 1 - m.slot;
    perform wh_dig_km(m.hole_id, m.slot, case when is_both then 120 else 50 end);
  end if;
  return jsonb_build_object('part', part, 'both', is_both, 'fresh', fresh);
end $$;

notify pgrst, 'reload schema';
