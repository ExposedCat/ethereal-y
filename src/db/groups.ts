import { getDatabase } from "./index.ts";
import { invalidateTagGroupCache } from "./tag-groups.ts";

export interface LastPair {
	date: Date;
	firstUserId: number;
	secondUserId: number;
}

export interface GroupRecord {
	groupId: number;
	title: string;
	users: number[];
	lastPair: LastPair;
}

interface GroupRow {
	group_id: number;
	title: string;
	last_pair_date: number;
	last_pair_first_user_id: string;
	last_pair_second_user_id: string;
}

function loadGroupUserIds(groupId: number): number[] {
	const rows = getDatabase()
		.prepare("SELECT user_id FROM group_users WHERE group_id = ?")
		.all(groupId) as { user_id: number }[];
	return rows.map((row) => row.user_id);
}

function mapGroupRow(row: GroupRow, users: number[]): GroupRecord {
	return {
		groupId: row.group_id,
		title: row.title,
		users,
		lastPair: {
			date: new Date(row.last_pair_date),
			firstUserId: Number(row.last_pair_first_user_id),
			secondUserId: Number(row.last_pair_second_user_id),
		},
	};
}

export function upsertGroup(groupId: number, title?: string): GroupRecord {
	const db = getDatabase();
	if (title) {
		db.prepare(
			`INSERT INTO groups (group_id, title)
			VALUES (?, ?)
			ON CONFLICT(group_id) DO UPDATE SET title = excluded.title`,
		).run(groupId, title);
	} else {
		db.prepare(
			"INSERT OR IGNORE INTO groups (group_id, title) VALUES (?, '')",
		).run(groupId);
	}

	const row = db
		.prepare(
			`SELECT group_id, title, last_pair_date, last_pair_first_user_id, last_pair_second_user_id
			FROM groups
			WHERE group_id = ?`,
		)
		.get(groupId) as unknown as GroupRow;

	return mapGroupRow(row, loadGroupUserIds(groupId));
}

export function getAllGroupIds(): number[] {
	const rows = getDatabase().prepare("SELECT group_id FROM groups").all() as {
		group_id: number;
	}[];
	return rows.map((row) => row.group_id);
}

export function isUserInGroup(groupId: number, userId: number): boolean {
	const row = getDatabase()
		.prepare(
			"SELECT 1 FROM group_users WHERE group_id = ? AND user_id = ? LIMIT 1",
		)
		.get(groupId, userId);
	return row !== undefined;
}

export function addUserToGroup(
	groupId: number,
	userId: number,
	title?: string,
): void {
	const db = getDatabase();
	if (title) {
		db.prepare(
			`INSERT INTO groups (group_id, title)
			VALUES (?, ?)
			ON CONFLICT(group_id) DO UPDATE SET title = excluded.title`,
		).run(groupId, title);
	} else {
		db.prepare(
			"INSERT OR IGNORE INTO groups (group_id, title) VALUES (?, '')",
		).run(groupId);
	}
	db.prepare(
		"INSERT OR IGNORE INTO group_users (group_id, user_id) VALUES (?, ?)",
	).run(groupId, userId);
}

export function removeUserFromGroup(groupId: number, userId: number): void {
	const db = getDatabase();
	db.prepare("DELETE FROM group_users WHERE group_id = ? AND user_id = ?").run(
		groupId,
		userId,
	);
	db.prepare(
		`DELETE FROM tag_group_members
		WHERE user_id = ?
			AND tag_group_id IN (SELECT id FROM tag_groups WHERE chat_id = ?)`,
	).run(userId, groupId);
	invalidateTagGroupCache(groupId);
}

export function setGroupLastPair(
	groupId: number,
	date: Date,
	firstUserId: number,
	secondUserId: number,
): void {
	getDatabase()
		.prepare(
			`UPDATE groups
			SET last_pair_date = ?, last_pair_first_user_id = ?, last_pair_second_user_id = ?
			WHERE group_id = ?`,
		)
		.run(date.getTime(), String(firstUserId), String(secondUserId), groupId);
}
