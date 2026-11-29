set local lock_timeout='3s';

create or replace function public.booking_walk_in_notice(p_date date)
returns text language sql stable set search_path='' as $$
 select '今日營業時間 ' || string_agg(
  to_char(p_date+(period->>'start')::time,'HH24:MI') || '–' ||
  to_char(p_date+(period->>'end')::time,'HH24:MI'),
  '、' order by (period->>'start')::time
 ) || '。開始營業後，即不開放當日的系統訂位，僅能現場候位。'
 from jsonb_array_elements(public.booking_day_periods(p_date)) as periods(period);
$$;
revoke all on function public.booking_walk_in_notice(date) from public,anon,authenticated;

create function public.booking_display_slot_valid(p_date date,p_clock time,p_party integer)
 RETURNS boolean
 LANGUAGE plpgsql
 VOLATILE
 SET search_path TO 'public'
AS $function$
declare s public.booking_settings%rowtype; segments jsonb;seg jsonb;
        sp public.special_business_hours%rowtype;
        o time;c time;ts timestamptz;cl jsonb;
begin
 select * into s from public.booking_settings where id=1;
 if s.id is null or p_party<1 or p_party>s.max_online_party_size then return false;end if;
 if p_date<(clock_timestamp() at time zone 'Asia/Taipei')::date or p_date>(clock_timestamp() at time zone 'Asia/Taipei')::date+(s.booking_window_days-1) then return false;end if;
 ts:=(p_date::text||' '||p_clock::text)::timestamp at time zone 'Asia/Taipei';
 if cardinality(public.fixed_booking_times(p_date))>0 then
  return public.fixed_booking_end(p_date,p_clock) is not null;
 end if;
 segments:=public.booking_day_periods(p_date);
 select * into sp from public.special_business_hours where business_date=p_date;
 if found and coalesce(jsonb_array_length(sp.closure_periods),0)>0 then
  for cl in select value from jsonb_array_elements(sp.closure_periods) loop
   -- Never let a new dining window cross the partial-closure boundary.
   if p_clock < (cl->>'end')::time and
      p_date+p_clock+make_interval(mins=>s.dining_minutes) > p_date+(cl->>'start')::time then return false;end if;
  end loop;
 end if;
 for seg in select value from jsonb_array_elements(segments) loop
  o:=(seg->>'start')::time;c:=(seg->>'end')::time;
  if p_clock>=o and p_date+p_clock<=p_date+c-make_interval(mins=>s.last_seating_offset_minutes)
   and mod((extract(epoch from (p_clock-o))/60)::int,s.slot_interval_minutes)=0 then return true;end if;
 end loop;
 return false;
end $function$;


revoke all on function public.booking_display_slot_valid(date,time,int) from public,anon,authenticated;

create function public.booking_slot_display(p_date date,p_party_size int,p_token_hash text default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare original public.reservations%rowtype; options jsonb; status jsonb; available text[];
begin
 if p_token_hash is not null then
  select r.* into original from public.customer_booking_sessions s
  join public.reservations r on r.id=s.reservation_id
  where s.token_hash=p_token_hash and s.expires_at>now();
  if not found then raise exception 'session expired';end if;
  if original.status<>'confirmed' or original.starts_at<=clock_timestamp() then raise exception 'not eligible';end if;
 end if;
 select coalesce(jsonb_agg(jsonb_build_object(
  'time',to_char(candidate,'HH24:MI'),
  'full',public.find_table_for_booking(candidate at time zone 'Asia/Taipei',p_party_size,original.id) is null,
  'disabled',not (case when p_token_hash is null then
   public.booking_valid_slot_for_channel(p_date,candidate::time,p_party_size,true)
   else public.customer_valid_edit_slot(p_date,candidate::time,p_party_size) end)
   or public.find_table_for_booking(candidate at time zone 'Asia/Taipei',p_party_size,original.id) is null
 ) order by candidate),'[]'::jsonb) into options
 from public.booking_settings s
 cross join lateral public.booking_slot_candidates(p_date,s.slot_interval_minutes)
 where s.id=1 and public.booking_display_slot_valid(p_date,candidate::time,p_party_size);
 status:=public.booking_day_status(p_date,p_party_size);
 -- Recheck the cutoff after inventory reads so a request crossing opening cannot
 -- return selectable same-day times.
 if public.booking_day_cutoff_reached(p_date,clock_timestamp()) then
  status:=jsonb_build_object('state','walk_in','notice',public.booking_walk_in_notice(p_date));
  select coalesce(jsonb_agg(value||jsonb_build_object('disabled',true)),'[]'::jsonb)
  into options from jsonb_array_elements(options);
 end if;
 select coalesce(array_agg(value->>'time'),'{}'::text[]) into available
 from jsonb_array_elements(options) where not (value->>'disabled')::boolean;
 return status||jsonb_build_object('slots',available,'slotOptions',options);
end $$;
revoke all on function public.booking_slot_display(date,int,text) from public,anon,authenticated;
grant execute on function public.booking_slot_display(date,int,text) to service_role;
