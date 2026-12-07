-- Weekly price-drop check on flight bookings (src/pricecheck.js, SerpApi Google Flights results).
ALTER TABLE flight_bookings ADD COLUMN travelers INTEGER NOT NULL DEFAULT 2; -- people on this confirmation #; the price paid covers them all
ALTER TABLE flight_bookings ADD COLUMN price_checked_at TEXT;  -- ISO time of the last search
ALTER TABLE flight_bookings ADD COLUMN price_now REAL;         -- total for all travelers at the last check, USD
ALTER TABLE flight_bookings ADD COLUMN price_note TEXT;        -- why it isn't checked, or "not listed" this week
ALTER TABLE flight_bookings ADD COLUMN price_alert TEXT;       -- JSON { paid, now, drop, travelers, cabin, fare_class, typical, raised_at } or NULL
ALTER TABLE flight_bookings ADD COLUMN price_dismissed REAL;   -- price at which a drop was dismissed: only a further $25 drop alerts again
