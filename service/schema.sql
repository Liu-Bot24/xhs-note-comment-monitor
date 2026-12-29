PRAGMA foreign_keys=ON;
PRAGMA busy_timeout=3000;
PRAGMA journal_mode=WAL;

CREATE TABLE IF NOT EXISTS tasks(
  task_id TEXT PRIMARY KEY, created_at TEXT NOT NULL, source TEXT NOT NULL,
  save_images INTEGER NOT NULL, duplicates INTEGER NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS projects(
  project_id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL
) STRICT;
INSERT OR IGNORE INTO projects VALUES('default','未分组',strftime('%Y-%m-%dT%H:%M:%fZ','now'));
CREATE TABLE IF NOT EXISTS project_tasks(
  task_id TEXT PRIMARY KEY REFERENCES tasks, project_id TEXT NOT NULL REFERENCES projects
) STRICT;
CREATE INDEX IF NOT EXISTS by_project ON project_tasks(project_id,task_id);
INSERT OR IGNORE INTO project_tasks SELECT task_id,'default' FROM tasks;

CREATE TABLE IF NOT EXISTS items(
  item_id INTEGER PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks, ordinal INTEGER NOT NULL,
  share_url TEXT NOT NULL, expected_id TEXT, state TEXT NOT NULL, reason TEXT,
  attempts INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL,
  UNIQUE(task_id,ordinal)
) STRICT;
CREATE INDEX IF NOT EXISTS queue ON items(state,item_id);
CREATE TABLE IF NOT EXISTS request_log(
  request_id INTEGER PRIMARY KEY, item_id INTEGER NOT NULL REFERENCES items,
  at TEXT NOT NULL, metrics TEXT NOT NULL CHECK(json_valid(metrics))
) STRICT;
CREATE INDEX IF NOT EXISTS request_item ON request_log(item_id,request_id);

-- Each result with note content is immutable, even a partial attempt before a new login.
CREATE TABLE IF NOT EXISTS notes(
  capture_id INTEGER PRIMARY KEY, item_id INTEGER NOT NULL REFERENCES items,
  note_id TEXT NOT NULL, published_url TEXT NOT NULL, captured_at TEXT NOT NULL,
  status TEXT NOT NULL, reason TEXT, author_id TEXT, author TEXT, title TEXT NOT NULL,
  body TEXT NOT NULL, reported_count TEXT, root_count INTEGER NOT NULL, reply_count INTEGER NOT NULL,
  details TEXT NOT NULL CHECK(json_valid(details))
) STRICT;
CREATE INDEX IF NOT EXISTS by_note ON notes(note_id,captured_at);
CREATE INDEX IF NOT EXISTS by_item ON notes(item_id,capture_id);

CREATE TABLE IF NOT EXISTS comments(
  capture_id INTEGER NOT NULL REFERENCES notes, comment_id TEXT NOT NULL, ordinal INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('comment','reply')), root_id TEXT NOT NULL, parent_id TEXT,
  author_id TEXT, author TEXT, content TEXT NOT NULL, deleted INTEGER NOT NULL,
  details TEXT NOT NULL CHECK(json_valid(details)),
  PRIMARY KEY(capture_id,comment_id),
  FOREIGN KEY(capture_id,root_id) REFERENCES comments(capture_id,comment_id),
  CHECK((kind='comment' AND root_id=comment_id AND parent_id IS NULL) OR
        (kind='reply' AND root_id<>comment_id))
) STRICT;
CREATE INDEX IF NOT EXISTS by_root ON comments(capture_id,root_id);
CREATE INDEX IF NOT EXISTS by_parent ON comments(capture_id,parent_id);

CREATE TABLE IF NOT EXISTS image_files(
  sha256 TEXT PRIMARY KEY, mime TEXT NOT NULL, bytes BLOB NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS images(
  image_id INTEGER PRIMARY KEY, capture_id INTEGER NOT NULL REFERENCES notes, comment_id TEXT,
  ordinal INTEGER NOT NULL, url TEXT, width INTEGER, height INTEGER,
  state TEXT NOT NULL, sha256 TEXT REFERENCES image_files, details TEXT NOT NULL CHECK(json_valid(details)),
  FOREIGN KEY(capture_id,comment_id) REFERENCES comments(capture_id,comment_id)
) STRICT;
CREATE INDEX IF NOT EXISTS by_owner ON images(capture_id,comment_id,ordinal);
CREATE INDEX IF NOT EXISTS reusable_image ON images(url) WHERE state='saved' AND sha256 IS NOT NULL;

CREATE TABLE IF NOT EXISTS events(
  event_id INTEGER PRIMARY KEY, at TEXT NOT NULL, type TEXT NOT NULL, task_id TEXT REFERENCES tasks
) STRICT;
CREATE TABLE IF NOT EXISTS writes(
  task_id TEXT PRIMARY KEY REFERENCES tasks, state TEXT NOT NULL, url TEXT, updated_at TEXT NOT NULL,
  reason TEXT, cells INTEGER NOT NULL DEFAULT 0
) STRICT;

CREATE VIEW IF NOT EXISTS latest AS
SELECT n.*,i.task_id,i.share_url,i.ordinal FROM items i JOIN notes n ON n.capture_id=(
  SELECT max(capture_id) FROM notes WHERE item_id=i.item_id
);

-- A shared note has one capture and as many project memberships as necessary.
CREATE TABLE IF NOT EXISTS run_item_projects(
  item_id INTEGER NOT NULL REFERENCES items, project_id TEXT NOT NULL REFERENCES projects,
  PRIMARY KEY(item_id,project_id)
) STRICT;
CREATE VIEW IF NOT EXISTS item_projects AS
SELECT item_id,project_id FROM run_item_projects
UNION ALL
SELECT i.item_id,p.project_id FROM items i JOIN project_tasks p USING(task_id)
WHERE NOT EXISTS(SELECT 1 FROM run_item_projects r WHERE r.item_id=i.item_id);

DROP VIEW IF EXISTS ai_comments;
CREATE VIEW ai_comments AS
SELECT (SELECT project_id FROM item_projects p WHERE p.item_id=n.item_id LIMIT 1) AS project_id,
  (SELECT json_group_array(project_id) FROM item_projects p WHERE p.item_id=n.item_id) AS project_ids,
  n.task_id,n.item_id,n.capture_id,n.note_id,n.published_url,n.share_url,n.captured_at,n.status,
  n.author_id AS blogger_id,n.author AS blogger,n.title,n.body AS note_body,
  c.comment_id,c.kind,c.root_id,c.parent_id,c.author_id,c.author,c.content,c.deleted,
  r.content AS root_content,p.content AS parent_content,c.details AS comment_details,
  (SELECT json_group_array(image_id) FROM images a WHERE a.capture_id=n.capture_id AND a.comment_id IS NULL) AS note_images,
  (SELECT json_group_array(image_id) FROM images a WHERE a.capture_id=n.capture_id AND a.comment_id=c.comment_id) AS comment_images
FROM latest n JOIN comments c USING(capture_id)
JOIN comments r ON r.capture_id=c.capture_id AND r.comment_id=c.root_id
LEFT JOIN comments p ON p.capture_id=c.capture_id AND p.comment_id=c.parent_id;

CREATE VIEW IF NOT EXISTS authors AS
SELECT capture_id,author_id,author,'blogger' AS role,NULL AS comment_id FROM notes
UNION ALL SELECT capture_id,author_id,author,kind,comment_id FROM comments;

CREATE TABLE IF NOT EXISTS plans(
  plan_id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects, prompt TEXT NOT NULL,
  owner TEXT NOT NULL, whole INTEGER NOT NULL, slots TEXT NOT NULL CHECK(json_valid(slots)),
  enabled INTEGER NOT NULL DEFAULT 0, next_at TEXT, created_at TEXT NOT NULL, resume_note TEXT
) STRICT;
CREATE TABLE IF NOT EXISTS plan_projects(
  plan_id TEXT NOT NULL REFERENCES plans, project_id TEXT NOT NULL REFERENCES projects,
  PRIMARY KEY(plan_id,project_id)
) STRICT;
INSERT OR IGNORE INTO plan_projects SELECT plan_id,project_id FROM plans;
CREATE TABLE IF NOT EXISTS reservations(
  slot INTEGER PRIMARY KEY CHECK(slot BETWEEN 0 AND 95), plan_id TEXT NOT NULL REFERENCES plans
) STRICT;
CREATE TABLE IF NOT EXISTS scope(
  plan_id TEXT NOT NULL REFERENCES plans, item_id INTEGER NOT NULL REFERENCES items,
  note_id TEXT NOT NULL, PRIMARY KEY(plan_id,note_id), UNIQUE(plan_id,item_id)
) STRICT;
CREATE TABLE IF NOT EXISTS scope_sources(
  plan_id TEXT NOT NULL REFERENCES plans, item_id INTEGER NOT NULL REFERENCES items,
  PRIMARY KEY(plan_id,item_id)
) STRICT;
INSERT OR IGNORE INTO scope_sources SELECT plan_id,item_id FROM scope;
CREATE TABLE IF NOT EXISTS runs(
  task_id TEXT PRIMARY KEY REFERENCES tasks, plan_id TEXT NOT NULL REFERENCES plans,
  started_at TEXT NOT NULL, deadline TEXT, finished_at TEXT, changes INTEGER
) STRICT;
CREATE UNIQUE INDEX IF NOT EXISTS one_active ON runs(plan_id) WHERE finished_at IS NULL;
CREATE TABLE IF NOT EXISTS seen(
  plan_id TEXT NOT NULL REFERENCES plans, note_id TEXT NOT NULL, comment_id TEXT NOT NULL,
  fingerprint TEXT NOT NULL, capture_id INTEGER NOT NULL, PRIMARY KEY(plan_id,note_id,comment_id),
  FOREIGN KEY(capture_id,comment_id) REFERENCES comments(capture_id,comment_id)
) STRICT;
CREATE TABLE IF NOT EXISTS reviews(
  review_id INTEGER PRIMARY KEY, plan_id TEXT NOT NULL REFERENCES plans, capture_id INTEGER NOT NULL,
  comment_id TEXT NOT NULL, change TEXT NOT NULL, previous_capture INTEGER,
  created_at TEXT NOT NULL, decision TEXT CHECK(decision IN ('flag','pass','uncertain')),
  reason TEXT, evaluator TEXT, decided_at TEXT,
  FOREIGN KEY(capture_id,comment_id) REFERENCES comments(capture_id,comment_id),
  UNIQUE(plan_id,capture_id,comment_id)
) STRICT;
CREATE INDEX IF NOT EXISTS by_decision ON reviews(decision,review_id);
CREATE INDEX IF NOT EXISTS by_plan ON reviews(plan_id,decision);
CREATE TABLE IF NOT EXISTS alerts(
  alert_id INTEGER PRIMARY KEY, review_id INTEGER NOT NULL UNIQUE REFERENCES reviews, created_at TEXT NOT NULL
) STRICT;
