import { getDatabase, onDatabaseReset } from "./index.ts";

export interface TagGroup {
	id: number;
	chatId: number;
	name: string;
	createdBy: number;
	memberIds: number[];
}

interface TagGroupRow {
	id: number;
	chat_id: number;
	name: string;
	created_by: number;
}

const VALID_TAG_NAME = /^[\p{L}\p{N}_]{1,32}$/u;
const RESERVED_TAG_NAMES = new Set(["all"]);

const tagGroupCache = new Map<number, Map<string, TagGroup>>();

onDatabaseReset(() => {
	tagGroupCache.clear();
});

export function invalidateTagGroupCache(chatId: number): void {
	tagGroupCache.delete(chatId);
}

export function normalizeTagGroupName(raw: string): string | null {
	const cleaned = raw.trim().replace(/^@+/, "").toLowerCase();
	if (!VALID_TAG_NAME.test(cleaned) || RESERVED_TAG_NAMES.has(cleaned)) {
		return null;
	}
	return cleaned;
}

function loadChatTagGroups(chatId: number): Map<string, TagGroup> {
	const db = getDatabase();
	const rows = db
		.prepare(
			`SELECT id, chat_id, name, created_by
			FROM tag_groups
			WHERE chat_id = ?
			ORDER BY name ASC`,
		)
		.all(chatId) as unknown as TagGroupRow[];

	const memberRows = db
		.prepare(
			`SELECT m.tag_group_id, m.user_id
			FROM tag_group_members m
			JOIN tag_groups g ON g.id = m.tag_group_id
			WHERE g.chat_id = ?`,
		)
		.all(chatId) as { tag_group_id: number; user_id: number }[];

	const membersByGroup = new Map<number, number[]>();
	for (const { tag_group_id: groupId, user_id: userId } of memberRows) {
		const list = membersByGroup.get(groupId);
		if (list) {
			list.push(userId);
		} else {
			membersByGroup.set(groupId, [userId]);
		}
	}

	const map = new Map<string, TagGroup>();
	for (const row of rows) {
		map.set(row.name, {
			id: row.id,
			chatId: row.chat_id,
			name: row.name,
			createdBy: row.created_by,
			memberIds: membersByGroup.get(row.id) ?? [],
		});
	}
	tagGroupCache.set(chatId, map);
	return map;
}

export function getTagGroupMap(chatId: number): Map<string, TagGroup> {
	return tagGroupCache.get(chatId) ?? loadChatTagGroups(chatId);
}

export function listTagGroups(chatId: number): TagGroup[] {
	return [...getTagGroupMap(chatId).values()];
}

export function getTagGroupById(
	chatId: number,
	tagGroupId: number,
): TagGroup | null {
	for (const group of getTagGroupMap(chatId).values()) {
		if (group.id === tagGroupId) {
			return group;
		}
	}
	return null;
}

export function upsertTagGroup(
	chatId: number,
	name: string,
	createdBy: number,
	memberIds: readonly number[],
): { group: TagGroup; created: boolean; addedCount: number } {
	const db = getDatabase();
	const uniqueMembers = [...new Set(memberIds)];
	let created = false;
	let addedCount = 0;

	db.exec("BEGIN");
	try {
		const existing = db
			.prepare("SELECT id FROM tag_groups WHERE chat_id = ? AND name = ?")
			.get(chatId, name) as { id: number } | undefined;

		let groupId: number;
		if (existing) {
			groupId = existing.id;
		} else {
			const result = db
				.prepare(
					"INSERT INTO tag_groups (chat_id, name, created_by) VALUES (?, ?, ?)",
				)
				.run(chatId, name, createdBy);
			groupId = Number(result.lastInsertRowid);
			created = true;
		}

		const insertMember = db.prepare(
			"INSERT OR IGNORE INTO tag_group_members (tag_group_id, user_id) VALUES (?, ?)",
		);
		for (const userId of uniqueMembers) {
			const res = insertMember.run(groupId, userId);
			addedCount += Number(res.changes);
		}
		db.exec("COMMIT");
	} catch (error) {
		db.exec("ROLLBACK");
		throw error;
	}

	tagGroupCache.delete(chatId);
	const group = getTagGroupMap(chatId).get(name);
	if (!group) {
		throw new Error(`Tag group "${name}" missing after upsert`);
	}
	return { group, created, addedCount };
}

export function toggleTagGroupMember(
	chatId: number,
	tagGroupId: number,
	userId: number,
): { joined: boolean; group: TagGroup } | null {
	const existing = getTagGroupById(chatId, tagGroupId);
	if (!existing) {
		return null;
	}

	const db = getDatabase();
	const isMember = existing.memberIds.includes(userId);
	if (isMember) {
		db.prepare(
			"DELETE FROM tag_group_members WHERE tag_group_id = ? AND user_id = ?",
		).run(tagGroupId, userId);
	} else {
		db.prepare(
			"INSERT OR IGNORE INTO tag_group_members (tag_group_id, user_id) VALUES (?, ?)",
		).run(tagGroupId, userId);
	}

	tagGroupCache.delete(chatId);
	const updated = getTagGroupById(chatId, tagGroupId);
	if (!updated) {
		return null;
	}
	return { joined: !isMember, group: updated };
}

export function deleteTagGroupById(
	chatId: number,
	tagGroupId: number,
): TagGroup | null {
	const existing = getTagGroupById(chatId, tagGroupId);
	if (!existing) {
		return null;
	}
	getDatabase()
		.prepare("DELETE FROM tag_groups WHERE id = ? AND chat_id = ?")
		.run(tagGroupId, chatId);
	tagGroupCache.delete(chatId);
	return existing;
}

export function deleteTagGroupByName(
	chatId: number,
	name: string,
): TagGroup | null {
	const existing = getTagGroupMap(chatId).get(name);
	if (!existing) {
		return null;
	}
	getDatabase()
		.prepare("DELETE FROM tag_groups WHERE id = ? AND chat_id = ?")
		.run(existing.id, chatId);
	tagGroupCache.delete(chatId);
	return existing;
}
