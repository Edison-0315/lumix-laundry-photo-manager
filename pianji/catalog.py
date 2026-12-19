from pathlib import Path
import sqlite3
import json
import threading
from contextlib import contextmanager
from .domain import uid
from .paths import safe_name

class Catalog:
    def __init__(self,root):
        self.root=Path(root).resolve(); self.root.mkdir(parents=True,exist_ok=True)
        self.meta=self.root/'.片集'; self.meta.mkdir(exist_ok=True)
        self.lock=threading.RLock()
        with self.connect() as db:
            db.executescript('''
            PRAGMA journal_mode=WAL;
            CREATE TABLE IF NOT EXISTS activities(id TEXT PRIMARY KEY,name TEXT UNIQUE NOT NULL,folder TEXT UNIQUE NOT NULL);
            CREATE TABLE IF NOT EXISTS people(id TEXT PRIMARY KEY,activity_id TEXT NOT NULL,name TEXT NOT NULL,folder TEXT NOT NULL,role TEXT,embedding TEXT,UNIQUE(activity_id,name));
            CREATE TABLE IF NOT EXISTS photos(id TEXT PRIMARY KEY,activity_id TEXT NOT NULL,person_id TEXT NOT NULL,stem TEXT NOT NULL,captured_at TEXT,edited INTEGER DEFAULT 0,manual_person INTEGER DEFAULT 0,opened_at TEXT,primary_export_id TEXT,signature TEXT NOT NULL,UNIQUE(activity_id,signature));
            CREATE TABLE IF NOT EXISTS assets(id TEXT PRIMARY KEY,photo_id TEXT NOT NULL,kind TEXT NOT NULL,path TEXT UNIQUE NOT NULL,sha256 TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS operations(id TEXT PRIMARY KEY,kind TEXT NOT NULL,phase TEXT NOT NULL,payload TEXT NOT NULL,error TEXT);
            CREATE TABLE IF NOT EXISTS detached_exports(id TEXT PRIMARY KEY,photo_id TEXT NOT NULL,path TEXT UNIQUE NOT NULL,sha256 TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS import_members(activity_id TEXT NOT NULL,kind TEXT NOT NULL,sha256 TEXT NOT NULL,photo_id TEXT NOT NULL,PRIMARY KEY(activity_id,kind,sha256,photo_id));
            CREATE TABLE IF NOT EXISTS trashed_photos(photo_id TEXT PRIMARY KEY,payload TEXT NOT NULL,deleted_at TEXT DEFAULT CURRENT_TIMESTAMP);
            CREATE TABLE IF NOT EXISTS purges(photo_id TEXT PRIMARY KEY,payload TEXT NOT NULL,error TEXT);
            CREATE TABLE IF NOT EXISTS deleted_activities(activity_id TEXT PRIMARY KEY);
            CREATE TABLE IF NOT EXISTS edit_task(
                singleton INTEGER PRIMARY KEY CHECK(singleton=1),
                id TEXT UNIQUE NOT NULL,
                photo_id TEXT NOT NULL,
                export_dir TEXT NOT NULL,
                started_at REAL NOT NULL,
                state TEXT NOT NULL,
                return_context TEXT NOT NULL,
                seen_files TEXT NOT NULL,
                candidates TEXT NOT NULL,
                error TEXT
            );
            INSERT OR IGNORE INTO import_members SELECT p.activity_id,a.kind,a.sha256,p.id FROM assets a JOIN photos p ON p.id=a.photo_id WHERE a.kind IN ('jpeg','raw');
            ''')
        from .catalog_review import migrate
        migrate(self)
        from .catalog_identities import migrate as migrate_identities
        migrate_identities(self)
        from .catalog_edit_workflow import migrate as migrate_edit_workflow
        migrate_edit_workflow(self)
        from .catalog_export_versions import migrate as migrate_export_versions
        migrate_export_versions(self)
        with self.connect() as db:
            db.executescript("""
                CREATE TABLE IF NOT EXISTS person_notes(person_id TEXT PRIMARY KEY,cos_role TEXT,memo TEXT);
                CREATE TABLE IF NOT EXISTS smart_albums(id TEXT PRIMARY KEY,name TEXT UNIQUE,rules TEXT);
                CREATE TRIGGER IF NOT EXISTS remove_person_notes AFTER DELETE ON people
                BEGIN DELETE FROM person_notes WHERE person_id=OLD.id; END;
            """)

    @contextmanager
    def connect(self):
        with self.lock:
            db=sqlite3.connect(self.meta/'catalog.sqlite3',timeout=30)
            db.row_factory=sqlite3.Row
            try:
                yield db
                db.commit()
            except BaseException:
                db.rollback(); raise
            finally: db.close()

    def rows(self,sql,args=()):
        with self.connect() as db: return [dict(r) for r in db.execute(sql,args)]

    def activity(self,name):
        safe_name(name)
        existing=self.rows('SELECT * FROM activities WHERE name=?',(name,))
        if existing:
            if self.rows('SELECT activity_id FROM deleted_activities WHERE activity_id=?',(existing[0]['id'],)):
                raise ValueError('此活动已移入回收站，请先恢复其中的照片，或使用其他活动名称')
            return existing[0]
        ident=uid()
        with self.connect() as db: db.execute('INSERT INTO activities VALUES(?,?,?)',(ident,name,name))
        self.add_person(ident,'合照','group'); self.add_person(ident,'待分类','unclassified')
        return self.rows('SELECT * FROM activities WHERE id=?',(ident,))[0]

    def activities(self): return self.rows('SELECT * FROM activities WHERE NOT EXISTS(SELECT 1 FROM deleted_activities d WHERE d.activity_id=activities.id) ORDER BY rowid DESC')
    def people(self,activity_id):
        return self.rows('SELECT p.*,n.cos_role,n.memo FROM people p LEFT JOIN person_notes n ON n.person_id=p.id WHERE p.activity_id=? ORDER BY p.rowid',(activity_id,))

    def add_person(self,activity_id,name,role=None,embedding=None):
        safe_name(name)
        ident=uid()
        with self.connect() as db:
            db.execute('INSERT INTO people VALUES(?,?,?,?,?,?)',(ident,activity_id,name,name,role,json.dumps(embedding) if embedding is not None else None))
            if role is None:
                from .catalog_identities import add_person
                add_person(db, ident, name)
        return self.person(ident)

    def person(self,ident):
        rows=self.rows('SELECT * FROM people WHERE id=?',(ident,))
        if not rows: raise ValueError('人物不存在')
        return rows[0]

    def photos(self,activity_id=None,trashed=False):
        sql='SELECT photos.*,COALESCE(r.rating,0) AS rating FROM photos LEFT JOIN photo_reviews r ON r.photo_id=photos.id WHERE '+('' if trashed else 'NOT ')+'EXISTS(SELECT 1 FROM trashed_photos t WHERE t.photo_id=photos.id)'; args=()
        if activity_id: sql+=' AND activity_id=?'; args=(activity_id,)
        rows=self.rows(sql+' ORDER BY captured_at, photos.rowid',args)
        from .catalog_identities import attach_photo_ids
        attach_photo_ids(self,rows)
        indexed={p['id']:p for p in rows}
        for p in rows: p['assets']=[]
        ids=list(indexed)
        for offset in range(0,len(ids),400):
            batch=ids[offset:offset+400]
            marks=','.join('?' for _ in batch)
            for asset in self.rows(f'SELECT * FROM assets WHERE photo_id IN ({marks}) ORDER BY rowid',batch):
                indexed[asset['photo_id']]['assets'].append(asset)
        from .catalog_export_versions import attach_photos
        attach_photos(self,rows)
        return rows

    def photo(self,ident,include_trashed=False):
        rows=self.rows('SELECT photos.*,COALESCE(r.rating,0) AS rating FROM photos LEFT JOIN photo_reviews r ON r.photo_id=photos.id WHERE photos.id=?',(ident,))
        if not rows: raise ValueError('照片不存在')
        if not include_trashed and self.rows('SELECT photo_id FROM trashed_photos WHERE photo_id=?',(ident,)):raise ValueError('照片在回收站中，请先恢复')
        from .catalog_identities import photo_ids
        p=rows[0]; p['assets']=self.assets(ident); p['identity_ids']=photo_ids(self,p)
        from .catalog_export_versions import attach_photo
        return attach_photo(self,p)

    def assets(self,photo_id): return self.rows('SELECT * FROM assets WHERE photo_id=? ORDER BY rowid',(photo_id,))

    def operation(self,ident):
        rows=self.rows('SELECT * FROM operations WHERE id=?',(ident,))
        if not rows: raise ValueError('操作不存在')
        r=rows[0]; r['payload']=json.loads(r['payload']); return r
