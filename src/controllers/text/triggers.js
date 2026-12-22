import { creatorId } from "../../config/manifest.js";
import { Errors } from "../../entities/errors.js";
import {
	getReplyToMessage,
	threadExtra,
} from "../../services/extensions/context.js";
import {
	addTrigger,
	getTriggers,
	isValidRegexTrigger,
	removeOneTrigger,
	triggerResponse,
} from "../../services/handlers/text/trigger.js";
import { getRights } from "../../services/rules.js";
import { texts } from "../../static/texts.js";

// TODO: Add ability to restrict triggers to be managed only
// by group admins and make it configurable via group settings

async function addDeleteTriggerCommand(ctx) {
	const { isAdmin } = await getRights(ctx.telegram, ctx.chat.id, ctx.from.id);
	if (!isAdmin && ctx.from.id !== creatorId) {
		await ctx.text(texts.errors.notEnoughUserRights);
		return;
	}
	const caseSensitive = ctx.match[1] === "-s ";
	const keyword = ctx.match[2];
	const { error, data } = await addTrigger(
		ctx.chat.id,
		keyword,
		null,
		caseSensitive,
	);
	if (error) {
		switch (data) {
			default: {
				return await ctx.text(texts.errors.unknownError);
			}
		}
	} else {
		await ctx.text(texts.success.triggerAdded(keyword, true));
	}
}

async function addTriggerCommand(ctx) {
	const { isAdmin } = await getRights(ctx.telegram, ctx.chat.id, ctx.from.id);
	if (!isAdmin && ctx.from.id !== creatorId) {
		await ctx.text(texts.errors.notEnoughUserRights);
		return;
	}
	const originalMessageId = getReplyToMessage(ctx)?.message_id;
	if (!originalMessageId) {
		return await ctx.text(texts.errors.noReply);
	}
	const flag = (icon) => ctx.match[1].includes(`-${icon} `);
	const regexTrigger = flag("r");
	const keyword = ctx.match[2];
	if (regexTrigger) {
		const { error } = isValidRegexTrigger(keyword);
		if (error !== null) {
			return await ctx.text(texts.errors.regexpError(error));
		}
	}
	const caseSensitive = flag("s");
	const { error, data } = await addTrigger(
		ctx.chat.id,
		keyword,
		originalMessageId,
		caseSensitive,
		regexTrigger,
	);
	if (error) {
		switch (data) {
			default: {
				return await ctx.text(texts.errors.unknownError);
			}
		}
	} else {
		await ctx.text(texts.success.triggerAdded(keyword));
	}
}

async function removeTriggerCommand(ctx) {
	const { isAdmin } = await getRights(ctx.telegram, ctx.chat.id, ctx.from.id);
	if (!isAdmin && ctx.from.id !== creatorId) {
		await ctx.text(texts.errors.notEnoughUserRights);
		return;
	}
	const keyword = ctx.rawData;
	const { error, data } = await removeOneTrigger(ctx.chat.id, keyword);
	if (error) {
		switch (data) {
			case Errors.bindingNotFound: {
				return await ctx.text(texts.errors.bindingNotFound(keyword));
			}
			default: {
				return await ctx.text(texts.errors.unknownError);
			}
		}
	} else {
		await ctx.text(texts.success.triggerRemoved(keyword));
	}
}

async function getTriggersCommand(ctx) {
	const { error, data } = await getTriggers(ctx.chat.id);
	if (error) {
		switch (data) {
			default: {
				return await ctx.text(texts.errors.unknownError);
			}
		}
	} else {
		if (data.length) {
			await ctx.text(texts.success.triggerList(data));
		} else {
			await ctx.text(texts.errors.noTriggersFound);
		}
	}
}

async function processTrigger(
	chatId,
	text,
	replyMessageId,
	api,
	messageThreadId,
) {
	const { error, data: trigger } = await triggerResponse(chatId, text);
	if (error) {
		return false;
	}
	if (trigger.deleteTrigger) {
		await api.deleteMessage(chatId, replyMessageId);
	} else {
		const shouldRemove = await trigger.send(replyMessageId, messageThreadId);
		if (shouldRemove) {
			await api.sendMessage(
				chatId,
				`Original trigger response message was deleted, so trigger "${trigger.keyword}" is deleted now`,
				threadExtra(messageThreadId),
			);
			await removeOneTrigger(chatId, trigger.keyword);
		}
	}
	return true;
}

export {
	addDeleteTriggerCommand,
	addTriggerCommand,
	getTriggersCommand,
	processTrigger,
	removeOneTrigger,
	removeTriggerCommand,
};
