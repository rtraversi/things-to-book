-- End dates for all trips, and cruise details.
ALTER TABLE trips ADD COLUMN end_date TEXT; -- YYYY-MM-DD; required by the API whenever start_date is set
ALTER TABLE trips ADD COLUMN is_cruise INTEGER NOT NULL DEFAULT 0 CHECK (is_cruise IN (0, 1));
ALTER TABLE trips ADD COLUMN departure_port TEXT; -- cruises only
