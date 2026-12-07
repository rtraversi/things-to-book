-- Payment tracking on sailings: what's still owed and when the final payment is due.
-- (Reservation # uses the existing pnr column, "Booking #"; the price paid uses price.)
ALTER TABLE entries ADD COLUMN amount_owed TEXT; -- free text like price, e.g. "$3,016.86"; "$0.00" = paid in full
ALTER TABLE entries ADD COLUMN payment_due TEXT; -- YYYY-MM-DD, final payment date
