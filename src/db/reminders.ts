import { getDatabase } from "./index.ts";

export interface ReminderRecord {
	reminderId: number;
	notification: string;
	date: string;
	chatId: number;
	messageThreadId: number | null;
	subscribers: number[];
}

interface ReminderRow {
	reminder_id: number;
	notification: string;
	date: string;
	chat_id: number;
	message_thread_id: number | null;
}

function loadSubscribers(reminderId: number): number[] {
	const rows = getDatabase()
		.prepare("SELECT user_id FROM reminder_subscribers WHERE reminder_id = ?")
		.all(reminderId) as { user_id: number }[];
	return rows.map((row) => row.user_id);
}

function mapReminderRow(
	row: ReminderRow,
	subscribers: number[],
): ReminderRecord {
	return {
		reminderId: row.reminder_id,
		notification: row.notification,
		date: row.date,
		chatId: row.chat_id,
		messageThreadId: row.message_thread_id,
		subscribers,
	};
}

export function getReminder(reminderId: number): ReminderRecord | null {
	const row = getDatabase()
		.prepare(
			"SELECT reminder_id, notification, date, chat_id, message_thread_id FROM reminders WHERE reminder_id = ?",
		)
		.get(reminderId) as unknown as ReminderRow | undefined;

	return row ? mapReminderRow(row, loadSubscribers(reminderId)) : null;
}

export function getAllReminders(): ReminderRecord[] {
	const db = getDatabase();
	const rows = db
		.prepare(
			"SELECT reminder_id, notification, date, chat_id, message_thread_id FROM reminders",
		)
		.all() as unknown as ReminderRow[];
	const subRows = db
		.prepare("SELECT reminder_id, user_id FROM reminder_subscribers")
		.all() as { reminder_id: number; user_id: number }[];

	const subsByReminder = new Map<number, number[]>();
	for (const { reminder_id: rid, user_id: uid } of subRows) {
		const list = subsByReminder.get(rid);
		if (list) {
			list.push(uid);
		} else {
			subsByReminder.set(rid, [uid]);
		}
	}

	return rows.map((row) =>
		mapReminderRow(row, subsByReminder.get(row.reminder_id) ?? []),
	);
}

export function createReminderRecord(data: {
	reminderId: number;
	notification: string;
	date: string;
	chatId: number;
	messageThreadId: number | null;
	subscribers: readonly number[];
}): ReminderRecord {
	const db = getDatabase();
	const uniqueSubscribers = [...new Set(data.subscribers)];

	db.exec("BEGIN");
	try {
		db.prepare(
			`INSERT INTO reminders (reminder_id, notification, date, chat_id, message_thread_id)
			VALUES (?, ?, ?, ?, ?)`,
		).run(
			data.reminderId,
			data.notification,
			data.date,
			data.chatId,
			data.messageThreadId,
		);
		const insertSub = db.prepare(
			`INSERT OR IGNORE INTO reminder_subscribers (reminder_id, user_id)
			VALUES (?, ?)`,
		);
		for (const uid of uniqueSubscribers) {
			insertSub.run(data.reminderId, uid);
		}
		db.exec("COMMIT");
	} catch (error) {
		db.exec("ROLLBACK");
		throw error;
	}

	return {
		reminderId: data.reminderId,
		notification: data.notification,
		date: data.date,
		chatId: data.chatId,
		messageThreadId: data.messageThreadId,
		subscribers: uniqueSubscribers,
	};
}

export function deleteReminder(reminderId: number): boolean {
	const result = getDatabase()
		.prepare("DELETE FROM reminders WHERE reminder_id = ?")
		.run(reminderId);
	return Number(result.changes) > 0;
}

export function updateReminderSubscriber(
	reminderId: number,
	userId: number,
	subscribe: boolean,
): { count: number; changed: boolean } | null {
	const db = getDatabase();
	const exists = db
		.prepare("SELECT 1 FROM reminders WHERE reminder_id = ?")
		.get(reminderId);
	if (!exists) {
		return null;
	}

	const result = subscribe
		? db
				.prepare(
					"INSERT OR IGNORE INTO reminder_subscribers (reminder_id, user_id) VALUES (?, ?)",
				)
				.run(reminderId, userId)
		: db
				.prepare(
					"DELETE FROM reminder_subscribers WHERE reminder_id = ? AND user_id = ?",
				)
				.run(reminderId, userId);

	const row = db
		.prepare(
			"SELECT COUNT(*) AS count FROM reminder_subscribers WHERE reminder_id = ?",
		)
		.get(reminderId) as { count: number };

	return {
		count: Number(row.count),
		changed: Number(result.changes) > 0,
	};
}
