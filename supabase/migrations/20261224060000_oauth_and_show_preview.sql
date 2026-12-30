-- Ridealong steps 3 and 4: the code-only OAuth sign-in for AI agents, and show_preview.
-- The MCP server on Vercel calls these functions with the publishable key, so it holds no
-- Supabase secret. Every function checks a secret itself: a pairing code, an authorization
-- code with its PKCE challenge, or a token. Codes and tokens are stored only as SHA-256 hashes.

create table public.oauth_clients (           -- clients that registered themselves (DCR)
  client_id text primary key,
  client_name text not null,
  redirect_uris text[] not null,
  created_at timestamptz not null default now()
);

alter table public.connections add column client_id text;

create table public.auth_codes (
  code_hash bytea primary key,
  connection_id uuid not null references public.connections(id) on delete cascade,
  client_id text not null,
  redirect_uri text not null,
  code_challenge text not null,
  resource text,
  expires_at timestamptz not null,
  used_at timestamptz
);

create table public.tokens (
  token_hash bytea primary key,
  kind text not null check (kind in ('access', 'refresh')),
  connection_id uuid not null references public.connections(id) on delete cascade,
  client_id text not null,
  family uuid not null,                        -- one family per sign-in; reuse of an old refresh token ends it
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  used_at timestamptz
);
create index tokens_connection_idx on public.tokens(connection_id);
create index tokens_family_idx on public.tokens(family);

create table public.attempts (                -- for rate limits; holds no codes
  id bigserial primary key,
  kind text not null,                          -- 'pairing_fail' | 'register_client' | 'register_device'
  at timestamptz not null default now()
);
create index attempts_kind_at_idx on public.attempts(kind, at);

alter table public.oauth_clients enable row level security;
alter table public.auth_codes enable row level security;
alter table public.tokens enable row level security;
alter table public.attempts enable row level security;
revoke all on public.oauth_clients, public.auth_codes, public.tokens, public.attempts
  from anon, authenticated;
revoke all on sequence public.attempts_id_seq from anon, authenticated;

-- Internal: raise 'too many attempts' when more than p_max of p_kind happened in p_window.
create function public._limit(p_kind text, p_max int, p_window interval)
returns void
language plpgsql security definer set search_path = '' as $$
begin
  delete from public.attempts a where a.at < now() - interval '1 day';
  if (select count(*) from public.attempts a where a.kind = p_kind and a.at > now() - p_window) >= p_max then
    raise exception 'too many attempts' using errcode = '53400';
  end if;
end $$;
revoke all on function public._limit(text, int, interval) from public, anon, authenticated;

create function public._hash(p text) returns bytea
language sql immutable set search_path = '' as $$ select extensions.digest(p, 'sha256') $$;
revoke all on function public._hash(text) from public, anon, authenticated;

create function public._new_secret() returns text
language sql volatile set search_path = '' as $$ select encode(extensions.gen_random_bytes(32), 'hex') $$;
revoke all on function public._new_secret() from public, anon, authenticated;

-- Internal: a new access + refresh token pair for a connection.
create function public._issue_tokens(p_connection_id uuid, p_client_id text, p_family uuid)
returns table (access_token text, refresh_token text, expires_in int)
language plpgsql security definer set search_path = '' as $$
declare a text := public._new_secret(); r text := public._new_secret();
begin
  insert into public.tokens (token_hash, kind, connection_id, client_id, family, expires_at) values
    (public._hash(a), 'access', p_connection_id, p_client_id, p_family, now() + interval '1 hour'),
    (public._hash(r), 'refresh', p_connection_id, p_client_id, p_family, now() + interval '60 days');
  delete from public.tokens t where t.expires_at < now() - interval '1 day';
  return query select a, r, 3600;
end $$;
revoke all on function public._issue_tokens(uuid, text, uuid) from public, anon, authenticated;

-- Dynamic Client Registration. The server checks redirect URIs before calling this.
create function public.oauth_register_client(p_client_name text, p_redirect_uris text[])
returns text
language plpgsql security definer set search_path = '' as $$
declare v_id text := 'rl_' || encode(extensions.gen_random_bytes(16), 'hex'); u text;
begin
  perform public._limit('register_client', 60, interval '1 hour');
  if p_redirect_uris is null or cardinality(p_redirect_uris) = 0 or cardinality(p_redirect_uris) > 10 then
    raise exception 'invalid_redirect_uri' using errcode = '22023';
  end if;
  foreach u in array p_redirect_uris loop
    if not (u ~ '^https://[^/?#@]+(/[^#]*)?$' or u ~ '^http://(localhost|127\.0\.0\.1|\[::1\])(:[0-9]+)?(/[^#]*)?$')
       or char_length(u) > 500 then
      raise exception 'invalid_redirect_uri' using errcode = '22023';
    end if;
  end loop;
  insert into public.attempts (kind) values ('register_client');
  insert into public.oauth_clients (client_id, client_name, redirect_uris)
  values (v_id, left(coalesce(nullif(trim(p_client_name), ''), 'AI agent'), 80), p_redirect_uris);
  return v_id;
end $$;

create function public.oauth_get_client(p_client_id text)
returns table (client_name text, redirect_uris text[])
language sql stable security definer set search_path = '' as $$
  select c.client_name, c.redirect_uris from public.oauth_clients c where c.client_id = p_client_id
$$;

-- The sign-in page: the code from the phone links this agent to that phone.
-- Wrong codes count toward a limit for everyone, so guessing can't get far.
create function public.oauth_link_with_code(p_pairing_code text, p_client_id text, p_client_name text,
                                            p_redirect_uri text, p_code_challenge text, p_resource text)
returns text
language plpgsql security definer set search_path = '' as $$
declare
  v_code text := translate(upper(regexp_replace(coalesce(p_pairing_code, ''), '[\s-]', '', 'g')), 'ILO', '110');
  pc public.pairing_codes;
  v_conn uuid;
  v_auth text := public._new_secret();
begin
  perform public._limit('pairing_fail', 30, interval '10 minutes');
  if p_client_id is null or p_redirect_uri is null or p_code_challenge is null
     or p_code_challenge !~ '^[A-Za-z0-9_-]{43}$' then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  select * into pc from public.pairing_codes c
   where c.code_hash = public._hash(v_code) and c.used_at is null and c.expires_at > now()
   for update;
  if not found then
    insert into public.attempts (kind) values ('pairing_fail');
    return null;                               -- wrong code (no error, so the attempt is kept)
  end if;
  update public.pairing_codes set used_at = now() where code_hash = pc.code_hash;
  insert into public.connections (device_id, client_name, client_id)
  values (pc.device_id, left(coalesce(nullif(trim(p_client_name), ''), 'AI agent'), 80), p_client_id)
  returning id into v_conn;
  insert into public.auth_codes (code_hash, connection_id, client_id, redirect_uri, code_challenge, resource, expires_at)
  values (public._hash(v_auth), v_conn, p_client_id, p_redirect_uri, p_code_challenge, p_resource,
          now() + interval '5 minutes');
  delete from public.auth_codes a where a.expires_at < now() - interval '1 day';
  return v_auth;
end $$;

-- Token endpoint, authorization_code grant. p_challenge is S256(code_verifier), made by the server.
-- Returns no row when the grant is bad (the server answers invalid_grant). Nothing raises, so
-- marking a code used, or ending a stolen sign-in, is never rolled back.
create function public.oauth_exchange_code(p_code text, p_client_id text, p_redirect_uri text,
                                           p_challenge text, p_resource text)
returns table (access_token text, refresh_token text, expires_in int)
language plpgsql security definer set search_path = '' as $$
declare ac public.auth_codes; c public.connections;
begin
  select * into ac from public.auth_codes a where a.code_hash = public._hash(coalesce(p_code, '')) for update;
  if not found then return; end if;
  if ac.used_at is not null then
    -- A code used twice may have been stolen: end everything it gave out.
    delete from public.tokens t where t.connection_id = ac.connection_id;
    return;
  end if;
  update public.auth_codes set used_at = now() where code_hash = ac.code_hash;
  if ac.expires_at <= now() or ac.client_id <> p_client_id or ac.redirect_uri <> p_redirect_uri
     or ac.code_challenge <> p_challenge
     or (ac.resource is not null and p_resource is not null and ac.resource <> p_resource) then
    return;
  end if;
  select * into c from public.connections where id = ac.connection_id;
  if c.revoked_at is not null then return; end if;
  return query select * from public._issue_tokens(ac.connection_id, ac.client_id, gen_random_uuid());
end $$;

-- Token endpoint, refresh_token grant. Each refresh token works once; using an old one again
-- ends that whole sign-in, because it means someone else has a copy. No row means invalid_grant.
create function public.oauth_refresh(p_refresh_token text, p_client_id text)
returns table (access_token text, refresh_token text, expires_in int)
language plpgsql security definer set search_path = '' as $$
declare t public.tokens; c public.connections;
begin
  select * into t from public.tokens x
   where x.token_hash = public._hash(coalesce(p_refresh_token, '')) and x.kind = 'refresh' for update;
  if not found then return; end if;
  if t.used_at is not null then
    delete from public.tokens x where x.family = t.family;
    return;
  end if;
  if t.expires_at <= now() or t.client_id <> p_client_id then return; end if;
  select * into c from public.connections where id = t.connection_id;
  if c.revoked_at is not null then return; end if;
  update public.tokens set used_at = now() where token_hash = t.token_hash;
  delete from public.tokens x where x.family = t.family and x.kind = 'access';
  return query select * from public._issue_tokens(t.connection_id, t.client_id, t.family);
end $$;

-- Internal: the live connection for an access token, or null.
create function public._connection_for(p_access_token text)
returns public.connections
language plpgsql security definer set search_path = '' as $$
declare t public.tokens; c public.connections;
begin
  select * into t from public.tokens x
   where x.token_hash = public._hash(coalesce(p_access_token, '')) and x.kind = 'access' and x.expires_at > now();
  if not found then return null; end if;
  select * into c from public.connections where id = t.connection_id and revoked_at is null;
  if not found then return null; end if;
  return c;
end $$;
revoke all on function public._connection_for(text) from public, anon, authenticated;

-- For the MCP server: is this access token still good?
create function public.oauth_check_access(p_access_token text)
returns boolean
language plpgsql security definer set search_path = '' as $$
begin return (public._connection_for(p_access_token)).id is not null; end $$;

-- show_preview: replaces the phone's latest preview. The server checks types and sizes first;
-- the table's own checks are the backstop.
create function public.push_preview(p_access_token text, p_type text, p_title text, p_mime text,
                                    p_data text, p_html text, p_url text, p_ttl_seconds int default 3600)
returns table (version uuid, expires_at timestamptz)
language plpgsql security definer set search_path = '' as $$
declare c public.connections := public._connection_for(p_access_token); v uuid := gen_random_uuid();
        e timestamptz := now() + make_interval(secs => least(greatest(coalesce(p_ttl_seconds, 3600), 60), 86400));
begin
  if c.id is null then raise exception 'invalid_token' using errcode = '28000'; end if;
  if p_type = 'image' and (p_data is null or char_length(p_data) > 3400000 or p_mime is null) then
    raise exception 'bad image' using errcode = '22023';
  end if;
  if p_type = 'html' and (p_html is null or p_html = '') then raise exception 'bad html' using errcode = '22023'; end if;
  if p_type = 'link' and p_url is null then raise exception 'bad link' using errcode = '22023'; end if;
  insert into public.previews as p (device_id, version, type, title, mime, data, html, url, created_at, expires_at)
  values (c.device_id, v, p_type, left(coalesce(p_title, ''), 120),
          case when p_type = 'image' then p_mime end, case when p_type = 'image' then p_data end,
          case when p_type = 'html' then p_html end, case when p_type = 'link' then p_url end, now(), e)
  on conflict (device_id) do update set
    version = excluded.version, type = excluded.type, title = excluded.title, mime = excluded.mime,
    data = excluded.data, html = excluded.html, url = excluded.url,
    created_at = excluded.created_at, expires_at = excluded.expires_at;
  return query select v, e;
end $$;

-- Unlinking on the phone also ends that agent's tokens at once.
create or replace function public.revoke_connection(p_device_id uuid, p_secret text, p_connection_id uuid)
returns boolean
language plpgsql security definer set search_path = '' as $$
declare d public.devices := public._device_for(p_device_id, p_secret); n int;
begin
  if d.id is null then raise exception 'unknown device' using errcode = '28000'; end if;
  update public.connections c set revoked_at = now()
   where c.id = p_connection_id and c.device_id = d.id and c.revoked_at is null;
  get diagnostics n = row_count;
  delete from public.tokens t where t.connection_id = p_connection_id
     and exists (select 1 from public.connections c where c.id = p_connection_id and c.device_id = d.id);
  return n > 0;
end $$;

-- Step 5: new phones are limited too, so nobody can fill the database.
create or replace function public.register_device()
returns table (device_id uuid, device_secret text, channel_key text)
language plpgsql security definer set search_path = '' as $$
declare
  v_secret text := encode(extensions.gen_random_bytes(32), 'hex');
  v_channel text := encode(extensions.gen_random_bytes(16), 'hex');
  v_id uuid;
begin
  perform public._limit('register_device', 30, interval '1 hour');
  insert into public.attempts (kind) values ('register_device');
  insert into public.devices (secret_hash, channel_key)
  values (extensions.digest(v_secret, 'sha256'), v_channel)
  returning id into v_id;
  return query select v_id, v_secret, v_channel;
end $$;

revoke all on function public.oauth_register_client(text, text[]) from public;
revoke all on function public.oauth_get_client(text) from public;
revoke all on function public.oauth_link_with_code(text, text, text, text, text, text) from public;
revoke all on function public.oauth_exchange_code(text, text, text, text, text) from public;
revoke all on function public.oauth_refresh(text, text) from public;
revoke all on function public.oauth_check_access(text) from public;
revoke all on function public.push_preview(text, text, text, text, text, text, text, int) from public;
grant execute on function public.oauth_register_client(text, text[]) to anon, authenticated;
grant execute on function public.oauth_get_client(text) to anon, authenticated;
grant execute on function public.oauth_link_with_code(text, text, text, text, text, text) to anon, authenticated;
grant execute on function public.oauth_exchange_code(text, text, text, text, text) to anon, authenticated;
grant execute on function public.oauth_refresh(text, text) to anon, authenticated;
grant execute on function public.oauth_check_access(text) to anon, authenticated;
grant execute on function public.push_preview(text, text, text, text, text, text, text, int) to anon, authenticated;
