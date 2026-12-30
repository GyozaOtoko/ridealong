-- Ridealong step 1: devices, pairing codes, linked agents and one latest preview per device.
-- Every table is closed to clients (RLS on, no policies, no grants). Clients only call the
-- SECURITY DEFINER functions below, which check the device secret themselves. Secrets and
-- codes are stored only as SHA-256 hashes.

create table public.devices (
  id uuid primary key default gen_random_uuid(),
  secret_hash bytea not null,
  channel_key text not null unique,          -- realtime topic suffix; only says "something new"
  created_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now()
);

create table public.pairing_codes (
  code_hash bytea primary key,
  device_id uuid not null references public.devices(id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  used_at timestamptz
);
create index pairing_codes_device_idx on public.pairing_codes(device_id);

create table public.connections (           -- "linked agents"; filled in step 3
  id uuid primary key default gen_random_uuid(),
  device_id uuid not null references public.devices(id) on delete cascade,
  client_name text not null default 'AI agent',
  created_at timestamptz not null default now(),
  revoked_at timestamptz
);
create index connections_device_idx on public.connections(device_id);

create table public.previews (              -- one latest preview per device
  device_id uuid primary key references public.devices(id) on delete cascade,
  version uuid not null default gen_random_uuid(),
  type text not null check (type in ('image', 'html', 'link')),
  title text not null default '' check (char_length(title) <= 120),
  mime text check (mime in ('image/png', 'image/jpeg', 'image/webp')),
  data text,                                 -- base64 image
  html text check (char_length(html) <= 1000000),
  url text check (url like 'https://%'),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null
);

alter table public.devices enable row level security;
alter table public.pairing_codes enable row level security;
alter table public.connections enable row level security;
alter table public.previews enable row level security;
revoke all on public.devices, public.pairing_codes, public.connections, public.previews
  from anon, authenticated;

-- Internal: the device for an id + secret, or null. Also marks it as seen.
create function public._device_for(p_device_id uuid, p_secret text)
returns public.devices
language plpgsql security definer set search_path = '' as $$
declare d public.devices;
begin
  if p_device_id is null or p_secret is null or length(p_secret) < 32 then return null; end if;
  select * into d from public.devices
   where id = p_device_id
     and secret_hash = extensions.digest(p_secret, 'sha256');
  if found then
    update public.devices set last_seen_at = now() where id = d.id;
    return d;
  end if;
  return null;
end $$;
revoke all on function public._device_for(uuid, text) from public, anon, authenticated;

-- Called once on first launch. The secret is returned only here and never stored in clear.
create function public.register_device()
returns table (device_id uuid, device_secret text, channel_key text)
language plpgsql security definer set search_path = '' as $$
declare
  v_secret text := encode(extensions.gen_random_bytes(32), 'hex');
  v_channel text := encode(extensions.gen_random_bytes(16), 'hex');
  v_id uuid;
begin
  insert into public.devices (secret_hash, channel_key)
  values (extensions.digest(v_secret, 'sha256'), v_channel)
  returning id into v_id;
  return query select v_id, v_secret, v_channel;
end $$;

-- 8 characters from a 32-symbol set (no I, L, O, U), valid 10 minutes, usable once.
-- Making a new code cancels this device's older unused codes.
create function public.create_pairing_code(p_device_id uuid, p_secret text)
returns table (code text, expires_at timestamptz)
language plpgsql security definer set search_path = '' as $$
declare
  d public.devices := public._device_for(p_device_id, p_secret);
  v_alphabet constant text := '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
  v_bytes bytea := extensions.gen_random_bytes(8);
  v_code text := '';
  v_exp timestamptz := now() + interval '10 minutes';
  i int;
begin
  if d.id is null then raise exception 'unknown device' using errcode = '28000'; end if;
  for i in 0..7 loop
    v_code := v_code || substr(v_alphabet, (get_byte(v_bytes, i) % 32) + 1, 1);
  end loop;
  delete from public.pairing_codes pc where pc.device_id = d.id and pc.used_at is null;
  delete from public.pairing_codes pc where pc.expires_at < now() - interval '1 day';
  insert into public.pairing_codes (code_hash, device_id, expires_at)
  values (extensions.digest(v_code, 'sha256'), d.id, v_exp);
  return query select v_code, v_exp;
end $$;

-- The phone's latest preview, or nothing when there is none, it expired, or `p_since` matches.
create function public.get_latest_preview(p_device_id uuid, p_secret text, p_since uuid default null)
returns table (version uuid, type text, title text, mime text, data text, html text, url text,
               created_at timestamptz, expires_at timestamptz)
language plpgsql security definer set search_path = '' as $$
declare d public.devices := public._device_for(p_device_id, p_secret);
begin
  if d.id is null then raise exception 'unknown device' using errcode = '28000'; end if;
  delete from public.previews p where p.device_id = d.id and p.expires_at <= now();
  return query
    select p.version, p.type, p.title, p.mime, p.data, p.html, p.url, p.created_at, p.expires_at
      from public.previews p
     where p.device_id = d.id
       and (p_since is null or p.version <> p_since);
end $$;

-- Tells the phone that something new is waiting. The message holds only the version,
-- so the preview itself still needs the device secret to read.
create function public._notify_preview()
returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_channel text;
begin
  select channel_key into v_channel from public.devices where id = new.device_id;
  perform realtime.send(jsonb_build_object('version', new.version), 'preview',
                        'ridealong:' || v_channel, false);
  return new;
end $$;
revoke all on function public._notify_preview() from public, anon, authenticated;

create trigger previews_notify after insert or update on public.previews
  for each row execute function public._notify_preview();

revoke all on function public.register_device() from public;
revoke all on function public.create_pairing_code(uuid, text) from public;
revoke all on function public.get_latest_preview(uuid, text, uuid) from public;
grant execute on function public.register_device() to anon, authenticated;
grant execute on function public.create_pairing_code(uuid, text) to anon, authenticated;
grant execute on function public.get_latest_preview(uuid, text, uuid) to anon, authenticated;
