-- Core schema for the Things to Book app.

CREATE TABLE users (
  id            INTEGER PRIMARY KEY,
  email         TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name          TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

-- id is the SHA-256 (hex) of the session token; the raw token only lives in the cookie.
CREATE TABLE sessions (
  id         TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL, -- epoch ms
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_sessions_user ON sessions(user_id);

-- Failed login attempts, for simple lockout (10 failures / 15 min per email).
CREATE TABLE login_failures (
  email TEXT NOT NULL COLLATE NOCASE,
  at    INTEGER NOT NULL -- epoch ms
);
CREATE INDEX idx_login_failures_email_at ON login_failures(email, at);

CREATE TABLE trips (
  id         INTEGER PRIMARY KEY,
  title      TEXT NOT NULL,
  start_date TEXT,                       -- YYYY-MM-DD; NULL = undated
  sort_order INTEGER NOT NULL DEFAULT 0, -- tie-breaker, and ordering for undated trips
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_trips_start_date ON trips(start_date);

CREATE TABLE items (
  id          INTEGER PRIMARY KEY,
  trip_id     INTEGER NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
  type        TEXT NOT NULL CHECK (type IN ('airfare', 'hotel', 'rental_car')),
  status      TEXT NOT NULL DEFAULT 'not_booked' CHECK (status IN ('not_booked', 'booked', 'na')),
  is_priority INTEGER NOT NULL DEFAULT 0 CHECK (is_priority IN (0, 1)),
  updated_at  TEXT NOT NULL DEFAULT (datetime('now')),
  updated_by  INTEGER REFERENCES users(id) ON DELETE SET NULL,
  UNIQUE (trip_id, type)
);
