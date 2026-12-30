-- Ridealong step 2: the phone's list of linked agents, and unlinking one.
create function public.list_connections(p_device_id uuid, p_secret text)
returns table (id uuid, client_name text, created_at timestamptz)
language plpgsql security definer set search_path = '' as $$
declare d public.devices := public._device_for(p_device_id, p_secret);
begin
  if d.id is null then raise exception 'unknown device' using errcode = '28000'; end if;
  return query
    select c.id, c.client_name, c.created_at from public.connections c
     where c.device_id = d.id and c.revoked_at is null
     order by c.created_at desc;
end $$;

-- Returns true when a link was cancelled. Step 3 makes cancelled links' tokens stop working.
create function public.revoke_connection(p_device_id uuid, p_secret text, p_connection_id uuid)
returns boolean
language plpgsql security definer set search_path = '' as $$
declare d public.devices := public._device_for(p_device_id, p_secret); n int;
begin
  if d.id is null then raise exception 'unknown device' using errcode = '28000'; end if;
  update public.connections c set revoked_at = now()
   where c.id = p_connection_id and c.device_id = d.id and c.revoked_at is null;
  get diagnostics n = row_count;
  return n > 0;
end $$;

revoke all on function public.list_connections(uuid, text) from public;
revoke all on function public.revoke_connection(uuid, text, uuid) from public;
grant execute on function public.list_connections(uuid, text) to anon, authenticated;
grant execute on function public.revoke_connection(uuid, text, uuid) to anon, authenticated;
