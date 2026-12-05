# Save server: cloud saves on Cloudflare, free

`server/` is a tiny Cloudflare Worker that stores each player's save so it
survives a reinstall and can move to another device. It uses a Cloudflare D1
database (SQLite). Players are play-money only; there are no passwords.

- **Deploying** is done by Cloudflare itself: the Worker is connected to this
  GitHub repo (Workers Builds), and every push to `main` builds and deploys
  the `server/` folder.
- **GitHub** only runs the server's tests (`.github/workflows/save-server.yml`).
  It needs no secrets.

Until the steps below are done, the game works as before and simply keeps
its save on the device.

## One-time setup

All of this is done in a browser at dash.cloudflare.com.

1. **Cloudflare account.** Already done. The free plan is enough.

2. **workers.dev subdomain.** *Compute (Workers)* → *Workers & Pages*. The
   page shows *Your subdomain*, for example `wilsonwa.workers.dev`. If it asks
   you to pick one, pick any name. The save server's address will be
   `https://craps-out.<your-subdomain>.workers.dev`.

3. **Create the database.** *Storage & databases* → *D1 SQL database* →
   *Create*. Name it `craps-saves`, location *Automatic*, then *Create*.
   On the database's page, copy the **Database ID** (a long id like
   `1a2b3c4d-....`).

   Tell Claude the ID, or put it in `server/wrangler.toml` yourself: change

   ```
   # database_id = "PASTE-THE-D1-DATABASE-ID-HERE"
   ```

   to

   ```
   database_id = "<the Database ID>"
   ```

   (remove the `# ` too) and commit it to `main`. The table inside the
   database is created by the server on its first request; there is nothing
   else to set up in the database.

4. **Check the Worker's build settings.** *Workers & Pages* → your Worker →
   *Settings* → *Build*:

   | Setting | Value |
   |---|---|
   | Git repository | `wilsonwa/craps-out` |
   | Branch | `main` |
   | Root directory | `server` |
   | Build command | *(empty)* |
   | Deploy command | `npx wrangler deploy` |

   Leave the build token and build variables as they are. (Cloudflare
   installs the npm packages by itself, using Node 24.)

   **The Worker's name must match.** The name at the top of the Worker's
   page must be exactly the `name` in `server/wrangler.toml`, which is
   `craps-out`. If your Worker has a different name, tell Claude the name
   (or change that one line), rather than renaming the Worker.

5. **Deploy.** Push anything to `main` (step 3's commit does it), or on the
   Worker → *Deployments* → *View build* → *Retry build*. The build log shows
   `Deployed craps-out` and the URL at the end. It takes about a minute.

6. **Check it.** Open `https://craps-out.<your-subdomain>.workers.dev/v1/players`
   in a browser. You should see `{"error":"method not allowed"}`. That means
   the server is up (it only accepts POST there).

7. **Tell Claude the URL** (`https://craps-out.<your-subdomain>.workers.dev`,
   no trailing slash), or set it yourself in `save-config.js`:

   ```js
   window.CRAPS_SAVE_URL = 'https://craps-out.<your-subdomain>.workers.dev';
   ```

   Commit and push. GitHub Pages serves the new setting; the game starts
   syncing on the next load.

## If the build fails

Open the Worker → *Deployments* → the failed build → *View build* and look at
the last lines.

- **Name mismatch** (the log says the Worker name in the config does not
  match): see step 4. The `name` line in `server/wrangler.toml` must equal the
  dashboard name.
- **Something about D1, "database", or an authentication error**: first
  check the `database_id` line is not commented out and holds the right ID
  (step 3). Without an ID, wrangler tries to create the database itself,
  which the default build token is not allowed to do. If the ID is right and
  it still fails, give the build token D1 access: *Manage account* →
  *Account API Tokens* (or your profile → *API Tokens*), edit the token whose
  name mentions Workers Builds, add **Account → D1 → Edit**, save, and retry
  the build.
- **Something about `ratelimits`**: delete the `[[ratelimits]]` block at the
  end of `server/wrangler.toml`. The server runs without it; it
  only loses the brute-force protection on link codes.
- **No workers.dev URL**: step 2, then *Settings* → *Domains & Routes* →
  make sure *workers.dev* is enabled.

## Free-tier limits and why D1

Cloudflare's Workers Free plan, as of December 2026:

| | Free per day | Each save (PUT) costs |
|---|---|---|
| Worker requests | 100,000 | 1 |
| D1 rows written | 100,000 | about 1 |
| D1 rows read | 5,000,000 | 1 to 2 |
| D1 storage | 5 GB total | a save is at most 64 KB |

Limits reset at 00:00 UTC. Past a limit, requests fail until the reset and
the game keeps its save on the device, syncing again later.

Workers KV was the first idea, but KV's free plan allows only **1,000 writes
a day**. The game saves about 2 seconds after each roll or hand. A craps roll
every 5 to 8 seconds is 450 to 700 saves an hour, so one keen player would
use up KV's whole day in about an hour and a half. D1 allows 100,000 row
writes a day: roughly 150 hours of non-stop play, across all players.

## How it works

- `POST /v1/players` makes a player: a secret 32-character `id` (kept on the
  device) and an 8-character link `code` (shown as `XXXX-XXXX`).
- `PUT /v1/saves/<id>` stores the save with a revision number. If another
  device saved in between, the server answers 409 with its copy, so a phone
  never silently overwrites a newer save from the iPad.
- `POST /v1/link` with a code returns that player's `id`, which is how a
  second device joins. It is limited to 10 tries a minute per IP address.
- Only the game's own addresses (`https://wilsonwa.github.io`, the iPhone
  app, and `localhost` for testing) may call it from a browser.

Anyone with a player's code can load and overwrite that player's play-money
save. That is the whole security model; do not store anything else in it.

## Tests

```
node --test server/test
```

Runs on any Node 18 or newer, without installing anything. GitHub runs the
same tests on every push that touches `server/`.
