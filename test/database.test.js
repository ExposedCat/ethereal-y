import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { closeDatabase, connectToDatabase } from "../src/config/database.js";
import { creatorId } from "../src/config/manifest.js";
import { Group } from "../src/entities/group.js";
import { Poll } from "../src/entities/poll.js";
import { Reminder } from "../src/entities/reminder.js";
import { Trigger } from "../src/entities/trigger.js";
import { User } from "../src/entities/user.js";

describe("SQLite database models", () => {
	beforeEach(async () => {
		await connectToDatabase("test", ":memory:");
	});

	afterEach(() => {
		closeDatabase();
	});

	it("upserts users, preserves creator rights, and resolves names", async () => {
		const regular = await User.getOne(12345, "Alice");
		assert.equal(regular.userId, 12345);
		assert.equal(regular.name, "Alice");
		assert.equal(regular.fullRights, false);

		const creator = await User.getOne(creatorId, "Creator");
		assert.equal(creator.fullRights, true);

		const updated = await User.getOne(12345, "Alice Renamed");
		assert.equal(updated.name, "Alice Renamed");

		await updated.updateData({ state: "free" });

		const names = await User.getNames(["12345", creatorId]);
		assert.equal(names.length, 2);
		assert.deepEqual(
			names.sort((a, b) => a.userId - b.userId),
			[
				{ userId: 12345, name: "Alice Renamed" },
				{ userId: creatorId, name: "Creator" },
			],
		);
		assert.deepEqual(await User.getNames([]), []);
	});

	it("manages groups, members, membership checks, and lastPair", async () => {
		const groupId = -1001710797375;
		const group = await Group.getOne(groupId, "Test Group");
		assert.equal(group.groupId, groupId);
		assert.equal(group.title, "Test Group");
		assert.deepEqual(group.users, []);
		assert.equal(group.lastPair.date.getTime(), 2004);
		assert.equal(group.lastPair.firstUserId, "0");

		await group.updateData({ $addToSet: { users: 8660675694 } });
		await group.updateData({ $addToSet: { users: 8660675694 } });
		await Group.addUser(groupId, 956658357);

		assert.equal(await Group.exists({ groupId, users: 8660675694 }), true);
		assert.equal(await Group.exists({ groupId, users: 999 }), false);

		const now = new Date("2026-12-01T12:00:00.000Z");
		await group.updateData({
			lastPair: {
				date: now,
				firstUserId: 8660675694,
				secondUserId: 956658357,
			},
		});

		const reloaded = await Group.getOne(groupId);
		assert.equal(reloaded.title, "Test Group");
		assert.deepEqual(
			reloaded.users.sort((a, b) => a - b),
			[956658357, 8660675694],
		);
		assert.equal(reloaded.lastPair.date.toISOString(), now.toISOString());
		assert.equal(reloaded.lastPair.firstUserId, "8660675694");
		assert.equal(reloaded.lastPair.secondUserId, "956658357");

		const all = await Group.getAll();
		assert.equal(all.length, 1);
		assert.equal(all[0].groupId, groupId);
	});

	it("creates, matches, lists, and deletes triggers", async () => {
		const groupId = -1001710797375;
		await Trigger.createNew(groupId, "чилл", 406586, false, false);
		await Trigger.createNew(groupId, "delete-me", null, true);

		const list = await Trigger.getForGroup(groupId);
		assert.equal(list.length, 2);
		assert.equal(list[0].keyword, "чилл");
		assert.equal(list[0].originalMessageId, 406586);
		assert.equal(list[0].deleteTrigger, false);
		assert.equal(list[1].deleteTrigger, true);
		assert.equal(list[1].regexTrigger, false);

		const match = await Trigger.triggerResponse(groupId, "полный ЧИЛЛ сегодня");
		assert.equal(match.error, false);
		assert.equal(match.data.originalMessageId, 406586);

		const removed = await Trigger.removeOne(groupId, "чилл");
		assert.equal(removed.deletedCount, 1);
		assert.equal((await Trigger.getForGroup(groupId)).length, 1);
	});

	it("creates reminders and updates subscribers", async () => {
		const reminder = await Reminder.create({
			reminderId: 1001,
			notification: "Standup",
			date: "2099-01-01T10:00:00.000Z",
			subscribers: [111],
			chatId: -1001710797375,
		});
		assert.deepEqual(reminder.subscribers, [111]);

		const added = await reminder.updateSubscriber(222, true);
		assert.deepEqual(added, { error: false, data: 2 });

		const loaded = await Reminder.getOne("1001");
		assert.deepEqual(
			loaded.subscribers.sort((a, b) => a - b),
			[111, 222],
		);

		const removed = await loaded.updateSubscriber(111, false);
		assert.deepEqual(removed, { error: false, data: 1 });

		await Reminder.deleteOne({ reminderId: 1001 });
		assert.equal(await Reminder.getOne(1001), null);
	});

	it("creates, loads, updates, and deletes polls", async () => {
		await Poll.create({
			pollId: "poll-123",
			chatId: -1001710797375,
			targetId: 12345,
			messageId: 77,
			ban: true,
		});

		const poll = await Poll.getOne("poll-123");
		assert.equal(poll.pollId, "poll-123");
		assert.equal(poll.ban, true);

		await poll.updateData({ ban: false });
		assert.equal((await Poll.getOne("poll-123")).ban, false);

		await Poll.deleteOne({ pollId: "poll-123" });
		assert.equal(await Poll.getOne("poll-123"), null);
	});
});
