# Ridealong

Ask your AI agent to show you what it made (a logo, a page, a mockup) and see it on
your car's Android Auto screen, **only while you're parked**.

Ridealong is two pieces:

- **The app** (`android/`): on the phone it shows a pairing code, the agents you've
  linked, and the latest preview. On the car screen it shows the latest preview, live.
- **The connector** (`mcp/`): a remote MCP server with one tool, `show_preview`. You add
  it to your AI agent as a custom connector, and its sign-in page asks only for the
  pairing code on your phone. No accounts.

Previews are kept in a free Supabase project (`supabase/`). Each phone sees only its own
previews, and each linked agent can reach only the phone it was linked to.

> **Safety:** the app is labelled as a game, which Android Auto runs only while the car
> is parked (Android 15 and newer), and closes when you drive. Don't change that.
> You keep talking to your agent by voice as usual; Ridealong has no microphone access.

## How it works

```
AI agent ──show_preview (OAuth token)──▶ connector on Vercel ──▶ Supabase ──live update──▶ Ridealong car screen
                                                ▲
            sign-in page asks for the pairing code shown on the phone (once per agent)
```

1. On first launch the app asks for your Supabase address, registers the phone and keeps a device secret, encrypted
   with a key in Android's keystore.
2. **Show a pairing code** gives an 8-character code, valid for 10 minutes, usable once.
3. When you add the connector, your agent opens the sign-in page. Type the code and
   that agent is linked to this phone.
4. `show_preview` replaces the phone's latest preview. The car screen gets a live
   signal and fetches it with the device secret. Previews expire (1 hour by default).
5. **Unlink** on the phone ends that agent's access at once.

## Set up your own copy

Every copy is private: your own database and connector. It should fit in the free plans
for one person. You need a Supabase account, a Vercel account, and a phone with Android 15
or newer for the car screen (the phone screens work from Android 12).

1. **Database:** create a Supabase project, then run the files in `supabase/migrations/`
   in order in its SQL editor. Copy the project URL and the **publishable** key
   (Project Settings > API keys). No secret key is used anywhere.
2. **Connector:** create a Vercel project with root directory `mcp`. Set `BASE_URL` (your
   Vercel address, such as `https://your-name.vercel.app`), `SUPABASE_URL` and
   `SUPABASE_KEY`, as in `mcp/.env.example`, and deploy. Turn off Vercel Authentication
   for the project, or agents can't reach it.
3. **App:** install the [ready-made APK](#install-the-ready-made-app) or
   [build it yourself](#build-the-app-yourself), then enter your project URL and
   publishable key when the app asks.
4. **Car:** turn on developer mode in Android Auto's settings (tap **Version**
   repeatedly), then **Unknown sources** in its developer settings. Look for Ridealong in
   **Customize launcher**. On some phones and Android Auto versions, apps that weren't
   installed by the Play Store may not be listed.
5. **Link an agent:** in Claude on the web, go to Settings > Connectors > Add custom
   connector and enter `https://<your address>/mcp`. When the sign-in page opens, tap **Show
   a pairing code** in the app and type the code. Other agents that support remote MCP
   servers with OAuth sign-in should work the same way.

Then ask your agent something like "show me that logo on Ridealong".

To use another Supabase project later, tap **Change** at the bottom of the app.
The saved URL and key stay hidden until you tap the eye next to them.

## Install the ready-made app

The APK on this repository's [Releases](../../releases) page has no address or key built
in, so it works with any copy you set up above.

1. On your phone, open the latest release and download `app-release.apk`.
2. Open the file. If Android asks, allow your browser or file manager to install apps,
   then tap **Install**.
3. Open Ridealong. On first launch it asks for your Supabase **project URL** and
   **publishable** key. Paste them and tap **Connect**. The app saves them only once it
   reaches your project.
4. Carry on with the **Car** and **Link an agent** steps above, using your own
   connector's address.

To update, install the newer APK from Releases over the old one. Your setup and linked
agents stay.

## Build the app yourself

You need Android Studio. Open a terminal in `android/` and run these two commands. On
macOS or Linux, use `./gradlew`. If Java isn't found, set `JAVA_HOME` to the `jbr` folder
inside Android Studio.

```
.\gradlew setup
.\gradlew assembleRelease
```

The first makes your signing key. Back up `ridealong.jks` and `keystore.properties`: you
need them to update the app later. The app is then at
`android/app/build/outputs/apk/release/app-release.apk`. It has no address built in, so
it's safe to share, and it shows the same setup screen as the ready-made one.

**Optional, for your own phone only:** to skip the setup screen, copy
`ridealong.properties.example` to `ridealong.properties`, fill in your project URL and
publishable key, and run `.\gradlew assemblePersonal`. The app is then at
`android/app/build/outputs/apk/personal/app-personal.apk`. It has your address built in,
so don't share it.

## Security choices

- Pairing codes, device secrets and tokens are stored only as SHA-256 hashes. Every
  table is closed to clients; clients can only call functions that check a secret.
- The sign-in uses OAuth 2.1 with PKCE (S256), short-lived access tokens and refresh
  tokens that change on every use. Reusing an old refresh token or authorization code
  ends that whole sign-in.
- Wrong pairing codes, client registrations and new phones are rate limited.
- The app loads nothing from other sites except what a preview uses: a link, or images and
  fonts. HTML previews can run their own scripts, but in a sealed frame that can't read your
  phone's secret, reach your database or fetch data. The app asks only for internet access.

## Tests

```
cd mcp && npm test                            # connector (Node 20+)
cd android && node --test test/*.test.mjs     # preview viewer
```

## License

MIT
