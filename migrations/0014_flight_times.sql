-- Flight times, filled in by hand or by Find flight (OAG schedule lookup).
-- Airfare entries now also use end_date (arrival date, only when it differs from the departure
-- date) and info (JSON of the last schedule lookup: the baseline for spotting schedule changes).
ALTER TABLE entries ADD COLUMN depart_time TEXT; -- HH:MM, local time at the departure airport
ALTER TABLE entries ADD COLUMN arrive_time TEXT; -- HH:MM, local time at the arrival airport
