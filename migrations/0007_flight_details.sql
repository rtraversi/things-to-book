-- Flight details: confirmation code (PNR), flight number, seat. Airfare entries only.
ALTER TABLE entries ADD COLUMN pnr TEXT;
ALTER TABLE entries ADD COLUMN flight_number TEXT;
ALTER TABLE entries ADD COLUMN seat TEXT;
