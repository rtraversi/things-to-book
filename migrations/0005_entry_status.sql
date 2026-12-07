-- Each flight / hotel / rental car has its own booked state. A section (item) that has entries
-- takes its status from them: any entry still to book -> not_booked, otherwise booked.
ALTER TABLE entries ADD COLUMN status TEXT NOT NULL DEFAULT 'not_booked'
  CHECK (status IN ('not_booked', 'booked'));

-- Existing entries inherit their section's state, so nothing on screen changes today.
UPDATE entries
   SET status = CASE
     WHEN (SELECT i.status FROM items i WHERE i.id = entries.item_id) = 'not_booked' THEN 'not_booked'
     ELSE 'booked'
   END;

-- A section marked N/A that has entries can't stay N/A once its status is derived.
UPDATE items SET status = 'booked'
 WHERE status = 'na' AND EXISTS (SELECT 1 FROM entries e WHERE e.item_id = items.id);
