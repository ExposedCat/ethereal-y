import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

let database: DatabaseSync | null = null;
const resetListeners: (() => void)[] = [];

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS users (
	user_id INTEGER PRIMARY KEY,
	name TEXT NOT NULL,
	username TEXT,
	full_rights INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS groups (
	group_id INTEGER PRIMARY KEY,
	title TEXT NOT NULL DEFAULT '',
	last_pair_date INTEGER NOT NULL DEFAULT 2004,
	last_pair_first_user_id TEXT NOT NULL DEFAULT '0',
	last_pair_second_user_id TEXT NOT NULL DEFAULT '0'
);

CREATE TABLE IF NOT EXISTS group_users (
	group_id INTEGER NOT NULL,
	user_id INTEGER NOT NULL,
	PRIMARY KEY (group_id, user_id),
	FOREIGN KEY (group_id) REFERENCES groups(group_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS triggers (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	group_id INTEGER NOT NULL,
	original_message_id INTEGER,
	keyword TEXT NOT NULL,
	delete_trigger INTEGER NOT NULL DEFAULT 0,
	case_sensitive INTEGER NOT NULL DEFAULT 0,
	regex_trigger INTEGER NOT NULL DEFAULT 0,
	UNIQUE (group_id, keyword)
);

CREATE INDEX IF NOT EXISTS idx_triggers_group_id ON triggers(group_id);

CREATE TABLE IF NOT EXISTS reminders (
	reminder_id INTEGER PRIMARY KEY,
	notification TEXT NOT NULL,
	date TEXT NOT NULL,
	chat_id INTEGER NOT NULL,
	message_thread_id INTEGER
);

CREATE TABLE IF NOT EXISTS reminder_subscribers (
	reminder_id INTEGER NOT NULL,
	user_id INTEGER NOT NULL,
	PRIMARY KEY (reminder_id, user_id),
	FOREIGN KEY (reminder_id) REFERENCES reminders(reminder_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS polls (
	poll_id TEXT PRIMARY KEY,
	chat_id INTEGER NOT NULL,
	target_id INTEGER NOT NULL,
	message_id INTEGER NOT NULL,
	ban INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS tag_groups (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	chat_id INTEGER NOT NULL,
	name TEXT NOT NULL,
	created_by INTEGER NOT NULL,
	UNIQUE (chat_id, name)
);

CREATE INDEX IF NOT EXISTS idx_tag_groups_chat_id ON tag_groups(chat_id);

CREATE TABLE IF NOT EXISTS tag_group_members (
	tag_group_id INTEGER NOT NULL,
	user_id INTEGER NOT NULL,
	PRIMARY KEY (tag_group_id, user_id),
	FOREIGN KEY (tag_group_id) REFERENCES tag_groups(id) ON DELETE CASCADE
);
`;

function ensureColumn(
	db: DatabaseSync,
	table: string,
	column: string,
	definition: string,
): void {
	const columns = db.prepare(`PRAGMA table_info(${table})`).all() as {
		name: string;
	}[];
	if (!columns.some((entry) => entry.name === column)) {
		db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
	}
}

function notifyReset(): void {
	for (const listener of resetListeners) {
		listener();
	}
}

export function onDatabaseReset(listener: () => void): void {
	resetListeners.push(listener);
}

export function connectDatabase(
	name = "ethereal-db",
	customPath?: string,
): DatabaseSync {
	if (database) {
		database.close();
		database = null;
	}
	notifyReset();
	const dbPath =
		customPath ?? process.env.SQLITE_PATH ?? resolve("data", `${name}.sqlite`);
	if (dbPath !== ":memory:") {
		mkdirSync(dirname(dbPath), { recursive: true });
	}
	const db = new DatabaseSync(dbPath);
	db.exec("PRAGMA journal_mode = WAL;");
	db.exec("PRAGMA synchronous = NORMAL;");
	db.exec("PRAGMA foreign_keys = ON;");
	db.exec("PRAGMA busy_timeout = 5000;");
	db.exec(SCHEMA_SQL);
	ensureColumn(db, "users", "username", "TEXT");
	ensureColumn(db, "reminders", "message_thread_id", "INTEGER");
	db.exec(
		"CREATE INDEX IF NOT EXISTS idx_users_username_lower ON users(LOWER(username))",
	);
	database = db;
	return db;
}

export function getDatabase(): DatabaseSync {
	if (!database) {
		throw new Error("Database has not been initialized");
	}
	return database;
}

export function closeDatabase(): void {
	if (database) {
		database.close();
		database = null;
	}
	notifyReset();
}
