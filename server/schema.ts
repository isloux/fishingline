/** Also restored by swap.ts, which has to lift them. */
export const EVENT_TRIGGERS = `
  CREATE TRIGGER events_no_update BEFORE UPDATE ON events BEGIN SELECT RAISE(ABORT, 'events are append-only'); END;
  CREATE TRIGGER events_no_delete BEFORE DELETE ON events BEGIN SELECT RAISE(ABORT, 'events are append-only'); END;
`;

/**
 * Columns mirror the Solidity structs. Finishing places are not stored here either: they
 * are derived from elim_pos and confirmed_count.
 *
 * To change the schema, append a migration. Never edit one that has been released.
 */
export const MIGRATIONS = [
  `
  CREATE TABLE players (
    user_id       TEXT PRIMARY KEY,
    display_name  TEXT NOT NULL,
    registered_at INTEGER NOT NULL,
    active        INTEGER NOT NULL DEFAULT 1,
    password_hash TEXT NOT NULL,
    superuser     INTEGER NOT NULL DEFAULT 0
  ) STRICT;

  CREATE TABLE sessions (
    token_hash TEXT PRIMARY KEY,
    user_id    TEXT NOT NULL REFERENCES players,
    expires_at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX sessions_by_user ON sessions (user_id);

  CREATE TABLE seasons (
    id               INTEGER PRIMARY KEY,
    starts_at        INTEGER NOT NULL,
    ends_at          INTEGER NOT NULL,
    tournament_count INTEGER NOT NULL DEFAULT 0,
    open             INTEGER NOT NULL DEFAULT 1
  ) STRICT;

  CREATE TABLE tournaments (
    id               INTEGER PRIMARY KEY,
    season_id        INTEGER NOT NULL REFERENCES seasons,
    confirmed_count  INTEGER NOT NULL DEFAULT 0,
    eliminated_count INTEGER NOT NULL DEFAULT 0,
    status           INTEGER NOT NULL DEFAULT 0,
    late_reg_open    INTEGER NOT NULL DEFAULT 1,
    director         TEXT NOT NULL REFERENCES players,
    log_root         TEXT NOT NULL,
    order_hash       TEXT NOT NULL,
    results_hash     TEXT NOT NULL
  ) STRICT;

  CREATE TABLE entries (
    tournament_id INTEGER NOT NULL REFERENCES tournaments,
    entry_idx     INTEGER NOT NULL,
    player        TEXT NOT NULL REFERENCES players,
    registered_at INTEGER NOT NULL,
    status        INTEGER NOT NULL,
    elim_pos      INTEGER NOT NULL DEFAULT 0,
    eliminated_by INTEGER NOT NULL,
    PRIMARY KEY (tournament_id, entry_idx)
  ) STRICT, WITHOUT ROWID;
  -- A registered (1) or eliminated (4) entry blocks another: a freezeout has no re-entry.
  CREATE UNIQUE INDEX one_entry_per_player ON entries (tournament_id, player) WHERE status IN (1, 4);

  CREATE TABLE events (
    seq           INTEGER PRIMARY KEY AUTOINCREMENT,
    at            INTEGER NOT NULL,
    name          TEXT NOT NULL,
    tournament_id INTEGER,
    player        TEXT,
    args          TEXT NOT NULL
  ) STRICT;
  CREATE INDEX events_by_tournament ON events (tournament_id, seq);
  CREATE INDEX events_by_player ON events (player, seq);

  -- History is append-only, as it is on chain. This stops mistakes, not a determined
  -- operator, who can drop the triggers.
  ${EVENT_TRIGGERS}
  `,
  // A returning player takes their old entry back, whatever its status.
  `CREATE INDEX entries_by_player ON entries (tournament_id, player);`,
];
