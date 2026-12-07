# Setting up your own copy

This gets Things to Book running as your own private app: on your own Cloudflare account, with
your own database and logins, installed on your phones. Plan on about 45 minutes the first time.

You'll type a handful of commands into a terminal. Copy and paste them as written. On Windows,
use **Command Prompt** or **PowerShell**; on a Mac, use **Terminal**.

## What you need

| | What for | Cost |
|---|---|---|
| A computer (Windows or Mac) | Setting it up and updating it. Not needed day to day. | |
| [Node.js](https://nodejs.org/) (the LTS version) | Runs Cloudflare's setup tool | Free |
| [Git](https://git-scm.com/downloads) (optional) | Downloading the code and getting updates. You can download a ZIP instead. | Free |
| A [Cloudflare](https://dash.cloudflare.com/sign-up) account | Runs the app and holds its database | Free plan is plenty for a household |

**Everything below is optional.** Each one turns on a feature. Without it, you type those details
in by hand and the app says the feature isn't set up. Start with none and add them later (step 9).

| Service | Turns on | Cost (check their site for current plans) |
|---|---|---|
| [Google Places API](https://developers.google.com/maps/documentation/places/web-service) | Hotel search by name, with the address filled in | Pay as you go with a monthly free allowance; needs a billing account |
| [Anthropic (Claude)](https://console.anthropic.com/) | Cruise itinerary lookup; reading forwarded receipts | Pay as you go, prepaid credits |
| [OAG](https://developer.oag.com/) | Flight lookup by flight number; daily schedule-change alerts | Had a free developer tier (about 1,000 calls a month) when this was written |
| [SerpApi](https://serpapi.com/) | Weekly price-drop checks on cash fares | Free plan of 250 searches a month when this was written |
| [Resend](https://resend.com/) | Email alerts (schedule changes, price drops) and replies to forwarded receipts | Free tier covers a household; needs a domain you own |
| Your own domain | Your own web address; the forward-your-receipts inbox; sending email from Resend | About $10–15 a year |

---

## 1. Install Node.js

Download the **LTS** version from [nodejs.org](https://nodejs.org/) and install it with the default
options. To check it worked, open a new terminal and run:

```
node -v
```

You should see a version number (20 or higher).

## 2. Download the code

**With Git:**

```
git clone https://github.com/rtraversi/things-to-book.git
cd things-to-book
```

**Without Git:** on the GitHub page, click **Code → Download ZIP**, unzip it somewhere you'll find
it again (for example your Documents folder), and in the terminal `cd` into that folder.

Every command from here on is run **inside that folder**.

## 3. Install the app's tools and sign in to Cloudflare

```
npm install
npx wrangler login
```

The second command opens your browser. Sign in to Cloudflare and click **Allow**.

## 4. Create the database

```
npx wrangler d1 create travelapp
```

It prints a block of settings that includes a line like:

```
"database_id": "0a1b2c3d-...."
```

Open `wrangler.jsonc` (in the app folder) in any text editor (Notepad is fine) and replace
`PASTE-YOUR-DATABASE-ID-HERE` with that ID. Keep the quotes. Save.

While you have that file open, you can change `"name": "things-to-book"` if you want a different
web address. Use lowercase letters, numbers and dashes only.

Now create the tables:

```
npm run db:migrate:remote
```

Answer **y** if it asks to apply the migrations.

## 5. Put the app online

```
npm run deploy
```

If Cloudflare asks you to choose a **workers.dev subdomain**, pick any name (for example your last
name). That's part of your app's address.

When it finishes it prints your app's address, like
`https://things-to-book.yourname.workers.dev`. Open `wrangler.jsonc` again and put that address in
`APP_URL` (used for the links in alert emails):

```
"APP_URL": "https://things-to-book.yourname.workers.dev",
```

Save, and deploy once more:

```
npm run deploy
```

## 6. Create the logins

One per person (you, your partner...):

```
npm run add-user -- --email you@example.com --name "Alex" --remote
```

It asks for a password (at least 8 characters; nothing shows while you type). Run it again with the
other person's email and name. Running it again for an existing email resets that password.

**Everyone with a login sees every trip.** One copy of the app is one household. If a friend wants
it too, they set up their own copy.

Now open your app's address in a browser and sign in.

## 7. Install it on your phones

Open the app's address on the phone and sign in, then:

- **Android, Chrome** (Pixel and most phones): tap **⋮** (top right) → **Add to home screen** →
  **Install**.
- **Android, Samsung Internet** (Galaxy phones' own browser): tap the **install icon** in the
  address bar if it shows, or **☰** → **Add page to** → **Home screen**.
- **iPhone, Safari**: tap **Share** → **Add to Home Screen**.

It opens full screen like any other app. Trips you've already opened stay viewable with no signal
(on a plane, say). Changes need a connection. Signing out deletes the saved copy from that phone.

## 8. Back up your data (recommended)

Your trips live only in your Cloudflare database. To save a copy to your computer:

```
npx wrangler d1 export travelapp --remote --output backup.sql
```

Do it every so often, or before big changes. Keep `backup.sql` private: it has all your trips.

---

## 9. Optional features

Keys are **secrets**: they go into Cloudflare with `npx wrangler secret put`, never into
`wrangler.jsonc` or anything you share. The command asks you to paste the key. A secret takes
effect right away, with no redeploy.

### Hotel search: Google Places

1. Go to the [Google Cloud console](https://console.cloud.google.com/) and create a project.
2. Add a billing account when asked. Google charges per search past a monthly free allowance; one
   household's hotel searches usually stay small. You can set a budget alert under **Billing**.
3. **APIs & Services → Library**, search for **Places API (New)**, and click **Enable**.
4. **APIs & Services → Credentials → Create credentials → API key.** Edit the key and, under
   **API restrictions**, restrict it to **Places API (New)**.
5. Add it to the app:

   ```
   npx wrangler secret put GOOGLE_PLACES_API_KEY
   ```

### Cruise lookup and reading receipts: Anthropic (Claude)

1. Sign up at [console.anthropic.com](https://console.anthropic.com/), add credits, and set a
   monthly spend limit under **Limits**.
2. **API keys → Create key.**
3. Add it to the app:

   ```
   npx wrangler secret put ANTHROPIC_API_KEY
   ```

The cruise lookup searches the web, so it uses more than a receipt does. The model is set at the top
of `src/cruise.js` and `src/inbox.js` (`const MODEL`). Change it there to a smaller model to
spend less, then run `npm run deploy`.

### Flight lookup and schedule-change alerts: OAG

1. Sign up at [developer.oag.com](https://developer.oag.com/) and subscribe to the flight schedules
   ("Flight Instances") API.
2. Copy your subscription key and add it:

   ```
   npx wrangler secret put OAG_API_KEY
   ```

The daily check looks at booked, upcoming flights that have a flight number: each one weekly, and
daily in its last week. It makes at most 60 calls a day, to stay inside a small plan. Changes show up
on the flight in the app. They're also emailed if you set up Resend.

### Price-drop alerts: SerpApi

1. Sign up at [serpapi.com](https://serpapi.com/) and copy your API key from the dashboard.
2. Add it:

   ```
   npx wrangler secret put SERPAPI_KEY
   ```

Once a week the app checks each cash booking whose flights all have flight numbers, airport codes,
a cabin and the price you paid. It searches Google Flights for the same flights and alerts you when
they're cheaper. That's about 4 searches a month per booking, capped at 20 a day.

### Email alerts: Resend

Resend can only send from a domain you own and have verified with it.

1. Sign up at [resend.com](https://resend.com/), go to **Domains → Add domain**, and add the DNS
   records it shows at wherever your domain is managed. If the domain is on Cloudflare, Resend can
   add them for you.
2. **API keys → Create API key**, with **Sending access** only.
3. Add it:

   ```
   npx wrangler secret put RESEND_API_KEY
   ```

4. In `wrangler.jsonc`, set the sender (any name, at your verified domain):

   ```
   "MAIL_FROM": "Things to Book <alerts@yourdomain.com>",
   ```

   and run `npm run deploy`.

Alerts go to every user's login email.

### Forward receipts to the app: the email inbox

Forward an airline, hotel, rental car or cruise confirmation to the app's address. It reads the
receipt (with Claude), matches it to your trips, fills in what's missing (confirmation number,
seat, price paid...) and puts anything bigger in an **Inbox** screen for you to approve with one tap.

This needs **your own domain on Cloudflare**, plus **Anthropic** (for the reading) and preferably
**Resend** (for the "got it" reply).

1. In the Cloudflare dashboard, open your domain → **Email → Email Routing** and click
   **Enable**. Accept the DNS records it adds.
2. **Routing rules → Create address.** Choose an address (for example `trips@yourdomain.com`), set
   the action to **Send to a Worker**, and pick `things-to-book`.
3. In `wrangler.jsonc`, set:

   ```
   "INBOX_ADDRESS": "trips@yourdomain.com",
   ```

   and run `npm run deploy`. The address now shows in the app.

The app only accepts mail sent **from a user's login email** that passes the sender's anti-spoofing
check (DMARC). To let another address of yours forward too, list it with the user's number. Users
are numbered in the order you created them: the first is 1, the second is 2.

```
"INBOX_SENDERS": "my.other.address@example.com=1, partner.work@example.com=2",
```

### Your own web address

If your domain is on Cloudflare, you can serve the app from it (for example `trips.yourdomain.com`).
In `wrangler.jsonc`, uncomment the `routes` line, put your address in it, and change `APP_URL` to
match:

```
"routes": [{ "pattern": "trips.yourdomain.com", "custom_domain": true }],
"APP_URL": "https://trips.yourdomain.com",
```

Run `npm run deploy`. To keep only the new address, also set `"workers_dev": false`.

---

## Getting updates

With Git:

```
git stash
git pull
git stash pop
npm install
npm run db:migrate:remote
npm run deploy
```

`git stash` and `git stash pop` set your edits to `wrangler.jsonc` aside during the update and put
them back. If you downloaded a ZIP instead, download the new ZIP, copy your `wrangler.jsonc` into it,
and run the last three commands from the new folder.

Back up first (step 8). Database updates are written to keep your trips, but a backup costs nothing.

## Trying changes on your computer first (optional)

```
copy .dev.vars.example .dev.vars        (Mac: cp .dev.vars.example .dev.vars)
npm run db:migrate:local
npm run add-user -- --email you@example.com --name "Alex" --local
npm run dev
```

Then open the address it prints (usually http://localhost:8787). The local copy has its own empty
database, separate from your live one. Put any keys you want to test with in `.dev.vars`; that file
is never uploaded or shared.

## If something goes wrong

- **Windows: "running scripts is disabled on this system"** in PowerShell. Use Command Prompt
  instead, or run `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned` once and answer **Y**.
- **An error about the D1 database or `database_id`**: the `database_id` in `wrangler.jsonc` is
  missing or mistyped (step 4).
- **The sign-in page says the email or password is wrong**: the login was made with `--local`
  instead of `--remote`, or with a different email. Run step 6 again.
- **A feature says it "isn't set up"**: its key is missing. See step 9. You can list the keys the
  live app has with `npx wrangler secret list`.
- **No alert emails**: check `RESEND_API_KEY`, `MAIL_FROM` (it must be on the domain you verified
  in Resend) and `APP_URL`.
- **To see what the app is doing**: `npx wrangler tail` streams the live app's log while you use it.
