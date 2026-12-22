import cron from "node-schedule";
import { getDatabase } from "../../config/database.js";
import { Errors } from "../../entities/errors.js";
import { User } from "../../entities/user.js";
import { buttons } from "../../static/buttons.js";
import { texts } from "../../static/texts.js";
import { bot } from "../bot.js";
import { threadExtra } from "../extensions/context.js";
import { formDate } from "../handlers/text/reminder.js";

function mapReminderRow(Reminder, row, subscribers) {
	return new Reminder({
		reminderId: row.reminder_id,
		notification: row.notification,
		date: row.date,
		subscribers,
		chatId: row.chat_id,
		messageThreadId: row.message_thread_id ?? null,
	});
}

function loadSubscribers(db, reminderId) {
	return db
		.prepare("SELECT user_id FROM reminder_subscribers WHERE reminder_id = ?")
		.all(reminderId)
		.map((row) => row.user_id);
}

async function getOneReminder(Reminder, reminderId) {
	const db = getDatabase();
	const numericId = Number(reminderId);
	const row = db
		.prepare(
			"SELECT reminder_id, notification, date, chat_id, message_thread_id FROM reminders WHERE reminder_id = ?",
		)
		.get(numericId);

	return row
		? mapReminderRow(Reminder, row, loadSubscribers(db, numericId))
		: null;
}

async function createReminderRecord(
	Reminder,
	{
		reminderId,
		notification,
		date,
		subscribers = [],
		chatId,
		messageThreadId = null,
	},
) {
	const db = getDatabase();
	const numericReminderId = Number(reminderId);
	const numericChatId = Number(chatId);
	const numericThreadId =
		messageThreadId === null || messageThreadId === undefined
			? null
			: Number(messageThreadId);
	const uniqueSubscribers = [...new Set(subscribers.map(Number))];

	db.exec("BEGIN");
	try {
		db.prepare(
			`INSERT INTO reminders (reminder_id, notification, date, chat_id, message_thread_id)
			VALUES (?, ?, ?, ?, ?)`,
		).run(
			numericReminderId,
			notification,
			date,
			numericChatId,
			numericThreadId,
		);
		const insertSub = db.prepare(
			`INSERT OR IGNORE INTO reminder_subscribers (reminder_id, user_id)
			VALUES (?, ?)`,
		);
		for (const uid of uniqueSubscribers) {
			insertSub.run(numericReminderId, uid);
		}
		db.exec("COMMIT");
	} catch (error) {
		db.exec("ROLLBACK");
		throw error;
	}

	return new Reminder({
		reminderId: numericReminderId,
		notification,
		date,
		subscribers: uniqueSubscribers,
		chatId: numericChatId,
		messageThreadId: numericThreadId,
	});
}

async function findAllReminders(Reminder) {
	const db = getDatabase();
	const rows = db
		.prepare(
			"SELECT reminder_id, notification, date, chat_id, message_thread_id FROM reminders",
		)
		.all();
	const subRows = db
		.prepare("SELECT reminder_id, user_id FROM reminder_subscribers")
		.all();
	const subsByReminder = new Map();
	for (const { reminder_id: rid, user_id: uid } of subRows) {
		let list = subsByReminder.get(rid);
		if (!list) {
			list = [];
			subsByReminder.set(rid, list);
		}
		list.push(uid);
	}
	return rows.map((row) =>
		mapReminderRow(Reminder, row, subsByReminder.get(row.reminder_id) ?? []),
	);
}

async function deleteReminder({ reminderId }) {
	const db = getDatabase();
	const result = db
		.prepare("DELETE FROM reminders WHERE reminder_id = ?")
		.run(Number(reminderId));
	return { deletedCount: Number(result.changes) };
}

async function updateReminderData(_Reminder, updates) {
	const db = getDatabase();
	const fields = [];
	const values = [];

	if (updates.notification !== undefined) {
		fields.push("notification = ?");
		values.push(updates.notification);
		this.notification = updates.notification;
	}
	if (updates.date !== undefined) {
		fields.push("date = ?");
		values.push(updates.date);
		this.date = updates.date;
	}
	if (updates.chatId !== undefined) {
		fields.push("chat_id = ?");
		values.push(Number(updates.chatId));
		this.chatId = Number(updates.chatId);
	}
	if (updates.messageThreadId !== undefined) {
		const numericThreadId =
			updates.messageThreadId === null ? null : Number(updates.messageThreadId);
		fields.push("message_thread_id = ?");
		values.push(numericThreadId);
		this.messageThreadId = numericThreadId;
	}

	if (fields.length) {
		values.push(this.reminderId);
		db.prepare(
			`UPDATE reminders SET ${fields.join(", ")} WHERE reminder_id = ?`,
		).run(...values);
	}

	if (Array.isArray(updates.subscribers)) {
		const uniqueSubscribers = [...new Set(updates.subscribers.map(Number))];
		db.exec("BEGIN");
		try {
			db.prepare("DELETE FROM reminder_subscribers WHERE reminder_id = ?").run(
				this.reminderId,
			);
			const insertSub = db.prepare(
				`INSERT OR IGNORE INTO reminder_subscribers (reminder_id, user_id)
				VALUES (?, ?)`,
			);
			for (const uid of uniqueSubscribers) {
				insertSub.run(this.reminderId, uid);
			}
			db.exec("COMMIT");
		} catch (error) {
			db.exec("ROLLBACK");
			throw error;
		}
		this.subscribers = uniqueSubscribers;
	}
}

async function sendReminder(Reminder) {
	if (!this.subscribers.length) {
		await Reminder.deleteOne({
			reminderId: this.reminderId,
		});
		return true;
	}
	let success = true;
	try {
		const extra = threadExtra(this.messageThreadId);
		const keyboard = buttons.reminderSubscription(
			this.reminderId,
			this.subscribers.length,
		);
		await bot.telegram.sendMessage(
			this.chatId,
			texts.other.notification(this.notification),
			{
				...extra,
				...keyboard,
			},
		);
		const subscribers = await User.getNames(this.subscribers);
		const template = ({ userId, name }) =>
			`<a href="tg://user?id=${userId}">@${name}</a>`;

		const { length } = this.subscribers;
		for (let number = 0; number < length; number += 10) {
			const usernames = subscribers
				.slice(number, number + 10)
				.map(template)
				.join(", ");

			await bot.telegram.sendMessage(this.chatId, usernames, {
				...extra,
				parse_mode: "HTML",
			});
		}
	} catch {
		success = false;
	}

	if (!success || Number(this.date)) {
		await Reminder.deleteOne({
			reminderId: this.reminderId,
		});
	}

	return success;
}

async function scheduleReminder(Reminder, isDateTime) {
	const date = isDateTime ? new Date(this.date) : this.date;
	const jobFunction = async () => {
		const reminder = await Reminder.getOne(this.reminderId);
		if (reminder) {
			await reminder.send();
		} else {
			cron.cancelJob(this.reminderId).toString();
		}
	};
	const job = cron.scheduleJob(this.reminderId.toString(), date, jobFunction);
	return { job };
}

async function createReminder(
	{
		Reminder,
		chatId,
		userId,
		messageId,
		messageThreadId = null,
		date,
		time,
		notification,
	},
	isDateTime,
) {
	let stringDate;
	if (isDateTime) {
		stringDate = date.toISOString();
	} else {
		const { error, data: formedDate } = formDate(date, time);
		if (error) {
			return { error, data: formedDate };
		}
		stringDate = isDateTime ? formedDate.toISOString() : formedDate;
	}
	const newReminder = await Reminder.create({
		chatId,
		messageThreadId,
		notification,
		subscribers: [userId],
		date: stringDate,
		reminderId: chatId + messageId,
	});
	const { job } = await newReminder.schedule(isDateTime);
	if (!job) {
		await Reminder.deleteOne({
			reminderId: newReminder.reminderId,
		});
		return {
			error: true,
			data: isDateTime ? Errors.invalidDate : Errors.invalidCron,
		};
	}
	const reminderData = {
		date: null,
		time: void 0,
		nextInvocation: void 0,
		reminderId: newReminder.reminderId,
	};
	if (isDateTime) {
		reminderData.date = new Date(stringDate).toLocaleDateString("RU");
		reminderData.time = new Date(stringDate).toLocaleTimeString("RU");
	} else {
		reminderData.date = stringDate;
		reminderData.nextInvocation = job.nextInvocation().toDate();
	}
	return {
		error: false,
		data: reminderData,
	};
}

async function updateSubscriber(_Reminder, userId, state) {
	const db = getDatabase();
	const numericUserId = Number(userId);

	if (state) {
		db.prepare(
			`INSERT OR IGNORE INTO reminder_subscribers (reminder_id, user_id)
			VALUES (?, ?)`,
		).run(this.reminderId, numericUserId);
		if (!this.subscribers.includes(numericUserId)) {
			this.subscribers.push(numericUserId);
		}
	} else {
		db.prepare(
			"DELETE FROM reminder_subscribers WHERE reminder_id = ? AND user_id = ?",
		).run(this.reminderId, numericUserId);
		this.subscribers = this.subscribers.filter((id) => id !== numericUserId);
	}

	const row = db
		.prepare(
			"SELECT COUNT(*) AS count FROM reminder_subscribers WHERE reminder_id = ?",
		)
		.get(this.reminderId);

	return {
		error: false,
		data: Number(row.count),
	};
}

async function scheduleAllReminders(Reminder) {
	const reminders = await Reminder.find();
	for (const reminder of reminders) {
		const isDateTime = reminder.date[10] === "T";
		const { job } = await reminder.schedule(isDateTime);
		if (!job) {
			await Reminder.deleteOne({
				reminderId: reminder.reminderId,
			});
		}
	}
}

export {
	createReminder,
	createReminderRecord,
	deleteReminder,
	findAllReminders,
	getOneReminder,
	scheduleAllReminders,
	scheduleReminder,
	sendReminder,
	updateReminderData,
	updateSubscriber,
};
