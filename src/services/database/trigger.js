import { firstMatch } from "super-regex";
import { getDatabase } from "../../config/database.js";
import { bot } from "../bot.js";
import { threadExtra } from "../extensions/context.js";

function mapTriggerRow(Trigger, row) {
	return new Trigger({
		id: row.id,
		groupId: row.group_id,
		originalMessageId: row.original_message_id,
		keyword: row.keyword,
		deleteTrigger: Boolean(row.delete_trigger),
		caseSensitive: Boolean(row.case_sensitive),
		regexTrigger: Boolean(row.regex_trigger),
	});
}

async function createNew(
	Trigger,
	groupId,
	keyword,
	originalMessageId,
	caseSensitive,
	regexTrigger,
) {
	const db = getDatabase();
	const numericGroupId = Number(groupId);
	const messageId =
		originalMessageId === null || originalMessageId === undefined
			? null
			: Number(originalMessageId);
	const deleteTrigger = originalMessageId === null ? 1 : 0;
	const caseFlag = caseSensitive ? 1 : 0;
	const regexFlag = regexTrigger ? 1 : 0;

	db.prepare(
		`INSERT INTO triggers (
			group_id,
			keyword,
			original_message_id,
			delete_trigger,
			case_sensitive,
			regex_trigger
		)
		VALUES (?, ?, ?, ?, ?, ?)
		ON CONFLICT(group_id, keyword) DO UPDATE SET
			original_message_id = excluded.original_message_id,
			delete_trigger = excluded.delete_trigger,
			case_sensitive = excluded.case_sensitive,
			regex_trigger = excluded.regex_trigger`,
	).run(numericGroupId, keyword, messageId, deleteTrigger, caseFlag, regexFlag);

	const row = db
		.prepare(
			`SELECT id, group_id, original_message_id, keyword, delete_trigger, case_sensitive, regex_trigger
			FROM triggers
			WHERE group_id = ? AND keyword = ?`,
		)
		.get(numericGroupId, keyword);

	return mapTriggerRow(Trigger, row);
}

async function removeOne(_Trigger, groupId, keyword) {
	const db = getDatabase();
	const result = db
		.prepare("DELETE FROM triggers WHERE group_id = ? AND keyword = ?")
		.run(Number(groupId), keyword);
	return { deletedCount: Number(result.changes) };
}

async function getForGroup(Trigger, groupId) {
	const db = getDatabase();
	const rows = db
		.prepare(
			`SELECT id, group_id, original_message_id, keyword, delete_trigger, case_sensitive, regex_trigger
			FROM triggers
			WHERE group_id = ?
			ORDER BY id ASC`,
		)
		.all(Number(groupId));

	return rows.map((row) => mapTriggerRow(Trigger, row));
}

async function triggerResponse(Trigger, groupId, text) {
	const triggers = await getForGroup(Trigger, groupId);
	for (const trigger of triggers) {
		let triggered = false;
		if (!trigger.regexTrigger) {
			let finalText = text;
			let finalKeyword = trigger.keyword;
			if (!trigger.caseSensitive) {
				finalText = finalText.toLowerCase();
				finalKeyword = finalKeyword.toLowerCase();
			}
			triggered = finalText.includes(finalKeyword);
		} else {
			const flags = trigger.caseSensitive ? "" : "i";
			const regex = new RegExp(trigger.keyword, flags);
			const match = firstMatch(regex, text, {
				timeout: 5_000,
			});
			triggered = match !== undefined;
		}
		if (triggered) {
			return {
				error: false,
				data: trigger,
			};
		}
	}
	return {
		error: true,
		data: null,
	};
}

async function sendTriggerMessage(replyMessageId, messageThreadId) {
	try {
		await bot.telegram.copyMessage(
			this.groupId,
			this.groupId,
			this.originalMessageId,
			{
				...threadExtra(messageThreadId),
				reply_to_message_id: replyMessageId,
				allow_sending_without_reply: true,
			},
		);
		return false;
	} catch (error) {
		if (error.message.includes("message to copy not found")) {
			return true;
		}
		console.error(`Can't send binded message: `);
		console.trace(error);
	}
}

export {
	createNew,
	getForGroup,
	removeOne,
	sendTriggerMessage,
	triggerResponse,
};
