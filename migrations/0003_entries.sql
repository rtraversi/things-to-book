-- Detail entries under each item: flight segments, hotel stays, rental cars. Many per item.
--   airfare:    from_place, to_place, provider = airline, start_date = flight date
--   hotel:      provider = hotel name, start_date = check-in, end_date = check-out, price
--   rental_car: provider = company, start_date = pick-up, end_date = drop-off, price
CREATE TABLE entries (
  id         INTEGER PRIMARY KEY,
  item_id    INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  from_place TEXT,
  to_place   TEXT,
  provider   TEXT,
  start_date TEXT, -- YYYY-MM-DD
  end_date   TEXT, -- YYYY-MM-DD
  price      TEXT, -- free text: "$1,240" or "60,000 points"
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX idx_entries_item ON entries(item_id);
