-- Synthetic eval case: SQLite, with the copy-and-rename rebuild SQLite needs to change a column.
PRAGMA foreign_keys = OFF;
CREATE TABLE notes_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  body TEXT NOT NULL,
  pinned INTEGER NOT NULL DEFAULT 0
);
INSERT INTO notes_new (id, body) SELECT id, body FROM notes;
DROP TABLE notes;
ALTER TABLE notes_new RENAME TO notes;
CREATE INDEX notes_pinned_idx ON notes (pinned);
PRAGMA foreign_keys = ON;
