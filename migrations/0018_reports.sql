-- Reports (#/reports): United accruals per flight per person, who's on each flight booking,
-- cash/points on hotel stays, and each person's status targets.

-- PQP / PQF / award miles each person earns on a flight, as printed in United's receipt
-- ("MileagePlus Accrual Details"). Filled from forwarded receipts.
CREATE TABLE flight_accruals (
  entry_id INTEGER NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
  user_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  pqp      INTEGER NOT NULL DEFAULT 0,
  pqf      INTEGER NOT NULL DEFAULT 0,
  miles    INTEGER,
  PRIMARY KEY (entry_id, user_id)
);

-- Who is on a confirmation #: comma list of user ids, e.g. "1,2". NULL = not set (reports assume everyone).
ALTER TABLE flight_bookings ADD COLUMN who TEXT;

-- Hotel stays: paid in cash or with points (the amount stays in price, e.g. "60,000 points").
ALTER TABLE entries ADD COLUMN paid_with TEXT CHECK (paid_with IN ('cash', 'points'));

-- Status each person is aiming for in a calendar year, e.g. 1K: 54 PQF + 18,000 PQP, or 22,000 PQP alone.
CREATE TABLE status_targets (
  user_id    INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  label      TEXT NOT NULL DEFAULT '1K',
  pqp        INTEGER,  -- PQP needed together with pqf
  pqf        INTEGER,
  pqp_only   INTEGER,  -- PQP needed on its own (no PQF minimum); NULL = no such path
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
