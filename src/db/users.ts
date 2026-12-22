import { creatorId } from "../config.ts";
import { getDatabase } from "./index.ts";

export interface UserRecord {
	userId: number;
	name: string;
	username: string | null;
	fullRights: boolean;
}

interface UserRow {
	user_id: number;
	name: string;
	username: string | null;
	full_rights: number;
}

function mapUserRow(row: UserRow): UserRecord {
	return {
		userId: row.user_id,
		name: row.name,
		username: row.username,
		fullRights: Boolean(row.full_rights),
	};
}

export function upsertUser(
	userId: number,
	name: string,
	username?: string | null,
): UserRecord {
	const db = getDatabase();
	const fullRights = userId === creatorId ? 1 : 0;

	if (username === undefined) {
		db.prepare(
			`INSERT INTO users (user_id, name, full_rights)
			VALUES (?, ?, ?)
			ON CONFLICT(user_id) DO UPDATE SET
				name = excluded.name,
				full_rights = excluded.full_rights`,
		).run(userId, name, fullRights);
	} else {
		db.prepare(
			`INSERT INTO users (user_id, name, username, full_rights)
			VALUES (?, ?, ?, ?)
			ON CONFLICT(user_id) DO UPDATE SET
				name = excluded.name,
				username = excluded.username,
				full_rights = excluded.full_rights`,
		).run(userId, name, username, fullRights);
	}

	const row = db
		.prepare(
			"SELECT user_id, name, username, full_rights FROM users WHERE user_id = ?",
		)
		.get(userId) as unknown as UserRow;

	return mapUserRow(row);
}

export function getUsersByIds(userIds: readonly number[]): UserRecord[] {
	const uniqueIds = [...new Set(userIds)];
	if (uniqueIds.length === 0) {
		return [];
	}

	const db = getDatabase();
	const placeholders = uniqueIds.map(() => "?").join(", ");
	const rows = db
		.prepare(
			`SELECT user_id, name, username, full_rights
			FROM users
			WHERE user_id IN (${placeholders})`,
		)
		.all(...uniqueIds) as unknown as UserRow[];

	return rows.map(mapUserRow);
}

export function findUsersByUsernames(
	usernames: readonly string[],
): Map<string, UserRecord> {
	const normalized = [
		...new Set(usernames.map((u) => u.replace(/^@+/, "").toLowerCase())),
	].filter(Boolean);
	const result = new Map<string, UserRecord>();
	if (normalized.length === 0) {
		return result;
	}

	const db = getDatabase();
	const placeholders = normalized.map(() => "?").join(", ");
	const rows = db
		.prepare(
			`SELECT user_id, name, username, full_rights
			FROM users
			WHERE LOWER(username) IN (${placeholders})`,
		)
		.all(...normalized) as unknown as UserRow[];

	for (const row of rows) {
		if (row.username) {
			result.set(row.username.toLowerCase(), mapUserRow(row));
		}
	}
	return result;
}
