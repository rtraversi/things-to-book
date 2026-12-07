-- Booking-level details for flights. Flights in a trip's Airfare section that share a confirmation #
-- (pnr) are one booking: a one-way with connections, or a multi-city ticket. Used for the planned
-- weekly price-drop check, which only looks at cash bookings that weren't upgraded with PlusPoints.
CREATE TABLE flight_bookings (
  id          INTEGER PRIMARY KEY,
  item_id     INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  pnr         TEXT NOT NULL,     -- the shared confirmation #, in capitals
  paid_with   TEXT CHECK (paid_with IN ('cash', 'points')),
  price_paid  TEXT,              -- free text: "$612.40", or "35,000 miles + $5.60" for points
  cabin       TEXT CHECK (cabin IN ('economy', 'premium_economy', 'front')), -- cabin bought; 'front' = First / Business
  fare_class  TEXT,              -- booking code as bought, e.g. D
  plus_points INTEGER NOT NULL DEFAULT 0 CHECK (plus_points IN (0, 1)), -- upgraded with PlusPoints: skip price checks
  updated_at  TEXT NOT NULL DEFAULT (datetime('now')),
  updated_by  INTEGER REFERENCES users(id) ON DELETE SET NULL,
  UNIQUE (item_id, pnr)
);
