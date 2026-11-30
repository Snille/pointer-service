import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

// Pointers, targets and aims. A target is a name for a place; an aim says how one pointer reaches it.
export class Store {
  constructor(file = ':memory:') {
    if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS pointers (
        id TEXT PRIMARY KEY COLLATE NOCASE,
        name TEXT NOT NULL,
        driver TEXT NOT NULL,
        ha_device TEXT,
        ha_entity TEXT,
        host TEXT,
        enabled INTEGER NOT NULL DEFAULT 1,
        reverse_pan INTEGER NOT NULL DEFAULT 0,
        reverse_tilt INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS targets (
        name TEXT PRIMARY KEY COLLATE NOCASE,
        title TEXT,
        source TEXT NOT NULL DEFAULT 'manual',
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS aims (
        target TEXT NOT NULL COLLATE NOCASE REFERENCES targets(name) ON DELETE CASCADE ON UPDATE CASCADE,
        pointer TEXT NOT NULL COLLATE NOCASE REFERENCES pointers(id) ON DELETE CASCADE,
        pan REAL NOT NULL,
        tilt REAL NOT NULL,
        priority INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (target, pointer)
      );
      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `);
    // Databases from 0.1.0 lack the reverse columns.
    const columns = this.db.prepare('PRAGMA table_info(pointers)').all().map(c => c.name);
    for (const c of ['reverse_pan', 'reverse_tilt']) {
      if (!columns.includes(c)) this.db.exec(`ALTER TABLE pointers ADD COLUMN ${c} INTEGER NOT NULL DEFAULT 0`);
    }
  }

  close() { this.db.close(); }

  // Small settings saved from the web UI, as JSON. Missing keys give undefined.
  setting(key) {
    const row = this.db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
    return row ? JSON.parse(row.value) : undefined;
  }

  saveSetting(key, value) {
    this.db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(key, JSON.stringify(value));
  }

  pointers() {
    return this.db.prepare('SELECT * FROM pointers ORDER BY id').all().map(toPointer);
  }

  pointer(id) {
    const row = this.db.prepare('SELECT * FROM pointers WHERE id = ?').get(id);
    return row ? toPointer(row) : null;
  }

  savePointer(p) {
    this.db.prepare(`INSERT INTO pointers (id, name, driver, ha_device, ha_entity, host, enabled, reverse_pan, reverse_tilt, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET name = excluded.name, driver = excluded.driver, ha_device = excluded.ha_device,
        ha_entity = excluded.ha_entity, host = excluded.host, enabled = excluded.enabled,
        reverse_pan = excluded.reverse_pan, reverse_tilt = excluded.reverse_tilt`)
      .run(p.id, p.name, p.driver, p.haDevice ?? null, p.haEntity ?? null, p.host ?? null, p.enabled ? 1 : 0,
        p.reversePan ? 1 : 0, p.reverseTilt ? 1 : 0, new Date().toISOString());
    return this.pointer(p.id);
  }

  deletePointer(id) {
    return this.db.prepare('DELETE FROM pointers WHERE id = ?').run(id).changes > 0;
  }

  targets() {
    const aims = this.db.prepare('SELECT * FROM aims ORDER BY priority, pointer').all().map(toAim);
    return this.db.prepare('SELECT * FROM targets ORDER BY name').all()
      .map(row => ({ ...toTarget(row), aims: aims.filter(a => a.target.toLowerCase() === row.name.toLowerCase()) }));
  }

  target(name) {
    const row = this.db.prepare('SELECT * FROM targets WHERE name = ?').get(name);
    if (!row) return null;
    const aims = this.db.prepare('SELECT * FROM aims WHERE target = ? ORDER BY priority, pointer').all(row.name).map(toAim);
    return { ...toTarget(row), aims };
  }

  // Adds a target, or updates its title. A target that already has another source keeps it.
  saveTarget({ name, title, source = 'manual' }) {
    this.db.prepare(`INSERT INTO targets (name, title, source, created_at) VALUES (?, ?, ?, ?)
      ON CONFLICT(name) DO UPDATE SET title = COALESCE(excluded.title, targets.title)`)
      .run(name, title ?? null, source, new Date().toISOString());
    return this.target(name);
  }

  deleteTarget(name) {
    return this.db.prepare('DELETE FROM targets WHERE name = ?').run(name).changes > 0;
  }

  saveAim({ target, pointer, pan, tilt, priority }) {
    this.db.prepare(`INSERT INTO aims (target, pointer, pan, tilt, priority, updated_at) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(target, pointer) DO UPDATE SET pan = excluded.pan, tilt = excluded.tilt,
        priority = COALESCE(?, aims.priority), updated_at = excluded.updated_at`)
      .run(target, pointer, pan, tilt, priority ?? this.nextPriority(target), new Date().toISOString(), priority ?? null);
    return this.target(target);
  }

  deleteAim(target, pointer) {
    return this.db.prepare('DELETE FROM aims WHERE target = ? AND pointer = ?').run(target, pointer).changes > 0;
  }

  nextPriority(target) {
    return (this.db.prepare('SELECT MAX(priority) AS p FROM aims WHERE target = ?').get(target).p ?? -1) + 1;
  }

  // Inserts many targets in one transaction. Returns how many were new.
  importTargets(list, source) {
    const exists = this.db.prepare('SELECT 1 FROM targets WHERE name = ?');
    let added = 0;
    this.db.exec('BEGIN');
    try {
      for (const t of list) {
        if (!exists.get(t.name)) added++;
        this.saveTarget({ ...t, source });
      }
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
    return added;
  }
}

const toPointer = r => ({ id: r.id, name: r.name, driver: r.driver, haDevice: r.ha_device, haEntity: r.ha_entity, host: r.host, enabled: !!r.enabled,
  reversePan: !!r.reverse_pan, reverseTilt: !!r.reverse_tilt });
const toTarget = r => ({ name: r.name, title: r.title, source: r.source });
const toAim = r => ({ target: r.target, pointer: r.pointer, pan: r.pan, tilt: r.tilt, priority: r.priority });
