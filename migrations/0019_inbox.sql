-- Email inbox: receipts forwarded to the app's address (src/inbox.js). Claude reads each one, the app
-- matches it to a trip, fills in what's safe automatically and keeps the rest here for approval.
CREATE TABLE inbox (
  id          INTEGER PRIMARY KEY,
  received_at TEXT NOT NULL DEFAULT (datetime('now')),
  message_id  TEXT,                 -- the email's Message-ID, so a re-forward isn't read twice
  from_addr   TEXT,
  user_id     INTEGER REFERENCES users(id) ON DELETE SET NULL,
  subject     TEXT,
  body        TEXT,                 -- the email as plain text, kept so it can be read again
  status      TEXT NOT NULL DEFAULT 'new'
              CHECK (status IN ('new', 'applied', 'review', 'done', 'ignored', 'failed')),
  kind        TEXT,                 -- flight / hotel / rental_car / cruise / other
  summary     TEXT,                 -- one line for the list
  extracted   TEXT,                 -- JSON: what Claude read from the email
  plan        TEXT,                 -- JSON: the changes, each marked auto/done
  trip_id     INTEGER REFERENCES trips(id) ON DELETE SET NULL,
  note        TEXT,                 -- why it needs a look, or what went wrong
  handled_at  TEXT,
  handled_by  INTEGER REFERENCES users(id) ON DELETE SET NULL
);
CREATE UNIQUE INDEX inbox_message_id ON inbox (message_id) WHERE message_id IS NOT NULL;
CREATE INDEX inbox_status ON inbox (status, received_at);
