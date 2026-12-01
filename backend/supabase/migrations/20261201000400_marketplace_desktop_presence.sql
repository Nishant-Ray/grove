-- Paired listings use the desktop signal. Legacy web-only listings use their dashboard signal.
create function public.marketplace_device_online(p_device uuid, p_browser_seen timestamptz, p_minutes int)
returns boolean language sql stable set search_path = '' as $$
    select coalesce(
        (select i.online and coalesce(i.last_seen > now() - make_interval(mins => p_minutes), false)
         from public.host_installations i where i.device_id = p_device and i.revoked_at is null),
        coalesce(p_browser_seen > now() - make_interval(mins => p_minutes), false)
    );
$$;
revoke execute on function public.marketplace_device_online(uuid,timestamptz,int) from public,anon,authenticated;

create or replace function public.recommend_hosts(p_actor uuid, p_priority text, p_min_vram int,
                                       p_gpu_model text, p_renter_zip text)
returns table (
    device_id uuid, device_name text, host_id uuid, host_name text, gpu_model text, gpu_label text, vram_gb int,
    base_rate_usd_hr numeric, power_kw numeric, usd_per_kwh numeric, green_energy boolean,
    state text, distance_miles numeric, priority_multiplier numeric, host_share numeric,
    floor_margin numeric, reserve_multiplier numeric,
    host_rating numeric, host_reviews int, jobs_completed int, completion_rate numeric
)
language plpgsql stable security definer set search_path = ''
as $$
declare
    renter public.zip3_centroids;
begin
    if not exists (select 1 from public.priority_levels where id = p_priority) then
        raise exception 'UNKNOWN_PRIORITY';
    end if;
    if not exists (select 1 from public.grove_settings) then
        raise exception 'PRICING_UNAVAILABLE';
    end if;
    select * into renter from public.zip3_centroids where zip3 = left(p_renter_zip, 3);
    return query
    with candidates as (
        select d.id, d.name, d.owner_id, g.gpu_model, g.label, v.vram, g.base_rate_usd_hr,
               g.power_kw + s.system_overhead_kw as power_kw,
               coalesce(d.usd_per_kwh_override, st.usd_per_kwh, us.usd_per_kwh) as usd_per_kwh,
               d.green_energy, z.state::text as state,
               case when renter.zip3 is not null and c.zip3 is not null then
                   round((3958.8 * 2 * asin(sqrt(
                       power(sin(radians(c.lat - renter.lat) / 2), 2) +
                       cos(radians(renter.lat)) * cos(radians(c.lat)) *
                       power(sin(radians(c.lng - renter.lng) / 2), 2))))::numeric, 1)
               end as distance,
               p.multiplier, s.host_share, s.floor_margin, s.reserve_multiplier
        from public.host_devices d
        join public.gpu_rates g on g.gpu_model = d.gpu_model and g.active
        cross join public.grove_settings s
        join public.priority_levels p on p.id = p_priority
        cross join lateral (select coalesce(case when (d.specs->>'vram_gb') ~ '^[0-9]{1,6}$'
                                                 then (d.specs->>'vram_gb')::int end, g.vram_gb) as vram) v
        left join public.zip3_ranges z on left(d.zip, 3) between z.zip3_start and z.zip3_end
        left join public.electricity_rates st on st.state = z.state
        left join public.electricity_rates us on us.state = 'US'
        left join public.zip3_centroids c on c.zip3 = left(d.zip, 3)
        where d.availability = 'available'
          and d.owner_id <> p_actor
          and public.marketplace_device_online(d.id, d.last_seen_at, s.heartbeat_minutes)
          and v.vram >= coalesce(p_min_vram, 0)
          and (p_gpu_model is null or d.gpu_model = p_gpu_model)
          and not exists (select 1 from public.compute_jobs j where j.host_device_id = d.id
                          and j.status in ('requested','scheduled','running'))
        order by g.base_rate_usd_hr, d.id
        limit 200
    )
    select c.id, c.name, c.owner_id, coalesce(r.display_name, 'Grove host'), c.gpu_model, c.label, c.vram, c.base_rate_usd_hr,
           c.power_kw, c.usd_per_kwh, c.green_energy, c.state, c.distance, c.multiplier, c.host_share,
           c.floor_margin, c.reserve_multiplier, r.host_rating, r.host_reviews, r.jobs_completed, r.completion_rate
    from candidates c
    join public.reputation((select array_agg(distinct owner_id) from candidates)) r on r.user_id = c.owner_id
    order by c.base_rate_usd_hr, c.id;
end $$;

create or replace function public.create_job(p_actor uuid, p_device_id uuid, p_name text, p_priority text,
                                  p_hours numeric, p_min_vram int, p_code_link text,
                                  p_rate numeric, p_payout numeric, p_reserve_micros bigint)
returns public.compute_jobs
language plpgsql security definer set search_path = ''
as $$
declare
    s public.grove_settings;
    d public.host_devices;
    j public.compute_jobs;
    vram int;
    auto boolean;
begin
    select * into s from public.grove_settings;
    if not found then raise exception 'PRICING_UNAVAILABLE'; end if;
    select * into d from public.host_devices where id = p_device_id for update;
    if not found then raise exception 'DEVICE_NOT_FOUND'; end if;
    if d.owner_id = p_actor then raise exception 'OWN_DEVICE'; end if;
    if d.availability <> 'available' or d.gpu_model is null
       or not public.marketplace_device_online(d.id, d.last_seen_at, s.heartbeat_minutes) then
        raise exception 'DEVICE_UNAVAILABLE';
    end if;
    select coalesce(case when (d.specs->>'vram_gb') ~ '^[0-9]{1,6}$' then (d.specs->>'vram_gb')::int end,
                    g.vram_gb) into vram
    from public.gpu_rates g where g.gpu_model = d.gpu_model;
    if vram < coalesce(p_min_vram, 0) then raise exception 'NOT_ENOUGH_VRAM'; end if;

    auto := coalesce(d.specs->>'acceptance', 'automatic') = 'automatic';
    begin
        insert into public.compute_jobs (
            owner_id, host_id, host_device_id, name, status, gpu_model, priority, est_hours,
            min_vram_gb, code_link, rate_per_hr, host_payout_per_hr, reserve_micros,
            accepted_at, scheduled_at, start_by)
        values (
            p_actor, d.owner_id, d.id, p_name, case when auto then 'scheduled' else 'requested' end,
            d.gpu_model, p_priority, p_hours, p_min_vram, nullif(trim(p_code_link), ''), p_rate,
            p_payout, p_reserve_micros,
            case when auto then now() end, case when auto then now() end,
            now() + case
                when not auto then make_interval(mins => s.request_expiry_minutes)
                when p_priority = 'batch' then make_interval(hours => s.batch_start_hours)
                else make_interval(mins => s.no_show_minutes) end)
        returning * into j;
    exception when unique_violation then
        raise exception 'DEVICE_BUSY';
    end;
    return j;
end $$;
