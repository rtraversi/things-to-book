-- One small picture per trip (a ~240px thumbnail, base64), shown on the trip card.
-- version changes on every save, so the photo URL changes and browsers can cache it forever.
CREATE TABLE trip_photos (
  trip_id    INTEGER PRIMARY KEY REFERENCES trips(id) ON DELETE CASCADE,
  mime       TEXT NOT NULL CHECK (mime IN ('image/jpeg', 'image/png', 'image/webp', 'image/gif')),
  data       TEXT NOT NULL,  -- base64
  credit     TEXT,           -- e.g. "Wikipedia: Sapporo"
  credit_url TEXT,           -- page the picture came from
  version    TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
