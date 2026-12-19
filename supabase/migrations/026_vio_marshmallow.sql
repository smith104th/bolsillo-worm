-- Dec 17: Vio swiped "like" on the Marshmallow sofa (Design Tinder card `marshmallow`) by accident.
-- Manu asked for it to be set to Hate (-3), the strongest dislike. Data only, runs once (supabase/migrate.sh
-- records it). It changes nothing and fails the deploy job unless exactly one swipe is updated, so a green
-- job means it worked.
do $$
declare n int;
begin
  update public.design_swipes s set score = -3, updated_at = now()
  from public.members m
  where s.item = 'marshmallow' and m.hole_id = s.hole_id and m.slot = s.slot and m.name ~* '^\s*vio';
  get diagnostics n = row_count;
  if n <> 1 then raise exception 'expected to change one swipe (Vio on marshmallow), would change %', n; end if;
end $$;
