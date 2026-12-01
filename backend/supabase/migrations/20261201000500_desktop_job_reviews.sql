create or replace function public.prepare_review()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
    j public.compute_jobs;
    review_host uuid;
begin
    select * into j from public.compute_jobs where id = new.job_id;
    if not found then
        raise exception 'NOT_REVIEWABLE' using errcode = '42501', detail = 'job not found';
    end if;
    review_host := j.host_id;
    if j.desktop_job then
        select d.owner_id into review_host
        from public.job_specs s
        join public.host_devices d on d.id = s.device_id
        where s.id = j.id;
    end if;
    if review_host is null or review_host = j.owner_id
       or new.reviewer_id not in (j.owner_id, review_host) then
        raise exception 'NOT_REVIEWABLE' using errcode = '42501', detail = 'not a participant';
    end if;
    if j.status <> 'completed' then
        raise exception 'NOT_REVIEWABLE' using errcode = '42501', detail = 'job not completed';
    end if;
    if j.finished_at is null or j.finished_at < now() - interval '14 days' then
        raise exception 'NOT_REVIEWABLE' using errcode = '42501', detail = 'review window closed';
    end if;
    new.reviewer_role := case when new.reviewer_id = j.owner_id then 'renter' else 'host' end;
    new.reviewee_id := case when new.reviewer_id = j.owner_id then review_host else j.owner_id end;
    new.comment := trim(coalesce(new.comment, ''));
    new.created_at := now();
    return new;
end $$;
