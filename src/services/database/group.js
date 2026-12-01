import { getDatabase } from "../../config/database.js";

function mapGroupRow(Group, row, users) {
	return new Group({
		groupId: row.group_id,
		title: row.title,
		users,
		lastPair: {
			date: new Date(row.last_pair_date),
			firstUserId: row.last_pair_first_user_id,
			secondUserId: row.last_pair_second_user_id,
		},
	});
}

function loadGroupUsers(db, groupId) {
	return db
		.prepare("SELECT user_id FROM group_users WHERE group_id = ?")
		.all(groupId)
		.map((row) => row.user_id);
}

async function getOneGroup(Group, groupId, title) {
	const db = getDatabase();
	const numericGroupId = Number(groupId);

	if (title) {
		db.prepare(
			`INSERT INTO groups (group_id, title)
			VALUES (?, ?)
			ON CONFLICT(group_id) DO UPDATE SET title = excluded.title`,
		).run(numericGroupId, title);
	} else {
		db.prepare(
			`INSERT OR IGNORE INTO groups (group_id, title)
			VALUES (?, '')`,
		).run(numericGroupId);
	}

	const row = db
		.prepare(
			`SELECT group_id, title, last_pair_date, last_pair_first_user_id, last_pair_second_user_id
			FROM groups
			WHERE group_id = ?`,
		)
		.get(numericGroupId);

	return mapGroupRow(Group, row, loadGroupUsers(db, numericGroupId));
}

async function getAllGroups(Group) {
	const db = getDatabase();
	const rows = db
		.prepare(
			`SELECT group_id, title, last_pair_date, last_pair_first_user_id, last_pair_second_user_id
			FROM groups`,
		)
		.all();

	const userRows = db
		.prepare("SELECT group_id, user_id FROM group_users")
		.all();
	const usersByGroup = new Map();
	for (const { group_id: gid, user_id: uid } of userRows) {
		let list = usersByGroup.get(gid);
		if (!list) {
			list = [];
			usersByGroup.set(gid, list);
		}
		list.push(uid);
	}

	return rows.map((row) =>
		mapGroupRow(Group, row, usersByGroup.get(row.group_id) ?? []),
	);
}

async function groupExists({ groupId, users }) {
	const db = getDatabase();
	const numericGroupId = Number(groupId);

	if (users !== undefined) {
		const row = db
			.prepare(
				"SELECT 1 FROM group_users WHERE group_id = ? AND user_id = ? LIMIT 1",
			)
			.get(numericGroupId, Number(users));
		return Boolean(row);
	}

	const row = db
		.prepare("SELECT 1 FROM groups WHERE group_id = ? LIMIT 1")
		.get(numericGroupId);
	return Boolean(row);
}

async function addUserToGroup(groupId, userId) {
	const db = getDatabase();
	const numericGroupId = Number(groupId);
	const numericUserId = Number(userId);

	db.prepare(
		"INSERT OR IGNORE INTO groups (group_id, title) VALUES (?, '')",
	).run(numericGroupId);
	db.prepare(
		"INSERT OR IGNORE INTO group_users (group_id, user_id) VALUES (?, ?)",
	).run(numericGroupId, numericUserId);
}

async function updateGroupData(_Group, updates) {
	const db = getDatabase();
	const fields = [];
	const values = [];

	if (updates.title !== undefined) {
		fields.push("title = ?");
		values.push(updates.title);
		this.title = updates.title;
	}

	if (updates.lastPair !== undefined) {
		const pairDate =
			updates.lastPair.date instanceof Date
				? updates.lastPair.date
				: new Date(updates.lastPair.date);
		const firstUserId = String(updates.lastPair.firstUserId);
		const secondUserId = String(updates.lastPair.secondUserId);

		fields.push(
			"last_pair_date = ?",
			"last_pair_first_user_id = ?",
			"last_pair_second_user_id = ?",
		);
		values.push(pairDate.getTime(), firstUserId, secondUserId);
		this.lastPair = {
			date: pairDate,
			firstUserId,
			secondUserId,
		};
	}

	if (fields.length) {
		values.push(this.groupId);
		db.prepare(`UPDATE groups SET ${fields.join(", ")} WHERE group_id = ?`).run(
			...values,
		);
	}

	if (updates.$addToSet?.users !== undefined) {
		const numericUserId = Number(updates.$addToSet.users);
		db.prepare(
			"INSERT OR IGNORE INTO group_users (group_id, user_id) VALUES (?, ?)",
		).run(this.groupId, numericUserId);
		if (!this.users.includes(numericUserId)) {
			this.users.push(numericUserId);
		}
	}

	if (Array.isArray(updates.users)) {
		const uniqueUsers = [...new Set(updates.users.map(Number))];
		db.exec("BEGIN");
		try {
			db.prepare("DELETE FROM group_users WHERE group_id = ?").run(
				this.groupId,
			);
			const insert = db.prepare(
				"INSERT OR IGNORE INTO group_users (group_id, user_id) VALUES (?, ?)",
			);
			for (const uid of uniqueUsers) {
				insert.run(this.groupId, uid);
			}
			db.exec("COMMIT");
		} catch (error) {
			db.exec("ROLLBACK");
			throw error;
		}
		this.users = uniqueUsers;
	}
}

export {
	addUserToGroup,
	getAllGroups,
	getOneGroup,
	groupExists,
	updateGroupData,
};
