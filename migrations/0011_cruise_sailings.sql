-- Cruises become a section of the trip, like flights: each sailing is an entry, so a back-to-back
-- (B2B, B2B2B) cruise is one trip with several sailings. Port and cabin move from the trip onto
-- each sailing (rooms can change between legs).
--
--   cruise entries: provider = cruise line, ship, from_place = departs from, to_place = ends in,
--                   start_date / end_date = sail / return dates, pnr = booking #, cabin_class,
--                   cabin_number, price, info = looked-up details (JSON: itinerary, ship notes)

-- items.type gets 'cruise'. SQLite can't change a CHECK, so the table is rebuilt. Dropping items
-- would cascade-delete every entry (ON DELETE CASCADE fires even with deferred checks), so the
-- entries are copied aside first and put back once the new items table is in place.
PRAGMA defer_foreign_keys = true;

CREATE TABLE entries_keep AS SELECT * FROM entries;

CREATE TABLE items_new (
  id          INTEGER PRIMARY KEY,
  trip_id     INTEGER NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
  type        TEXT NOT NULL CHECK (type IN ('cruise', 'airfare', 'hotel', 'rental_car')),
  status      TEXT NOT NULL DEFAULT 'not_booked' CHECK (status IN ('not_booked', 'booked', 'na')),
  is_priority INTEGER NOT NULL DEFAULT 0 CHECK (is_priority IN (0, 1)),
  updated_at  TEXT NOT NULL DEFAULT (datetime('now')),
  updated_by  INTEGER REFERENCES users(id) ON DELETE SET NULL,
  UNIQUE (trip_id, type)
);
INSERT INTO items_new (id, trip_id, type, status, is_priority, updated_at, updated_by)
  SELECT id, trip_id, type, status, is_priority, updated_at, updated_by FROM items;
DROP TABLE items;
ALTER TABLE items_new RENAME TO items;

DELETE FROM entries; -- normally already empty after the cascade
INSERT INTO entries SELECT * FROM entries_keep;
DROP TABLE entries_keep;

ALTER TABLE entries ADD COLUMN ship TEXT;
ALTER TABLE entries ADD COLUMN cabin_class TEXT;
ALTER TABLE entries ADD COLUMN cabin_number TEXT;
ALTER TABLE entries ADD COLUMN info TEXT;

-- Every cruise trip gets a Cruise section holding one sailing built from the trip's own details.
INSERT INTO items (trip_id, type, status)
  SELECT id, 'cruise', 'booked' FROM trips WHERE is_cruise = 1;

INSERT INTO entries (item_id, from_place, start_date, end_date, cabin_class, cabin_number, status, sort_order)
  SELECT i.id, t.departure_port, t.start_date, t.end_date, t.cabin_class, t.cabin_number, 'booked', 1
    FROM trips t JOIN items i ON i.trip_id = t.id AND i.type = 'cruise'
   WHERE t.is_cruise = 1;
