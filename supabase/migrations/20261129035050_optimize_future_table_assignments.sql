set local lock_timeout='3s';

alter table public.reservation_table_move_log drop constraint reservation_table_move_log_reason_check;
alter table public.reservation_table_move_log add constraint reservation_table_move_log_reason_check
 check(reason in ('cancellation','inventory_review','optimization'));

-- Validate a proposed one-booking move or two-booking swap against stored intervals.
create function public.table_move_is_valid(p_one uuid,p_to uuid,p_two uuid default null,p_other_to uuid default null)
returns boolean language sql stable set search_path='' as $$
 with changed as (
  select r.*, case when r.id=p_one then p_to else p_other_to end as proposed_table
  from public.reservations r where r.id=p_one or r.id=p_two
 ), relevant as (
  select r.id,r.starts_at,r.dining_ends_at,r.table_released_at,r.party_size,
   case when r.id=p_one then p_to when r.id=p_two then p_other_to else rt.table_id end as table_id
  from public.reservations r join public.reservation_tables rt on rt.reservation_id=r.id
  where r.status in ('confirmed','seated')
   and r.starts_at<(select max(table_released_at) from changed)
   and r.table_released_at>(select min(starts_at) from changed)
 ), allocations as (
  select r.*,t.code,greatest(0,r.party_size-t.base_capacity) as chairs
  from relevant r join public.restaurant_tables t on t.id=r.table_id
 ), points as (
  select starts_at as at from allocations
  union select dining_ends_at from allocations
 )
 select
  (select count(*) from changed)=case when p_two is null then 1 else 2 end
  and not exists (
   select 1 from changed r left join public.restaurant_tables t on t.id=r.proposed_table
   where r.status<>'confirmed' or r.starts_at<=clock_timestamp()
    or t.id is null or not t.is_active or r.party_size>t.max_capacity
  )
  and not exists (
   select 1 from relevant a join relevant b on a.id<b.id and a.table_id=b.table_id
   where a.starts_at<b.table_released_at and b.starts_at<a.table_released_at
  )
  and not exists (
   select 1 from changed r join public.table_blocks b on b.table_id=r.proposed_table
   where b.released_at is null and b.start_at<r.table_released_at
    and coalesce(b.end_at,'infinity'::timestamptz)>r.starts_at
  )
  and not exists (
   select 1 from points p
   where (select coalesce(sum(chairs),0) from allocations a
    where a.starts_at<=p.at and a.dining_ends_at>p.at)
     >(select extra_chairs_total from public.booking_settings where id=1)
    or (select count(*) from allocations a where a.code in ('A1','A3') and a.chairs>0
     and a.starts_at<=p.at and a.dining_ends_at>p.at)>1
  );
$$;
revoke all on function public.table_move_is_valid(uuid,uuid,uuid,uuid) from public,anon,authenticated,service_role;

-- Extra chairs have priority over spare seats. Each accepted move strictly lowers
-- this integer cost, so equal-quality assignments stay in place and runs terminate.
create function public.optimize_future_tables(p_date date)
returns int language plpgsql security definer set search_path='' as $$
declare proposal record; moved int:=0; did_move boolean; cutoff timestamptz;
begin
 perform public.lock_reservation_inventory();
 cutoff:=clock_timestamp();
 loop
  did_move:=false;
  for proposal in
   with candidates as (
    select r.id,r.party_size,r.starts_at,rt.table_id,t.base_capacity,
     100*greatest(0,r.party_size-t.base_capacity)+greatest(0,t.base_capacity-r.party_size) as cost
    from public.reservations r join public.reservation_tables rt on rt.reservation_id=r.id
    join public.restaurant_tables t on t.id=rt.table_id
    where r.status='confirmed' and r.starts_at>cutoff
     and (r.starts_at at time zone 'Asia/Taipei')::date=p_date
   ), options as (
    select a.id as one_id,t.id as one_to,null::uuid as two_id,null::uuid as two_to,
     100*greatest(0,a.party_size-t.base_capacity)+greatest(0,t.base_capacity-a.party_size)-a.cost as delta
    from candidates a cross join public.restaurant_tables t
    where t.is_active and a.party_size<=t.max_capacity and t.id<>a.table_id
    union all
    select a.id,b.table_id,b.id,a.table_id,
     100*(greatest(0,a.party_size-b.base_capacity)+greatest(0,b.party_size-a.base_capacity))
      +greatest(0,b.base_capacity-a.party_size)+greatest(0,a.base_capacity-b.party_size)-a.cost-b.cost
    from candidates a join candidates b on a.id<b.id and a.table_id<>b.table_id
   )
   select * from options where delta<0
   order by delta, case when two_id is null then 0 else 1 end,one_id,one_to,two_id
  loop
   if not public.table_move_is_valid(proposal.one_id,proposal.one_to,proposal.two_id,proposal.two_to) then continue;end if;
   insert into public.reservation_table_move_log(reservation_id,from_table,to_table,reason)
   select rt.reservation_id,old_table.code,new_table.code,'optimization'
   from public.reservation_tables rt
   join public.restaurant_tables old_table on old_table.id=rt.table_id
   join public.restaurant_tables new_table on new_table.id=
    case when rt.reservation_id=proposal.one_id then proposal.one_to else proposal.two_to end
   where rt.reservation_id=proposal.one_id or rt.reservation_id=proposal.two_id;

   update public.reservation_tables
   set table_id=case when reservation_id=proposal.one_id then proposal.one_to else proposal.two_to end
   where reservation_id=proposal.one_id or reservation_id=proposal.two_id;
   moved:=moved+case when proposal.two_id is null then 1 else 2 end;
   did_move:=true;
   exit;
  end loop;
  exit when not did_move;
 end loop;
 return moved;
end $$;
revoke all on function public.optimize_future_tables(date) from public,anon,authenticated,service_role;

-- Defer until the caller has finished updating both reservation and assignment.
-- This prevents overwriting an intermediate assignment during a customer edit.
create function public.optimize_after_booking_change()
returns trigger language plpgsql set search_path='' as $$
declare dates date[]; d date; r public.reservations%rowtype;
begin
 if tg_table_name='reservation_tables' then
  if tg_op='UPDATE' and old.table_id=new.table_id then return null;end if;
  select * into r from public.reservations where id=new.reservation_id;
  dates:=array[(r.starts_at at time zone 'Asia/Taipei')::date];
 else
  if tg_op='UPDATE' and new.status is not distinct from old.status
   and new.starts_at is not distinct from old.starts_at
   and new.party_size is not distinct from old.party_size
   and new.dining_ends_at is not distinct from old.dining_ends_at
   and new.table_released_at is not distinct from old.table_released_at then return null;end if;
  dates:=array[(new.starts_at at time zone 'Asia/Taipei')::date];
  if tg_op='UPDATE' then dates:=array_append(dates,(old.starts_at at time zone 'Asia/Taipei')::date);end if;
 end if;
 for d in select distinct unnest(dates) loop
  if d>=(clock_timestamp() at time zone 'Asia/Taipei')::date then
   perform public.optimize_future_tables(d);
  end if;
 end loop;
 return null;
end $$;
revoke all on function public.optimize_after_booking_change() from public,anon,authenticated,service_role;

drop trigger rebalance_after_reservation_cancellation on public.reservations;
create constraint trigger optimize_after_booking_change
after insert or update on public.reservations
deferrable initially deferred for each row execute function public.optimize_after_booking_change();
create constraint trigger optimize_after_assignment_change
after insert or update on public.reservation_tables
deferrable initially deferred for each row execute function public.optimize_after_booking_change();
grant execute on function public.table_move_is_valid(uuid,uuid,uuid,uuid),
 public.optimize_future_tables(date) to service_role;
