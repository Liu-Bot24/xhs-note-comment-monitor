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

-- Share immutable text and relationships by note, comment and content version.
CREATE TABLE IF NOT EXISTS comments(
  version_id INTEGER PRIMARY KEY, note_id TEXT NOT NULL, comment_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('comment','reply')), root_id TEXT NOT NULL, parent_id TEXT,
  content TEXT NOT NULL, deleted INTEGER NOT NULL, fingerprint TEXT NOT NULL,
  UNIQUE(note_id,comment_id,fingerprint),
  CHECK((kind='comment' AND root_id=comment_id AND parent_id IS NULL) OR
        (kind='reply' AND root_id<>comment_id))
) STRICT;
CREATE TABLE IF NOT EXISTS comment_info(
  info_id INTEGER PRIMARY KEY, version_id INTEGER NOT NULL REFERENCES comments,
  author_id TEXT, author TEXT, details TEXT NOT NULL CHECK(json_valid(details)), digest TEXT NOT NULL,
  UNIQUE(version_id,digest)
) STRICT;
CREATE TABLE IF NOT EXISTS comment_sets(
  set_id INTEGER PRIMARY KEY, note_id TEXT NOT NULL, digest TEXT NOT NULL, UNIQUE(note_id,digest)
) STRICT;
CREATE TABLE IF NOT EXISTS comment_members(
  set_id INTEGER NOT NULL REFERENCES comment_sets, comment_id TEXT NOT NULL, ordinal INTEGER NOT NULL,
  root_id TEXT NOT NULL, info_id INTEGER NOT NULL REFERENCES comment_info,
  PRIMARY KEY(set_id,comment_id), UNIQUE(set_id,ordinal),
  FOREIGN KEY(set_id,root_id) REFERENCES comment_members(set_id,comment_id) DEFERRABLE INITIALLY DEFERRED
) STRICT, WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS capture_sets(
  capture_id INTEGER PRIMARY KEY REFERENCES notes,set_id INTEGER NOT NULL REFERENCES comment_sets
) STRICT;
CREATE INDEX IF NOT EXISTS sets_by_id ON capture_sets(set_id);
CREATE VIEW IF NOT EXISTS capture_comments AS
SELECT s.capture_id,c.comment_id,m.ordinal,c.kind,c.root_id,c.parent_id,i.author_id,i.author,
       c.content,c.deleted,json_set(i.details,'$.text',c.content) AS details,c.fingerprint,c.version_id
FROM capture_sets s JOIN comment_members m USING(set_id)
JOIN comment_info i USING(info_id) JOIN comments c USING(version_id);
CREATE TABLE IF NOT EXISTS image_files(
  sha256 TEXT PRIMARY KEY, mime TEXT NOT NULL, bytes BLOB NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS images(
  image_id INTEGER PRIMARY KEY, capture_id INTEGER NOT NULL REFERENCES notes, comment_id TEXT,
  ordinal INTEGER NOT NULL, url TEXT, width INTEGER, height INTEGER,
  state TEXT NOT NULL, sha256 TEXT REFERENCES image_files, details TEXT NOT NULL CHECK(json_valid(details)),
  CHECK(comment_id IS NULL OR length(comment_id)>0)
) STRICT;
CREATE INDEX IF NOT EXISTS by_owner ON images(capture_id,comment_id,ordinal);
CREATE INDEX IF NOT EXISTS by_image_url ON images(url,comment_id,ordinal);
CREATE INDEX IF NOT EXISTS reusable_image ON images(url) WHERE state='saved' AND sha256 IS NOT NULL;
CREATE TABLE IF NOT EXISTS reused_images(
  capture_id INTEGER NOT NULL REFERENCES notes, image_id INTEGER NOT NULL REFERENCES images,
  PRIMARY KEY(capture_id,image_id)
) STRICT, WITHOUT ROWID;
CREATE VIEW IF NOT EXISTS capture_images AS
  SELECT * FROM images
  UNION ALL
  SELECT i.image_id,r.capture_id,i.comment_id,i.ordinal,i.url,i.width,i.height,i.state,i.sha256,i.details
    FROM reused_images r JOIN images i USING(image_id);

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
  r.content AS root_content,
  (SELECT p.content FROM capture_comments p WHERE p.capture_id=c.capture_id AND p.comment_id=c.parent_id) AS parent_content,
  c.details AS comment_details,
  (SELECT json_group_array(image_id) FROM capture_images a WHERE a.capture_id=n.capture_id AND a.comment_id IS NULL) AS note_images,
  (SELECT json_group_array(image_id) FROM capture_images a WHERE a.capture_id=n.capture_id AND a.comment_id=c.comment_id) AS comment_images
FROM latest n JOIN capture_comments c USING(capture_id)
JOIN capture_comments r ON r.capture_id=c.capture_id AND r.comment_id=c.root_id;

CREATE VIEW IF NOT EXISTS authors AS
SELECT capture_id,author_id,author,'blogger' AS role,NULL AS comment_id FROM notes
UNION ALL SELECT capture_id,author_id,author,kind,comment_id FROM capture_comments;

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
  FOREIGN KEY(capture_id) REFERENCES notes(capture_id)
) STRICT;
CREATE TABLE IF NOT EXISTS reviews(
  review_id INTEGER PRIMARY KEY, plan_id TEXT NOT NULL REFERENCES plans, capture_id INTEGER NOT NULL,
  comment_id TEXT NOT NULL, change TEXT NOT NULL, previous_capture INTEGER,
  created_at TEXT NOT NULL, decision TEXT CHECK(decision IN ('flag','pass','uncertain')),
  reason TEXT, evaluator TEXT, decided_at TEXT,
  FOREIGN KEY(capture_id) REFERENCES notes(capture_id),
  UNIQUE(plan_id,capture_id,comment_id)
) STRICT;
CREATE INDEX IF NOT EXISTS by_decision ON reviews(decision,review_id);
CREATE INDEX IF NOT EXISTS by_plan ON reviews(plan_id,decision);
CREATE TABLE IF NOT EXISTS alerts(
  alert_id INTEGER PRIMARY KEY, review_id INTEGER NOT NULL UNIQUE REFERENCES reviews, created_at TEXT NOT NULL
) STRICT;

-- A comment reference must resolve in the exact capture, not merely in the note.
CREATE TRIGGER IF NOT EXISTS validate_review_comment BEFORE INSERT ON reviews
WHEN NOT EXISTS (SELECT 1 FROM capture_comments WHERE capture_id=NEW.capture_id AND comment_id=NEW.comment_id)
BEGIN SELECT RAISE(ABORT,'missing review comment'); END;
CREATE TRIGGER IF NOT EXISTS validate_seen_comment BEFORE INSERT ON seen
WHEN NOT EXISTS (SELECT 1 FROM capture_comments c JOIN notes n USING(capture_id)
  WHERE c.capture_id=NEW.capture_id AND c.comment_id=NEW.comment_id AND n.note_id=NEW.note_id)
BEGIN SELECT RAISE(ABORT,'missing seen comment'); END;
CREATE TRIGGER IF NOT EXISTS validate_comment_image BEFORE INSERT ON images
WHEN NEW.comment_id IS NOT NULL AND NOT EXISTS
 (SELECT 1 FROM capture_comments WHERE capture_id=NEW.capture_id AND comment_id=NEW.comment_id)
BEGIN SELECT RAISE(ABORT,'missing image comment'); END;
