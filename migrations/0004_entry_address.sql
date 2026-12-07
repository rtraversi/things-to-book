-- Hotel address from Google Places lookup (or typed in), plus the Google place id for map links.
ALTER TABLE entries ADD COLUMN address TEXT;
ALTER TABLE entries ADD COLUMN place_id TEXT;
