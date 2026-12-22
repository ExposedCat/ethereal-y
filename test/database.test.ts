import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, it } from "node:test";
import { creatorId } from "../src/config.ts";
import {
	addUserToGroup,
	getAllGroupIds,
	isUserInGroup,
	removeUserFromGroup,
	setGroupLastPair,
	upsertGroup,
} from "../src/db/groups.ts";
import { closeDatabase, connectDatabase } from "../src/db/index.ts";
import { createPollRecord, deletePoll, getPoll } from "../src/db/polls.ts";
import {
	createReminderRecord,
	deleteReminder,
	getReminder,
	updateReminderSubscriber,
} from "../src/db/reminders.ts";
import {
	deleteTagGroupById,
	listTagGroups,
	normalizeTagGroupName,
	toggleTagGroupMember,
	upsertTagGroup,
} from "../src/db/tag-groups.ts";
import {
	getTriggersForGroup,
	matchTrigger,
	removeTriggerById,
	removeTriggerByKeyword,
	upsertTrigger,
} from "../src/db/triggers.ts";
import {
	findUsersByUsernames,
	getUsersByIds,
	upsertUser,
} from "../src/db/users.ts";

describe("SQLite database layer", () => {
	beforeEach(() => {
		connectDatabase("test", ":memory:");
	});

	afterEach(() => {
		closeDatabase();
	});

	it("upserts users with usernames, preserves creator rights, and looks up by username case-insensitively", () => {
		const alice = upsertUser(101, "Alice", "AliceDev");
		assert.equal(alice.userId, 101);
		assert.equal(alice.name, "Alice");
		assert.equal(alice.username, "AliceDev");
		assert.equal(alice.fullRights, false);

		const creator = upsertUser(creatorId, "Creator", "owner");
		assert.equal(creator.fullRights, true);

		const byUsername = findUsersByUsernames(["@alicedev", "OWNER"]);
		assert.equal(byUsername.get("alicedev")?.userId, 101);
		assert.equal(byUsername.get("owner")?.userId, creatorId);

		const loaded = getUsersByIds([101, creatorId]);
		assert.equal(loaded.length, 2);
		assert.deepEqual(getUsersByIds([]), []);
	});

	it("tracks group members, prunes departed members from groups and tag groups, and persists lastPair", () => {
		const chatId = -1001710797375;
		upsertGroup(chatId, "Test Group");
		addUserToGroup(chatId, 101);
		addUserToGroup(chatId, 202);
		upsertTagGroup(chatId, "devs", 101, [101, 202]);

		assert.equal(isUserInGroup(chatId, 101), true);
		assert.equal(isUserInGroup(chatId, 999), false);

		removeUserFromGroup(chatId, 202);
		assert.equal(isUserInGroup(chatId, 202), false);
		assert.deepEqual(listTagGroups(chatId)[0]?.memberIds, [101]);

		const now = new Date("2026-12-22T12:00:00.000Z");
		setGroupLastPair(chatId, now, 101, 202);
		const reloaded = upsertGroup(chatId);
		assert.equal(reloaded.lastPair.date.toISOString(), now.toISOString());
		assert.equal(reloaded.lastPair.firstUserId, 101);
		assert.equal(reloaded.lastPair.secondUserId, 202);
		assert.deepEqual(getAllGroupIds(), [chatId]);
	});

	it("validates, creates, toggles, and deletes custom tag groups including Cyrillic names", () => {
		assert.equal(normalizeTagGroupName("@Devs"), "devs");
		assert.equal(normalizeTagGroupName("Игры_2026"), "игры_2026");
		assert.equal(normalizeTagGroupName("@all"), null);
		assert.equal(normalizeTagGroupName("bad name!"), null);

		const chatId = -1001;
		const { group, created } = upsertTagGroup(chatId, "игры", 101, [101, 202]);
		assert.equal(created, true);
		assert.deepEqual(group.memberIds.sort(), [101, 202]);

		const toggledOut = toggleTagGroupMember(chatId, group.id, 202);
		assert.equal(toggledOut?.joined, false);
		assert.deepEqual(toggledOut?.group.memberIds, [101]);

		const toggledIn = toggleTagGroupMember(chatId, group.id, 303);
		assert.equal(toggledIn?.joined, true);
		assert.deepEqual(toggledIn?.group.memberIds.sort(), [101, 303]);

		const deleted = deleteTagGroupById(chatId, group.id);
		assert.equal(deleted?.name, "игры");
		assert.deepEqual(listTagGroups(chatId), []);
	});

	it("caches and matches triggers, and invalidates cache on add/remove", () => {
		const chatId = -1001710797375;
		const first = upsertTrigger(chatId, "чилл", 406586, false, false);
		const second = upsertTrigger(chatId, "^foo\\d+$", 999, true, true);
		upsertTrigger(chatId, "delete-me", null, true, false);

		assert.equal(getTriggersForGroup(chatId).length, 3);
		assert.equal(matchTrigger(chatId, "полный ЧИЛЛ сегодня")?.id, first.id);
		assert.equal(matchTrigger(chatId, "foo42")?.id, second.id);
		assert.equal(matchTrigger(chatId, "FOO42"), null);

		assert.equal(removeTriggerByKeyword(chatId, "чилл"), true);
		assert.equal(matchTrigger(chatId, "полный ЧИЛЛ сегодня"), null);

		assert.equal(removeTriggerById(chatId, second.id)?.id, second.id);
		assert.equal(getTriggersForGroup(chatId).length, 1);
	});

	it("persists reminders with messageThreadId and updates subscribers", () => {
		const reminder = createReminderRecord({
			reminderId: 1001,
			notification: "Standup",
			date: "2099-01-01T10:00:00.000Z",
			subscribers: [111],
			chatId: -1001710797375,
			messageThreadId: 42,
		});
		assert.equal(reminder.messageThreadId, 42);

		assert.deepEqual(updateReminderSubscriber(1001, 222, true), {
			count: 2,
			changed: true,
		});
		assert.deepEqual(updateReminderSubscriber(1001, 222, true), {
			count: 2,
			changed: false,
		});

		const loaded = getReminder(1001);
		assert.equal(loaded?.messageThreadId, 42);
		assert.deepEqual(loaded?.subscribers.sort(), [111, 222]);

		assert.equal(deleteReminder(1001), true);
		assert.equal(getReminder(1001), null);
	});

	it("creates, loads, and deletes polls", () => {
		createPollRecord({
			pollId: "poll-123",
			chatId: -1001,
			targetId: 12345,
			messageId: 77,
			ban: true,
		});
		assert.equal(getPoll("poll-123")?.ban, true);
		assert.equal(deletePoll("poll-123"), true);
		assert.equal(getPoll("poll-123"), null);
	});

	it("migrates legacy SQLite schema without users.username, reminders.message_thread_id, or tag_groups", () => {
		const dir = mkdtempSync(join(tmpdir(), "ethereal-y-migration-"));
		const dbPath = join(dir, "legacy.sqlite");
		try {
			const legacy = new DatabaseSync(dbPath);
			legacy.exec(`
				CREATE TABLE users (
					user_id INTEGER PRIMARY KEY,
					name TEXT NOT NULL,
					full_rights INTEGER NOT NULL DEFAULT 0
				);
				CREATE TABLE reminders (
					reminder_id INTEGER PRIMARY KEY,
					notification TEXT NOT NULL,
					date TEXT NOT NULL,
					chat_id INTEGER NOT NULL
				);
				INSERT INTO users (user_id, name, full_rights) VALUES (101, 'Nation<3', 0);
				INSERT INTO reminders (reminder_id, notification, date, chat_id)
				VALUES (5001, 'Legacy reminder', '2099-01-01T10:00:00.000Z', -1001);
			`);
			legacy.close();

			connectDatabase("legacy", dbPath);
			const users = getUsersByIds([101]);
			assert.equal(users[0]?.name, "Nation<3");
			assert.equal(users[0]?.username, null);

			const reminder = getReminder(5001);
			assert.equal(reminder?.notification, "Legacy reminder");
			assert.equal(reminder?.messageThreadId, null);

			const { group } = upsertTagGroup(-1001, "devs", 101, [101]);
			assert.equal(group.name, "devs");
		} finally {
			closeDatabase();
			rmSync(dir, { recursive: true, force: true });
		}
	});
});
