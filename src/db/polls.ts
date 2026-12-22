import { getDatabase } from "./index.ts";

export interface PollRecord {
	pollId: string;
	chatId: number;
	targetId: number;
	messageId: number;
	ban: boolean;
}

interface PollRow {
	poll_id: string;
	chat_id: number;
	target_id: number;
	message_id: number;
	ban: number;
}

function mapPollRow(row: PollRow): PollRecord {
	return {
		pollId: row.poll_id,
		chatId: row.chat_id,
		targetId: row.target_id,
		messageId: row.message_id,
		ban: Boolean(row.ban),
	};
}

export function createPollRecord(data: PollRecord): PollRecord {
	getDatabase()
		.prepare(
			`INSERT INTO polls (poll_id, chat_id, target_id, message_id, ban)
			VALUES (?, ?, ?, ?, ?)`,
		)
		.run(
			data.pollId,
			data.chatId,
			data.targetId,
			data.messageId,
			data.ban ? 1 : 0,
		);
	return data;
}

export function getPoll(pollId: string): PollRecord | null {
	const row = getDatabase()
		.prepare(
			"SELECT poll_id, chat_id, target_id, message_id, ban FROM polls WHERE poll_id = ?",
		)
		.get(pollId) as unknown as PollRow | undefined;

	return row ? mapPollRow(row) : null;
}

export function deletePoll(pollId: string): boolean {
	const result = getDatabase()
		.prepare("DELETE FROM polls WHERE poll_id = ?")
		.run(pollId);
	return Number(result.changes) > 0;
}
