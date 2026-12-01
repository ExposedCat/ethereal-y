import { getDatabase } from "../../config/database.js";

function mapPollRow(Poll, row) {
	return new Poll({
		pollId: row.poll_id,
		chatId: row.chat_id,
		targetId: row.target_id,
		messageId: row.message_id,
		ban: Boolean(row.ban),
	});
}

async function createPoll(Poll, { pollId, chatId, targetId, messageId, ban }) {
	const db = getDatabase();
	db.prepare(
		`INSERT INTO polls (poll_id, chat_id, target_id, message_id, ban)
		VALUES (?, ?, ?, ?, ?)`,
	).run(
		String(pollId),
		Number(chatId),
		Number(targetId),
		Number(messageId),
		ban ? 1 : 0,
	);

	return new Poll({
		pollId: String(pollId),
		chatId: Number(chatId),
		targetId: Number(targetId),
		messageId: Number(messageId),
		ban: Boolean(ban),
	});
}

async function getOnePoll(Poll, pollId) {
	const db = getDatabase();
	const row = db
		.prepare(
			"SELECT poll_id, chat_id, target_id, message_id, ban FROM polls WHERE poll_id = ?",
		)
		.get(String(pollId));

	return row ? mapPollRow(Poll, row) : null;
}

async function deletePoll({ pollId }) {
	const db = getDatabase();
	const result = db
		.prepare("DELETE FROM polls WHERE poll_id = ?")
		.run(String(pollId));
	return { deletedCount: Number(result.changes) };
}

async function applyPollAction(Poll, ctx) {
	await Poll.deleteOne({
		pollId: this.pollId,
	});
	const action = this.ban ? "kick" : "restrict";
	const method = `${action}ChatMember`;
	try {
		await ctx.telegram.stopPoll(this.chatId, this.messageId);
		await ctx.telegram[method](this.chatId, this.targetId, {
			can_send_messages: false,
		});
		return true;
	} catch ({ message }) {
		console.info(`Can't apply poll action: ${message}`);
		// Never mind if can't apply action
		return false;
	}
}

async function updatePollData(_Poll, updates) {
	const db = getDatabase();
	const fields = [];
	const values = [];

	if (updates.chatId !== undefined) {
		fields.push("chat_id = ?");
		values.push(Number(updates.chatId));
		this.chatId = Number(updates.chatId);
	}
	if (updates.targetId !== undefined) {
		fields.push("target_id = ?");
		values.push(Number(updates.targetId));
		this.targetId = Number(updates.targetId);
	}
	if (updates.messageId !== undefined) {
		fields.push("message_id = ?");
		values.push(Number(updates.messageId));
		this.messageId = Number(updates.messageId);
	}
	if (updates.ban !== undefined) {
		fields.push("ban = ?");
		values.push(updates.ban ? 1 : 0);
		this.ban = Boolean(updates.ban);
	}

	if (!fields.length) {
		return { changes: 0 };
	}

	values.push(this.pollId);
	return db
		.prepare(`UPDATE polls SET ${fields.join(", ")} WHERE poll_id = ?`)
		.run(...values);
}

export { applyPollAction, createPoll, deletePoll, getOnePoll, updatePollData };
