import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

let database = null;

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS users (
	user_id INTEGER PRIMARY KEY,
	name TEXT NOT NULL,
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
`;

async function connectToDatabase(name = "ethereal-db", customPath) {
	if (database) {
		database.close();
		database = null;
	}
	const dbPath =
		customPath ?? process.env.SQLITE_PATH ?? resolve("data", `${name}.sqlite`);
	if (dbPath !== ":memory:") {
		mkdirSync(dirname(dbPath), { recursive: true });
	}
	const db = new DatabaseSync(dbPath);
	db.exec("PRAGMA journal_mode = WAL;");
	db.exec("PRAGMA foreign_keys = ON;");
	db.exec("PRAGMA busy_timeout = 5000;");
	db.exec(SCHEMA_SQL);
	const reminderColumns = db.prepare("PRAGMA table_info(reminders)").all();
	if (!reminderColumns.some((column) => column.name === "message_thread_id")) {
		db.exec("ALTER TABLE reminders ADD COLUMN message_thread_id INTEGER");
	}
	database = db;
	return db;
}

function getDatabase() {
	if (!database) {
		throw new Error("Database has not been initialized");
	}
	return database;
}

function closeDatabase() {
	if (database) {
		database.close();
		database = null;
	}
}

export { closeDatabase, connectToDatabase, getDatabase, SCHEMA_SQL };
