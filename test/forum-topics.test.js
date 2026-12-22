import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, it } from "node:test";
import { setupBot } from "../src/config/bot.js";
import { closeDatabase, connectToDatabase } from "../src/config/database.js";
import { Group } from "../src/entities/group.js";
import { Reminder } from "../src/entities/reminder.js";
import { Trigger } from "../src/entities/trigger.js";
import { User } from "../src/entities/user.js";
import { bot as sharedBot } from "../src/services/bot.js";
import {
	getMessageThreadId,
	getReplyToMessage,
	sendTextMessage,
	threadExtra,
} from "../src/services/extensions/context.js";
import { texts } from "../src/static/texts.js";

function createTextUpdate({
	text,
	chatId = -1001234567890,
	userId = 101,
	firstName = "Alice",
	messageId = 500,
	isTopicMessage,
	messageThreadId,
	replyToMessage,
	entities,
}) {
	const message = {
		message_id: messageId,
		from: { id: userId, is_bot: false, first_name: firstName },
		chat: { id: chatId, type: "supergroup", title: "Forum", is_forum: true },
		date: Math.floor(Date.now() / 1000),
		text,
	};
	if (isTopicMessage !== undefined) {
		message.is_topic_message = isTopicMessage;
	}
	if (messageThreadId !== undefined) {
		message.message_thread_id = messageThreadId;
	}
	if (replyToMessage !== undefined) {
		message.reply_to_message = replyToMessage;
	}
	if (entities !== undefined) {
		message.entities = entities;
	} else if (text.startsWith("/")) {
		const commandLength = text.split(" ")[0].length;
		message.entities = [
			{ offset: 0, length: commandLength, type: "bot_command" },
		];
	}
	return { update_id: messageId, message };
}

describe("forum topics routing", () => {
	const telegramProto = Object.getPrototypeOf(sharedBot.telegram);
	let originalCallApi;

	beforeEach(async () => {
		await connectToDatabase("test", ":memory:");
		originalCallApi = telegramProto.callApi;
	});

	afterEach(() => {
		telegramProto.callApi = originalCallApi;
		closeDatabase();
	});

	it("extracts message_thread_id only when is_topic_message is true", () => {
		assert.equal(
			getMessageThreadId({
				message: { is_topic_message: true, message_thread_id: 42 },
			}),
			42,
		);
		assert.equal(
			getMessageThreadId({
				message: { message_thread_id: 99 },
			}),
			undefined,
		);
		assert.equal(
			getMessageThreadId({
				callbackQuery: {
					message: { is_topic_message: true, message_thread_id: 77 },
				},
			}),
			77,
		);
		assert.deepEqual(threadExtra(42), { message_thread_id: 42 });
		assert.deepEqual(threadExtra(null), {});
		assert.deepEqual(threadExtra(undefined), {});
	});

	it("ignores forum topic creation root in getReplyToMessage", () => {
		assert.equal(
			getReplyToMessage({
				message: {
					is_topic_message: true,
					message_thread_id: 42,
					reply_to_message: {
						message_id: 42,
						from: { id: 999, first_name: "TopicCreator" },
						forum_topic_created: { name: "Dev" },
					},
				},
			}),
			undefined,
		);
		assert.equal(
			getReplyToMessage({
				message: {
					is_topic_message: true,
					message_thread_id: 42,
					reply_to_message: {
						message_id: 42,
						from: { id: 999, first_name: "TopicCreator" },
					},
				},
			}),
			undefined,
		);
		const realReply = {
			message_id: 105,
			from: { id: 202, first_name: "Bob" },
			text: "hello",
		};
		assert.equal(
			getReplyToMessage({
				message: {
					is_topic_message: true,
					message_thread_id: 42,
					reply_to_message: realReply,
				},
			}),
			realReply,
		);
	});

	it("does not mutate caller extra object in sendTextMessage", async () => {
		const calls = [];
		const extra = { reply_to_message_id: 123 };
		const ctx = {
			chat: { id: -1001 },
			message: { is_topic_message: true, message_thread_id: 42 },
			telegram: {
				sendMessage: async (...args) => {
					calls.push(args);
				},
			},
		};

		await sendTextMessage(ctx, "hi", extra);

		assert.deepEqual(extra, { reply_to_message_id: 123 });
		assert.deepEqual(calls, [
			[
				-1001,
				"hi",
				{
					message_thread_id: 42,
					reply_to_message_id: 123,
					parse_mode: "HTML",
					disable_web_page_preview: true,
				},
			],
		]);
	});

	it("routes commands, @all, and polls to the originating forum topic", async () => {
		const bot = setupBot("test-token");
		const apiCalls = [];
		telegramProto.callApi = async (method, payload) => {
			apiCalls.push({ method, payload });
			if (method === "sendPoll") {
				return { poll: { id: "poll-1" }, message_id: 888 };
			}
			return { message_id: 777 };
		};

		await User.getOne(101, "Alice");
		await User.getOne(202, "Bob");
		const group = await Group.getOne(-1001234567890, "Forum");
		await group.updateData({ $addToSet: { users: 101 } });
		await group.updateData({ $addToSet: { users: 202 } });

		await bot.handleUpdate(
			createTextUpdate({
				text: "/help",
				isTopicMessage: true,
				messageThreadId: 42,
			}),
		);
		await bot.handleUpdate(
			createTextUpdate({
				text: "@all",
				messageId: 501,
				isTopicMessage: true,
				messageThreadId: 42,
				entities: [],
			}),
		);
		await bot.handleUpdate(
			createTextUpdate({
				text: "/voteban",
				messageId: 502,
				isTopicMessage: true,
				messageThreadId: 42,
				replyToMessage: {
					message_id: 42,
					from: { id: 999, first_name: "TopicCreator" },
					forum_topic_created: { name: "Dev" },
				},
			}),
		);
		await bot.handleUpdate(
			createTextUpdate({
				text: "/voteban",
				messageId: 503,
				isTopicMessage: true,
				messageThreadId: 42,
				replyToMessage: {
					message_id: 499,
					from: { id: 202, first_name: "Bob" },
					text: "spam",
				},
			}),
		);
		await bot.handleUpdate(
			createTextUpdate({
				text: "/help",
				messageId: 504,
				messageThreadId: 99,
			}),
		);

		assert.equal(apiCalls[0].method, "sendMessage");
		assert.equal(apiCalls[0].payload.message_thread_id, 42);

		assert.equal(apiCalls[1].method, "sendMessage");
		assert.equal(apiCalls[1].payload.message_thread_id, 42);
		assert.equal(apiCalls[1].payload.reply_to_message_id, 501);

		assert.equal(apiCalls[2].method, "sendMessage");
		assert.equal(apiCalls[2].payload.message_thread_id, 42);
		assert.equal(apiCalls[2].payload.text, texts.errors.noReply);

		assert.equal(apiCalls[3].method, "sendPoll");
		assert.equal(apiCalls[3].payload.message_thread_id, 42);
		assert.equal(apiCalls[3].payload.is_anonymous, false);

		assert.equal(apiCalls[4].method, "sendMessage");
		assert.equal("message_thread_id" in apiCalls[4].payload, false);
	});

	it("routes triggers and deleted-trigger notices to the originating forum topic", async () => {
		const bot = setupBot("test-token");
		const apiCalls = [];
		telegramProto.callApi = async (method, payload) => {
			apiCalls.push({ method, payload });
			if (method === "copyMessage" && payload.message_id === 9001) {
				throw new Error("400: Bad Request: message to copy not found");
			}
			return { message_id: 779 };
		};

		await Trigger.createNew(-1001234567890, "ping", 1234, false, false);
		await Trigger.createNew(-1001234567890, "gone", 9001, false, false);

		await bot.handleUpdate(
			createTextUpdate({
				text: "ping",
				messageId: 600,
				isTopicMessage: true,
				messageThreadId: 55,
				entities: [],
			}),
		);
		await bot.handleUpdate(
			createTextUpdate({
				text: "gone",
				messageId: 601,
				isTopicMessage: true,
				messageThreadId: 55,
				entities: [],
			}),
		);
		await bot.handleUpdate(
			createTextUpdate({
				text: "ping",
				messageId: 602,
				entities: [],
			}),
		);

		assert.equal(apiCalls[0].method, "copyMessage");
		assert.equal(apiCalls[0].payload.message_thread_id, 55);
		assert.equal(apiCalls[0].payload.reply_to_message_id, 600);

		assert.equal(apiCalls[1].method, "copyMessage");
		assert.equal(apiCalls[1].payload.message_thread_id, 55);

		assert.equal(apiCalls[2].method, "sendMessage");
		assert.equal(apiCalls[2].payload.message_thread_id, 55);

		assert.equal(apiCalls[3].method, "copyMessage");
		assert.equal("message_thread_id" in apiCalls[3].payload, false);
	});

	it("persists message_thread_id for reminders and sends notifications to that topic", async () => {
		const apiCalls = [];
		telegramProto.callApi = async (method, payload) => {
			apiCalls.push({ method, payload });
			return { message_id: 880 };
		};

		await User.getOne(101, "Alice");
		const topicReminder = await Reminder.create({
			reminderId: 2001,
			notification: "Topic standup",
			date: "2099-01-01T10:00:00.000Z",
			subscribers: [101],
			chatId: -1001234567890,
			messageThreadId: 88,
		});
		assert.equal(topicReminder.messageThreadId, 88);

		const loaded = await Reminder.getOne(2001);
		assert.equal(loaded.messageThreadId, 88);
		await loaded.send();

		assert.equal(apiCalls.length, 2);
		assert.equal(apiCalls[0].method, "sendMessage");
		assert.equal(apiCalls[0].payload.message_thread_id, 88);
		assert.ok(apiCalls[0].payload.reply_markup);
		assert.equal(apiCalls[1].method, "sendMessage");
		assert.equal(apiCalls[1].payload.message_thread_id, 88);

		const generalReminder = await Reminder.create({
			reminderId: 2002,
			notification: "General standup",
			date: "2099-01-01T10:00:00.000Z",
			subscribers: [101],
			chatId: -1001234567890,
		});
		assert.equal(generalReminder.messageThreadId, null);
		await generalReminder.send();

		assert.equal("message_thread_id" in apiCalls[2].payload, false);
		assert.equal("message_thread_id" in apiCalls[3].payload, false);
	});

	it("migrates legacy reminders table without message_thread_id column", async () => {
		const dir = mkdtempSync(join(tmpdir(), "ethereal-y-migration-"));
		const dbPath = join(dir, "legacy.sqlite");
		try {
			const legacyDb = new DatabaseSync(dbPath);
			legacyDb.exec(`
				CREATE TABLE reminders (
					reminder_id INTEGER PRIMARY KEY,
					notification TEXT NOT NULL,
					date TEXT NOT NULL,
					chat_id INTEGER NOT NULL
				);
				INSERT INTO reminders (reminder_id, notification, date, chat_id)
				VALUES (5001, 'Legacy reminder', '2099-01-01T10:00:00.000Z', -1001);
			`);
			legacyDb.close();

			await connectToDatabase("legacy", dbPath);
			const migrated = await Reminder.getOne(5001);
			assert.equal(migrated.notification, "Legacy reminder");
			assert.equal(migrated.messageThreadId, null);
		} finally {
			closeDatabase();
			rmSync(dir, { recursive: true, force: true });
		}
	});
});
