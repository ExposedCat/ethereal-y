import {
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
} from "../services/database/reminder.js";

class Reminder {
	constructor({
		reminderId,
		notification,
		date,
		subscribers,
		chatId,
		messageThreadId = null,
	}) {
		this.reminderId = reminderId;
		this.notification = notification;
		this.date = date;
		this.subscribers = subscribers;
		this.chatId = chatId;
		this.messageThreadId = messageThreadId ?? null;
	}

	static getOne(reminderId) {
		return getOneReminder(Reminder, reminderId);
	}

	static create(data) {
		return createReminderRecord(Reminder, data);
	}

	static find() {
		return findAllReminders(Reminder);
	}

	static deleteOne(filter) {
		return deleteReminder(filter);
	}

	static scheduleAll() {
		return scheduleAllReminders(Reminder);
	}

	static createNew(data, isDateTime) {
		return createReminder(data, isDateTime);
	}

	updateSubscriber(userId, state) {
		return updateSubscriber.bind(this)(Reminder, userId, state);
	}

	updateData(updates) {
		return updateReminderData.bind(this)(Reminder, updates);
	}

	schedule(isDateTime) {
		return scheduleReminder.bind(this)(Reminder, isDateTime);
	}

	send() {
		return sendReminder.bind(this)(Reminder);
	}
}

export { Reminder };
