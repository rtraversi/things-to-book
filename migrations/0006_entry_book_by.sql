-- Optional deadline for booking an entry that is still to book.
ALTER TABLE entries ADD COLUMN book_by TEXT;
