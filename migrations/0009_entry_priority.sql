-- Per-entry priority flag: ticked entries that still need booking make up the Priority List.
ALTER TABLE entries ADD COLUMN is_priority INTEGER NOT NULL DEFAULT 0 CHECK (is_priority IN (0, 1));

-- Carry over the old section stars: a starred section's flights/hotels still to book become priorities.
UPDATE entries SET is_priority = 1
 WHERE status = 'not_booked' AND item_id IN (SELECT id FROM items WHERE is_priority = 1);
