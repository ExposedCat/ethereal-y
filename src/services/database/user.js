import { getDatabase } from "../../config/database.js";
import { creatorId } from "../../config/manifest.js";

function mapUserRow(User, row) {
	return new User({
		userId: row.user_id,
		name: row.name,
		fullRights: Boolean(row.full_rights),
	});
}

async function getOneUser(User, userId, name) {
	const db = getDatabase();
	const numericUserId = Number(userId);
	const normalizedName = name ?? "";
	const fullRights = numericUserId === creatorId ? 1 : 0;

	db.prepare(
		`INSERT INTO users (user_id, name, full_rights)
		VALUES (?, ?, ?)
		ON CONFLICT(user_id) DO UPDATE SET
			name = excluded.name,
			full_rights = excluded.full_rights`,
	).run(numericUserId, normalizedName, fullRights);

	const row = db
		.prepare("SELECT user_id, name, full_rights FROM users WHERE user_id = ?")
		.get(numericUserId);

	return mapUserRow(User, row);
}

async function updateUserData(_User, updates) {
	const db = getDatabase();
	const fields = [];
	const values = [];

	if (updates.name !== undefined) {
		fields.push("name = ?");
		values.push(updates.name);
		this.name = updates.name;
	}
	if (updates.fullRights !== undefined) {
		fields.push("full_rights = ?");
		values.push(updates.fullRights ? 1 : 0);
		this.fullRights = Boolean(updates.fullRights);
	}

	if (!fields.length) {
		return { changes: 0 };
	}

	values.push(this.userId);
	return db
		.prepare(`UPDATE users SET ${fields.join(", ")} WHERE user_id = ?`)
		.run(...values);
}

async function getUserNames(_User, userIds) {
	const ids = [
		...new Set(userIds.map(Number).filter((id) => !Number.isNaN(id))),
	];
	if (!ids.length) {
		return [];
	}

	const db = getDatabase();
	const placeholders = ids.map(() => "?").join(", ");
	const rows = db
		.prepare(
			`SELECT user_id, name FROM users WHERE user_id IN (${placeholders})`,
		)
		.all(...ids);

	return rows.map((row) => ({
		userId: row.user_id,
		name: row.name,
	}));
}

export { getOneUser, getUserNames, updateUserData };
