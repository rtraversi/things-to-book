-- Schedule-change checker: the last OAG check of each booked upcoming flight, and any change found.
-- One row per flight entry; it goes when the flight is deleted or cancelled.
--   result:        JSON { flight } -- the matching leg from the last check (baseline when the flight
--                  was never looked up with Find flight)
--   alert:         JSON { kind: 'changed' | 'not_found', changes: [{ field, label, was, now }], flight, raised_at } or NULL
--   alert_sig:     fingerprint of the current alert, so the same change isn't emailed twice
--   dismissed_sig: fingerprint of an alert someone dismissed; that exact change won't come back
CREATE TABLE flight_checks (
  entry_id      INTEGER PRIMARY KEY REFERENCES entries(id) ON DELETE CASCADE,
  checked_at    TEXT NOT NULL,   -- ISO time of the last successful check
  result        TEXT,
  alert         TEXT,
  alert_sig     TEXT,
  dismissed_sig TEXT
);
