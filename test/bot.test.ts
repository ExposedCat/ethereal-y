import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import type { Update } from "grammy/types";
import { createBot } from "../src/bot.ts";
import { creatorId } from "../src/config.ts";
import { addUserToGroup, isUserInGroup } from "../src/db/groups.ts";
import { closeDatabase, connectDatabase } from "../src/db/index.ts";
import { createReminderRecord, getReminder } from "../src/db/reminders.ts";
import { listTagGroups } from "../src/db/tag-groups.ts";
import { getTriggersForGroup, upsertTrigger } from "../src/db/triggers.ts";
import { upsertUser } from "../src/db/users.ts";
import {
	cancelAllReminderJobs,
	deliverReminder,
} from "../src/features/reminders.ts";

interface ApiCall {
	method: string;
	payload: Record<string, unknown>;
}

function createHarness(
	overrides?: (method: string, payload: Record<string, unknown>) => unknown,
) {
	const bot = createBot("123456:test-token");
	bot.botInfo = {
		id: 999999,
		is_bot: true,
		first_name: "Ethereal Y",
		username: "etherealy_bot",
		can_join_groups: true,
		can_read_all_group_messages: true,
		supports_inline_queries: false,
		can_connect_to_business: false,
		has_main_web_app: false,
		has_topics_enabled: false,
		allows_users_to_create_topics: false,
		supports_guest_queries: false,
		needs_inline_query_location: false,
		has_topic_sidebar: false,
		can_manage_bots: false,
		supports_join_request_queries: false,
	};

	const calls: ApiCall[] = [];
	bot.api.config.use(async (_prev, method, payload) => {
		const record = payload as unknown as Record<string, unknown>;
		calls.push({ method, payload: record });
		if (overrides) {
			const custom = overrides(method, record);
			if (custom !== undefined) {
				return custom as never;
			}
		}
		if (method === "getChatAdministrators") {
			return { ok: true, result: [] } as never;
		}
		if (method === "getChatMember") {
			return {
				ok: true,
				result: {
					status: "member",
					user: {
						id: record.user_id,
						is_bot: false,
						first_name: `User${record.user_id}`,
					},
				},
			} as never;
		}
		if (method === "sendPoll") {
			return {
				ok: true,
				result: {
					message_id: 888,
					poll: { id: "poll-1" },
				},
			} as never;
		}
		return { ok: true, result: { message_id: 777 } } as never;
	});

	return { bot, calls };
}

function textUpdate(options: {
	text: string;
	chatId?: number;
	chatType?: "supergroup" | "private";
	userId?: number;
	firstName?: string;
	username?: string;
	messageId?: number;
	isTopicMessage?: boolean;
	messageThreadId?: number;
	replyToMessage?: Record<string, unknown>;
	entities?: Record<string, unknown>[];
}): Update {
	const messageId = options.messageId ?? 500;
	const entities =
		options.entities ??
		(options.text.startsWith("/")
			? [
					{
						offset: 0,
						length: options.text.split(/\s+/)[0]?.length ?? 0,
						type: "bot_command",
					},
				]
			: []);

	const message: Record<string, unknown> = {
		message_id: messageId,
		from: {
			id: options.userId ?? 101,
			is_bot: false,
			first_name: options.firstName ?? "Alice",
			...(options.username ? { username: options.username } : {}),
		},
		chat:
			options.chatType === "private"
				? { id: options.userId ?? 101, type: "private", first_name: "Alice" }
				: {
						id: options.chatId ?? -1001234567890,
						type: "supergroup",
						title: "Forum Chat",
						is_forum: true,
					},
		date: Math.floor(Date.now() / 1000),
		text: options.text,
		...(entities.length > 0 ? { entities } : {}),
		...(options.isTopicMessage ? { is_topic_message: true } : {}),
		...(options.messageThreadId !== undefined
			? { message_thread_id: options.messageThreadId }
			: {}),
		...(options.replyToMessage
			? { reply_to_message: options.replyToMessage }
			: {}),
	};

	return { update_id: messageId, message } as unknown as Update;
}

function callbackUpdate(options: {
	data: string;
	chatId?: number;
	userId?: number;
	firstName?: string;
	messageId?: number;
}): Update {
	return {
		update_id: (options.messageId ?? 700) + 1,
		callback_query: {
			id: `cb-${options.data}`,
			from: {
				id: options.userId ?? 101,
				is_bot: false,
				first_name: options.firstName ?? "Alice",
			},
			chat_instance: "instance",
			data: options.data,
			message: {
				message_id: options.messageId ?? 700,
				date: Math.floor(Date.now() / 1000),
				chat: {
					id: options.chatId ?? -1001234567890,
					type: "supergroup",
					title: "Forum Chat",
					is_forum: true,
				},
			},
		},
	} as unknown as Update;
}

describe("Ethereal Y grammY bot E2E", () => {
	beforeEach(() => {
		connectDatabase("test", ":memory:");
	});

	afterEach(() => {
		cancelAllReminderJobs();
		closeDatabase();
	});

	it("routes rich messages, polls, and topic-root replies cleanly in forum topics vs General", async () => {
		const { bot, calls } = createHarness();

		await bot.handleUpdate(
			textUpdate({
				text: "/help",
				isTopicMessage: true,
				messageThreadId: 42,
			}),
		);
		await bot.handleUpdate(
			textUpdate({
				text: "/voteban",
				messageId: 501,
				isTopicMessage: true,
				messageThreadId: 42,
				replyToMessage: {
					message_id: 42,
					from: { id: 999, is_bot: false, first_name: "TopicCreator" },
					forum_topic_created: { name: "Dev", icon_color: 0 },
				},
			}),
		);
		await bot.handleUpdate(
			textUpdate({
				text: "/voteban",
				messageId: 502,
				isTopicMessage: true,
				messageThreadId: 42,
				replyToMessage: {
					message_id: 499,
					from: { id: 202, is_bot: false, first_name: "Bob" },
					text: "spam",
				},
			}),
		);
		await bot.handleUpdate(
			textUpdate({
				text: "/help",
				messageId: 503,
				messageThreadId: 99,
			}),
		);

		assert.equal(calls[0]?.method, "sendRichMessage");
		assert.equal(calls[0]?.payload.message_thread_id, 42);

		assert.equal(calls[1]?.method, "sendRichMessage");
		assert.equal(calls[1]?.payload.message_thread_id, 42);
		assert.match(
			String((calls[1]?.payload.rich_message as { html: string }).html),
			/Reply message is not specified/,
		);

		assert.equal(calls[2]?.method, "sendPoll");
		assert.equal(calls[2]?.payload.message_thread_id, 42);

		assert.equal(calls[3]?.method, "sendRichMessage");
		assert.equal(calls[3]?.payload.message_thread_id, undefined);
	});

	it("fixes @all: matches anywhere, chunks by 5, escapes HTML names, prunes departed members, and uses @username", async () => {
		const chatId = -1001234567890;
		const leftUserId = 109;
		const { bot, calls } = createHarness((method, payload) => {
			if (method === "getChatMember") {
				const uid = Number(payload.user_id);
				if (uid === leftUserId) {
					return {
						ok: true,
						result: {
							status: "left",
							user: { id: uid, is_bot: false, first_name: "Ghost" },
						},
					};
				}
				return {
					ok: true,
					result: {
						status: "member",
						user: {
							id: uid,
							is_bot: false,
							first_name: uid === 102 ? "Nation<3" : `Member${uid}`,
							...(uid === 103 ? { username: "charlie_dev" } : {}),
						},
					},
				};
			}
			return undefined;
		});

		for (const uid of [101, 102, 103, 104, 105, 106, 107, 108, leftUserId]) {
			upsertUser(uid, uid === 102 ? "Nation<3" : `Member${uid}`, null);
			addUserToGroup(chatId, uid);
		}

		await bot.handleUpdate(
			textUpdate({
				text: "ребята, @ALL го в катку!",
				chatId,
				userId: 101,
				messageId: 600,
				isTopicMessage: true,
				messageThreadId: 77,
			}),
		);

		const sendCalls = calls.filter((call) => call.method === "sendMessage");
		assert.equal(sendCalls.length, 2);
		assert.equal(sendCalls[0]?.payload.message_thread_id, 77);
		assert.equal(sendCalls[1]?.payload.message_thread_id, 77);
		assert.deepEqual(sendCalls[0]?.payload.reply_parameters, {
			message_id: 600,
			allow_sending_without_reply: true,
		});

		const combinedText = sendCalls
			.map((call) => String(call.payload.text))
			.join(" ");
		assert.ok(combinedText.includes("Nation&lt;3"));
		assert.ok(combinedText.includes("@charlie_dev"));
		assert.equal(combinedText.includes("Ghost"), false);
		assert.equal(combinedText.includes("Member101"), false);
		assert.equal(isUserInGroup(chatId, leftUserId), false);
	});

	it("does not trigger @all on email addresses", async () => {
		const { bot, calls } = createHarness();
		await bot.handleUpdate(
			textUpdate({ text: "contact test@all.com please", messageId: 610 }),
		);
		assert.equal(calls.length, 0);
	});

	it("supports /add_group, /groups rich UI with Join/Leave & Delete buttons, and @tag pings", async () => {
		const chatId = -1001234567890;
		const { bot, calls } = createHarness();

		upsertUser(101, "Alice", "alice");
		upsertUser(202, "Bob <dev>", "bob_dev");
		upsertUser(303, "Charlie", null);

		await bot.handleUpdate(
			textUpdate({
				text: "/add_group @игры @bob_dev",
				chatId,
				userId: 101,
				username: "alice",
				messageId: 700,
				isTopicMessage: true,
				messageThreadId: 33,
				entities: [
					{ offset: 0, length: 10, type: "bot_command" },
					{ offset: 11, length: 5, type: "mention" },
					{ offset: 17, length: 8, type: "mention" },
				],
			}),
		);

		const createdGroups = listTagGroups(chatId);
		assert.equal(createdGroups.length, 1);
		assert.equal(createdGroups[0]?.name, "игры");
		assert.deepEqual(createdGroups[0]?.memberIds, [202]);

		const addReply = calls.find((call) => call.method === "sendRichMessage");
		assert.equal(addReply?.payload.message_thread_id, 33);
		const addHtml = String(
			(addReply?.payload.rich_message as { html: string }).html,
		);
		assert.match(addHtml, /@игры/);
		assert.doesNotMatch(addHtml, /Unknown users/);

		const firstGroup = createdGroups[0];
		assert.ok(firstGroup);
		const groupId = firstGroup.id;

		await bot.handleUpdate(
			callbackUpdate({
				data: `tg:toggle:${groupId}`,
				chatId,
				userId: 303,
				firstName: "Charlie",
			}),
		);
		assert.deepEqual(listTagGroups(chatId)[0]?.memberIds.sort(), [202, 303]);

		calls.length = 0;
		await bot.handleUpdate(
			textUpdate({
				text: "/groups",
				chatId,
				userId: 101,
				messageId: 701,
				isTopicMessage: true,
				messageThreadId: 33,
			}),
		);
		assert.equal(calls[0]?.method, "sendRichMessage");
		const groupsHtml = String(
			(calls[0]?.payload.rich_message as { html: string }).html,
		);
		assert.match(groupsHtml, /data="tg:del:/);
		assert.match(groupsHtml, /style="danger"/);
		assert.match(groupsHtml, /Bob &lt;dev&gt;/);

		calls.length = 0;
		await bot.handleUpdate(
			textUpdate({
				text: "Погнали @ИГРЫ сегодня!",
				chatId,
				userId: 101,
				messageId: 702,
				isTopicMessage: true,
				messageThreadId: 33,
			}),
		);
		assert.equal(calls.length, 1);
		assert.equal(calls[0]?.method, "sendMessage");
		assert.equal(calls[0]?.payload.message_thread_id, 33);
		assert.match(String(calls[0]?.payload.text), /@bob_dev/);
		assert.match(String(calls[0]?.payload.text), /tg:\/\/user\?id=303/);

		calls.length = 0;
		await bot.handleUpdate(
			callbackUpdate({
				data: `tg:del:${groupId}`,
				chatId,
				userId: 303,
				firstName: "Charlie",
			}),
		);
		assert.equal(listTagGroups(chatId).length, 1);
		const denyAnswer = calls.find(
			(call) => call.method === "answerCallbackQuery",
		);
		assert.equal(denyAnswer?.payload.show_alert, true);

		calls.length = 0;
		await bot.handleUpdate(
			callbackUpdate({
				data: `tg:del:${groupId}`,
				chatId,
				userId: 101,
				firstName: "Alice",
			}),
		);
		assert.equal(listTagGroups(chatId).length, 0);
		assert.ok(calls.some((call) => call.method === "editMessageText"));
	});

	it("renders /bindings as rich message with delete buttons and routes triggers to forum topics", async () => {
		const chatId = -1001234567890;
		const { bot, calls } = createHarness();
		const trigger = upsertTrigger(chatId, "ping", 444, false, false);

		await bot.handleUpdate(
			textUpdate({
				text: "say ping now",
				chatId,
				messageId: 800,
				isTopicMessage: true,
				messageThreadId: 55,
			}),
		);
		assert.equal(calls[0]?.method, "copyMessage");
		assert.equal(calls[0]?.payload.message_thread_id, 55);
		assert.equal(calls[0]?.payload.message_id, 444);

		calls.length = 0;
		await bot.handleUpdate(
			textUpdate({
				text: "/bindings",
				chatId,
				userId: creatorId,
				messageId: 801,
				isTopicMessage: true,
				messageThreadId: 55,
			}),
		);
		assert.equal(calls[0]?.method, "sendRichMessage");
		assert.match(
			String((calls[0]?.payload.rich_message as { html: string }).html),
			new RegExp(`data="bind:del:${trigger.id}"`),
		);

		calls.length = 0;
		await bot.handleUpdate(
			callbackUpdate({
				data: `bind:del:${trigger.id}`,
				chatId,
				userId: creatorId,
			}),
		);
		assert.equal(getTriggersForGroup(chatId).length, 0);
		assert.ok(calls.some((call) => call.method === "editMessageText"));
	});

	it("delivers reminders to their saved forum topic in batches of 5 and deletes one-shot reminders", async () => {
		const chatId = -1001234567890;
		const { bot, calls } = createHarness();
		const subscriberIds = [101, 102, 103, 104, 105, 106];
		for (const uid of subscriberIds) {
			upsertUser(uid, `User${uid}`, `u${uid}`);
		}
		const reminder = createReminderRecord({
			reminderId: 3001,
			notification: "Deploy check",
			date: "2099-01-01T10:00:00.000Z",
			chatId,
			messageThreadId: 88,
			subscribers: subscriberIds,
		});

		await deliverReminder(bot.api, reminder);

		assert.equal(calls[0]?.method, "sendRichMessage");
		assert.equal(calls[0]?.payload.message_thread_id, 88);
		const mentionCalls = calls.filter((call) => call.method === "sendMessage");
		assert.equal(mentionCalls.length, 2);
		assert.equal(mentionCalls[0]?.payload.message_thread_id, 88);
		assert.equal(mentionCalls[1]?.payload.message_thread_id, 88);
		assert.equal(getReminder(3001), null);
	});

	it("handles captcha verification cleanly with numeric userId comparison", async () => {
		const chatId = -1001234567890;
		const { bot, calls } = createHarness();

		await bot.handleUpdate(
			callbackUpdate({
				data: "captcha:101",
				chatId,
				userId: 101,
				firstName: "Alice",
			}),
		);

		assert.ok(calls.some((call) => call.method === "restrictChatMember"));
		assert.ok(calls.some((call) => call.method === "editMessageText"));
		assert.equal(isUserInGroup(chatId, 101), true);
	});
});
