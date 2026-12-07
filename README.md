# Things to Book

A trip planner for frequent travelers. You make a trip, list everything it needs (flights, hotels,
rental cars, cruise sailings), and the app tracks what's booked, what's still to book, and what has
changed since you booked it.

It was built for one household and runs as your own private copy: your own Cloudflare account,
your own database, your own logins. Nobody else, including whoever shared this code with you, can
see your trips.

## What it does

- **Trips with a to-book list.** Each trip has sections for flights, hotels, rental cars and cruise
  sailings, each marked booked, to book, or not needed, with a priority list across all trips.
- **Calendar view** of every trip.
- **Flight details** looked up by flight number (times, airports, aircraft), with confirmation
  numbers, seats, cabin and price paid.
- **Schedule-change alerts.** A daily check compares each upcoming booked flight with the airline's
  current schedule and flags changes for you to accept or dismiss.
- **Price-drop alerts.** A weekly check of cash fares on your booked flights, emailed when the same
  flights get cheaper.
- **Hotel search** by name, filling in the address.
- **Cruise lookup.** Finds a sailing's real itinerary (ports and dates) from the line, ship and date.
- **Forward receipts to import them.** Forward an airline, hotel, car or cruise confirmation to the
  app's email address and it files the booking into the right trip, asking before anything big.
- **Status tracking**, currently built around United (PQP/PQF earned per flight, toward a target).
- **Cancelled list.** Cancelling a trip or one booking keeps a copy with the reason and the
  cancellation number.
- **Phone app.** Install it to your home screen from the browser. It opens full screen and still
  shows your trips with no signal.

Most of these need a key from an outside service. The app works without them: you type the
details in by hand, and each feature you haven't set up says so. You can add them one at a time.

## Setting it up

See **[SETUP.md](SETUP.md)**. It takes about 45 minutes the first time, and needs a computer
(Windows or Mac) and a free Cloudflare account. No server to run or pay for.

## What it's made of

- [Cloudflare Workers](https://developers.cloudflare.com/workers/): the app and its API
  (`src/`), plus the web pages (`public/`, plain HTML/CSS/JavaScript, no build step).
- [Cloudflare D1](https://developers.cloudflare.com/d1/): the database (SQLite). Schema in `migrations/`.
- Optional outside services: Google Places (hotels), Anthropic Claude (cruise lookup, reading
  receipts), OAG (flight schedules), SerpApi (fares), Resend (email).

## License

MIT. See [LICENSE](LICENSE). Use it, change it, share it. No warranty, and no support promised.
