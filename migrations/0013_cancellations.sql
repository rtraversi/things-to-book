-- Cancelled trips and bookings. Cancelling takes the trip (or one sailing / flight / hotel / car)
-- off the main list and keeps a copy here with the reason, for the Cancelled screen.
--
--   kind:    'trip' for a whole trip, else the section type of the one booking that was cancelled
--   details: JSON snapshot taken at cancel time
--            trip:     { trip: {...trip row}, items: [{ type, status, entries: [...] }] }
--            booking:  { trip: { id, title, start_date, end_date, is_cruise }, entry: {...entry row} }
CREATE TABLE cancellations (
  id                  INTEGER PRIMARY KEY,
  kind                TEXT NOT NULL CHECK (kind IN ('trip', 'cruise', 'airfare', 'hotel', 'rental_car')),
  trip_title          TEXT NOT NULL,
  start_date          TEXT,          -- YYYY-MM-DD, travel dates of what was cancelled
  end_date            TEXT,
  reason              TEXT NOT NULL,
  cancellation_number TEXT,          -- from the airline / cruise line / hotel, if they gave one
  details             TEXT NOT NULL,
  cancelled_at        TEXT NOT NULL DEFAULT (datetime('now')),
  cancelled_by        INTEGER REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX idx_cancellations_at ON cancellations(cancelled_at);
