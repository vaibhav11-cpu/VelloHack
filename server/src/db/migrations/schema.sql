-- SQLite schema for Vinxa Live with WAL mode and FTS5 synchronization

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS meetings (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL DEFAULT 'Untitled Meeting',
    summary TEXT,
    decisions TEXT NOT NULL DEFAULT '[]',
    action_items TEXT NOT NULL DEFAULT '[]',
    status TEXT NOT NULL CHECK(status IN ('recording', 'processing', 'done', 'error')) DEFAULT 'recording',
    duration_ms INTEGER NOT NULL DEFAULT 0,
    is_mock INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS transcript_segments (
    id TEXT PRIMARY KEY,
    meeting_id TEXT NOT NULL,
    speaker TEXT NOT NULL,
    text TEXT NOT NULL,
    start_ms INTEGER NOT NULL,
    end_ms INTEGER NOT NULL,
    source TEXT NOT NULL CHECK(source IN ('mic', 'tab')),
    is_final INTEGER NOT NULL DEFAULT 1,
    is_likely_echo INTEGER NOT NULL DEFAULT 0,
    FOREIGN KEY(meeting_id) REFERENCES meetings(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_segments_meeting ON transcript_segments(meeting_id, start_ms);

CREATE TABLE IF NOT EXISTS highlights (
    id TEXT PRIMARY KEY,
    meeting_id TEXT NOT NULL,
    timestamp_ms INTEGER NOT NULL,
    label TEXT NOT NULL DEFAULT 'Key moment',
    created_at TEXT NOT NULL,
    FOREIGN KEY(meeting_id) REFERENCES meetings(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS share_tokens (
    token TEXT PRIMARY KEY,
    meeting_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    revoked INTEGER NOT NULL DEFAULT 0,
    FOREIGN KEY(meeting_id) REFERENCES meetings(id) ON DELETE CASCADE
);

-- Full Text Search Table (FTS5)
CREATE VIRTUAL TABLE IF NOT EXISTS meetings_fts USING fts5(
    meeting_id UNINDEXED,
    title,
    summary,
    transcript,
    tokenize = 'porter unicode61'
);

-- Triggers to maintain meetings_fts on insert, update, and hard delete
CREATE TRIGGER IF NOT EXISTS meetings_ai AFTER INSERT ON meetings BEGIN
    INSERT INTO meetings_fts(meeting_id, title, summary, transcript)
    VALUES (new.id, new.title, COALESCE(new.summary, ''), '');
END;

CREATE TRIGGER IF NOT EXISTS meetings_au AFTER UPDATE ON meetings BEGIN
    UPDATE meetings_fts
    SET title = new.title,
        summary = COALESCE(new.summary, '')
    WHERE meeting_id = new.id;
END;

CREATE TRIGGER IF NOT EXISTS meetings_ad AFTER DELETE ON meetings BEGIN
    DELETE FROM meetings_fts WHERE meeting_id = old.id;
END;

-- When transcript segments are inserted, update the aggregated transcript in meetings_fts (excluding likely echoes)
CREATE TRIGGER IF NOT EXISTS transcript_ai AFTER INSERT ON transcript_segments BEGIN
    UPDATE meetings_fts
    SET transcript = (
        SELECT COALESCE(group_concat(text, ' '), '')
        FROM transcript_segments
        WHERE meeting_id = new.meeting_id AND is_final = 1 AND is_likely_echo = 0
    )
    WHERE meeting_id = new.meeting_id;
END;

-- When transcript segments are deleted
CREATE TRIGGER IF NOT EXISTS transcript_ad AFTER DELETE ON transcript_segments BEGIN
    UPDATE meetings_fts
    SET transcript = (
        SELECT COALESCE(group_concat(text, ' '), '')
        FROM transcript_segments
        WHERE meeting_id = old.meeting_id AND is_final = 1 AND is_likely_echo = 0
    )
    WHERE meeting_id = old.meeting_id;
END;
