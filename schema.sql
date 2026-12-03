PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS users (
 id INTEGER PRIMARY KEY,
 name TEXT NOT NULL CHECK(length(name) BETWEEN 2 AND 60),
 email TEXT NOT NULL UNIQUE,
 password_hash TEXT NOT NULL,
 role TEXT NOT NULL DEFAULT 'host' CHECK(role IN ('host','admin'))
);
CREATE TABLE IF NOT EXISTS streams (
 id INTEGER PRIMARY KEY,
 owner_id INTEGER NOT NULL REFERENCES users(id),
 title TEXT NOT NULL CHECK(length(title) BETWEEN 3 AND 100),
 description TEXT NOT NULL CHECK(length(description) <= 500),
 category TEXT NOT NULL CHECK(category IN ('Образование','Технологии','События')),
 status TEXT NOT NULL DEFAULT 'planned' CHECK(status IN ('planned','live','ended')),
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_stream_status ON streams(status, id DESC);
CREATE INDEX IF NOT EXISTS idx_stream_owner ON streams(owner_id);
PRAGMA user_version = 1;
