# iPhone app: build and TestFlight from GitHub, no Mac

The same web app is wrapped with [Capacitor](https://capacitorjs.com) and built
on a GitHub-hosted Mac by `.github/workflows/ios.yml` on every push to `main`.

- **Before the steps below are done**, each build stops after compiling for the
  iPhone simulator. That proves the app builds, but nothing is uploaded.
- **Once the seven secrets exist**, each push signs the app and uploads it to
  TestFlight. The TestFlight app on your phone installs it, and updates it
  automatically if you turn that on.

App ID (bundle ID): `com.wilsonwa.crapsout` (from `capacitor.config.json`).
Home-screen name: `Craps` (`appName` in the same file). Change either there.

## One-time setup

All of this is done in a browser plus Git Bash on Windows.

1. **Join the Apple Developer Program** at developer.apple.com ($99/year).
   Approval can take a day or two. Note your **Team ID** under
   *Membership details*.

2. **Register the App ID.** developer.apple.com → *Certificates, IDs &
   Profiles* → *Identifiers* → **+** → *App IDs* → *App*. Description
   `Craps`, Bundle ID *Explicit* `com.wilsonwa.crapsout`. No capabilities needed.

3. **Create the app record.** appstoreconnect.apple.com → *Apps* → **+** →
   *New App*: iOS, a name (it must be unique on the App Store, e.g.
   "Craps Out"), the bundle ID from step 2, any SKU. Set its age rating to 17+
   (simulated gambling) before sending it to outside testers.

4. **Distribution certificate.** In Git Bash, from this folder:

   ```
   bash scripts/ios-signing.sh csr
   ```

   Then developer.apple.com → *Certificates* → **+** → *Apple Distribution* →
   upload `~/ios-signing/dist.certSigningRequest` → download the `.cer`.

   ```
   bash scripts/ios-signing.sh p12 ~/Downloads/distribution.cer
   ```

   This writes `~/ios-signing/IOS_DIST_P12.txt` and
   `~/ios-signing/IOS_DIST_P12_PASSWORD.txt`. Keep `~/ios-signing` private
   and out of the repo.

5. **Provisioning profile.** *Profiles* → **+** → *App Store Connect* → the
   App ID from step 2 → the certificate from step 4 → any name → download.

   ```
   bash scripts/ios-signing.sh b64 ~/Downloads/<profile>.mobileprovision
   ```

6. **App Store Connect API key** (lets the build upload). App Store Connect →
   *Users and Access* → *Integrations* → *App Store Connect API* → **+**,
   access *App Manager*. Note the **Key ID** and the **Issuer ID** shown above
   the list. Download the `.p8` (Apple only lets you do this once).

   ```
   bash scripts/ios-signing.sh b64 ~/Downloads/AuthKey_XXXXXXXXXX.p8
   ```

7. **Add the secrets on GitHub.** github.com/wilsonwa/craps-out → *Settings* →
   *Secrets and variables* → *Actions* → *New repository secret*:

   | Secret | Value |
   |---|---|
   | `APPLE_TEAM_ID` | Team ID from step 1 |
   | `IOS_DIST_P12` | contents of `~/ios-signing/IOS_DIST_P12.txt` |
   | `IOS_DIST_P12_PASSWORD` | contents of `~/ios-signing/IOS_DIST_P12_PASSWORD.txt` |
   | `IOS_PROFILE` | contents of `~/ios-signing/<profile>.mobileprovision.b64.txt` |
   | `ASC_KEY_ID` | Key ID from step 6 |
   | `ASC_ISSUER_ID` | Issuer ID from step 6 |
   | `ASC_KEY_P8` | contents of `~/ios-signing/AuthKey_….p8.b64.txt` |

8. **Run it.** Push anything, or GitHub → *Actions* → *iOS app* → *Run
   workflow*. When it finishes (about 10 minutes), the build appears in App
   Store Connect → *TestFlight* after Apple processes it. Add yourself as an
   internal tester and install it with the TestFlight app.

## Later

- **Yearly:** the distribution certificate and profile expire after a year.
  Repeat steps 4, 5 and 7. Delete `~/ios-signing/dist.key` first, or the
  script will refuse to overwrite it.
- **Version:** the version shown in TestFlight comes from `version` in
  `package.json`. The build number goes up by itself on every run.
- **Icon:** `resources/icon-1024.png`, drawn by `scripts/make-icons.py`.
