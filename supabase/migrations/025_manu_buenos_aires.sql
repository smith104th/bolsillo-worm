-- Dec 8 (Manu asked): Manu is back in Buenos Aires after Medellín. His place (city, sky, time,
-- weather, distance) goes back to Buenos Aires. Only the pocket he shares with Vio (there are
-- other test pockets). Fails the deploy job unless exactly one row changes.
do $$
declare n int;
begin
  update public.members m
     set place = jsonb_build_object(
           'city', 'Buenos Aires', 'country', 'Argentina', 'region', 'Buenos Aires F.D.',
           'lat', -34.613, 'lon', -58.377, 'tz', 'America/Argentina/Buenos_Aires')
   where m.name !~* '^\s*vio'
     and m.hole_id in (select v.hole_id from public.members v where v.name ~* '^\s*vio');
  get diagnostics n = row_count;
  if n <> 1 then raise exception 'expected to move one member (Manu) to Buenos Aires, would change %', n; end if;
end $$;
