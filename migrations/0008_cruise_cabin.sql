-- Cruise cabin details. Cruises only; the API clears them when a trip isn't a cruise.
ALTER TABLE trips ADD COLUMN cabin_class TEXT;  -- e.g. Balcony, Concierge Class, Suite
ALTER TABLE trips ADD COLUMN cabin_number TEXT; -- the room / stateroom number, e.g. 8123
