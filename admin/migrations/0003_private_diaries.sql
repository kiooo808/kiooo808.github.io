CREATE TABLE private_diaries (
  id TEXT PRIMARY KEY NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  date TEXT NOT NULL,
  tags TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(tags) AND json_type(tags) = 'array'),
  description TEXT NOT NULL DEFAULT '',
  visibility TEXT NOT NULL DEFAULT 'owner' CHECK (visibility IN ('owner', 'invite')),
  archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1)),
  source_key TEXT UNIQUE,
  created TEXT NOT NULL,
  updated TEXT NOT NULL
);
CREATE INDEX private_diaries_date ON private_diaries(archived, date DESC, id);
CREATE INDEX private_diaries_shared ON private_diaries(archived, visibility, date DESC, id);

CREATE TABLE diary_media (
  id TEXT PRIMARY KEY NOT NULL,
  diary_id TEXT NOT NULL,
  name TEXT NOT NULL,
  type TEXT NOT NULL,
  size INTEGER NOT NULL CHECK (size > 0 AND size <= 10485760),
  created TEXT NOT NULL
);
CREATE INDEX diary_media_diary ON diary_media(diary_id);

CREATE TABLE diary_invites (
  id TEXT PRIMARY KEY NOT NULL,
  label TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  token_hint TEXT NOT NULL CHECK (length(token_hint) = 6),
  scope TEXT NOT NULL CHECK (scope IN ('all', 'selected')),
  diary_ids TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(diary_ids) AND json_type(diary_ids) = 'array'),
  max_views INTEGER CHECK (max_views > 0),
  view_count INTEGER NOT NULL DEFAULT 0 CHECK (view_count >= 0),
  expires_at TEXT,
  revoked INTEGER NOT NULL DEFAULT 0 CHECK (revoked IN (0, 1)),
  note TEXT NOT NULL DEFAULT '',
  created TEXT NOT NULL,
  last_used TEXT
);

CREATE TABLE diary_views (
  id TEXT PRIMARY KEY NOT NULL,
  diary_id TEXT,
  diary_title TEXT,
  invite_id TEXT,
  viewer_label TEXT,
  action TEXT NOT NULL CHECK (action IN ('list', 'read', 'denied')),
  ip TEXT,
  country TEXT,
  region TEXT,
  city TEXT,
  user_agent TEXT,
  device TEXT,
  referer TEXT,
  viewed_at TEXT NOT NULL
);
CREATE INDEX diary_views_recent ON diary_views(viewed_at DESC);
CREATE INDEX diary_views_invite ON diary_views(invite_id, viewed_at DESC);
CREATE INDEX diary_views_diary ON diary_views(diary_id, viewed_at DESC);
