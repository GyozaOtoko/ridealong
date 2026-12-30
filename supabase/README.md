# Ridealong storage (Supabase)

Step 1 of the plan: devices, pairing codes, linked agents and one latest preview per device.

- Migration: `migrations/20261224050000_devices_and_previews.sql`
- Clients never read tables directly (RLS on, no policies, no grants). They call three functions
  with the project's publishable key:
  - `register_device()` → `device_id`, `device_secret` (returned once, stored hashed), `channel_key`
  - `create_pairing_code(p_device_id, p_secret)` → an 8-character code, valid 10 minutes, usable once
  - `get_latest_preview(p_device_id, p_secret, p_since)` → the latest preview, or no row
- A new or changed preview sends a Realtime broadcast `preview` with only `{version}` on the public
  topic `ridealong:<channel_key>`. The phone then fetches the preview with its secret.
- Supabase's linter warns that anon can run these SECURITY DEFINER functions. That is on purpose:
  they are the API, and each checks the device secret itself.

To do later (plan step 5): limit how fast `register_device()` and wrong secrets can be tried.

## Step 2 (20261224051500_linked_agents.sql)
- `list_connections(p_device_id, p_secret)`: this phone's linked agents (not cancelled).
- `revoke_connection(p_device_id, p_secret, p_connection_id)`: unlinks one; returns true if it did. Another phone's secret can't see or unlink it.
