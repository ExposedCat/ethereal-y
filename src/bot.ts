import { autoRetry } from "@grammyjs/auto-retry";
import { Bot } from "grammy";
import { addUserToGroup, removeUserFromGroup } from "./db/groups.ts";
import { upsertUser } from "./db/users.ts";
import {
	markMemberActive,
	markMemberRemoved,
	mentionsCommandsComposer,
	mentionsMatcherComposer,
} from "./features/mentions.ts";
import { moderationComposer } from "./features/moderation.ts";
import { photoComposer } from "./features/photo.ts";
import { remindersComposer } from "./features/reminders.ts";
import { textToolsComposer } from "./features/text-tools.ts";
import {
	triggersCommandsComposer,
	triggersMatcherComposer,
} from "./features/triggers.ts";
import { isGroupChat, replyRich, richHtml } from "./rich.ts";

export const BOT_COMMANDS = [
	{ command: "groups", description: "List & manage tag groups" },
	{ command: "add_group", description: "Create or update a tag group" },
	{ command: "del_group", description: "Delete a tag group" },
	{ command: "bindings", description: "List chat triggers" },
	{ command: "bind", description: "Bind trigger to replied message" },
	{ command: "unbind", description: "Remove a trigger" },
	{ command: "reminder", description: "Schedule a reminder" },
	{ command: "cron", description: "Schedule a recurring reminder" },
	{ command: "pair", description: "Pick pair of the day" },
	{ command: "re", description: "RegExp replace on replied message" },
	{ command: "do", description: "Roleplay action" },
	{ command: "anon", description: "Send anonymous message" },
	{ command: "voteban", description: "Start a vote to ban user" },
	{ command: "votemute", description: "Start a vote to mute user" },
	{ command: "mute", description: "Mute replied user" },
	{ command: "unmute", description: "Remove restrictions from user" },
	{ command: "ban", description: "Ban replied user" },
	{ command: "help", description: "Show help" },
];

export function createBot(botToken: string): Bot {
	const bot = new Bot(botToken);
	bot.api.config.use(autoRetry());

	bot.catch((error) => {
		console.error(
			`Error handling update ${error.ctx.update.update_id}:`,
			error.error,
		);
	});

	bot.use(async (ctx, next) => {
		if (ctx.from && !ctx.from.is_bot) {
			upsertUser(ctx.from.id, ctx.from.first_name, ctx.from.username ?? null);
			if (isGroupChat(ctx) && ctx.chat) {
				const chatTitle = "title" in ctx.chat ? ctx.chat.title : undefined;
				addUserToGroup(ctx.chat.id, ctx.from.id, chatTitle);
				markMemberActive(ctx.chat.id, ctx.from.id);
			}
		}
		await next();
	});

	bot.on("message:left_chat_member", async (ctx) => {
		if (!isGroupChat(ctx) || !ctx.chat) {
			return;
		}
		const leftUser = ctx.msg.left_chat_member;
		removeUserFromGroup(ctx.chat.id, leftUser.id);
		markMemberRemoved(ctx.chat.id, leftUser.id);
	});

	bot.on("chat_member", async (ctx) => {
		if (!isGroupChat(ctx) || !ctx.chat) {
			return;
		}
		const { user, status } = ctx.chatMember.new_chat_member;
		if (status === "left" || status === "kicked") {
			removeUserFromGroup(ctx.chat.id, user.id);
			markMemberRemoved(ctx.chat.id, user.id);
		} else if (!user.is_bot) {
			upsertUser(user.id, user.first_name, user.username ?? null);
			const chatTitle = "title" in ctx.chat ? ctx.chat.title : undefined;
			addUserToGroup(ctx.chat.id, user.id, chatTitle);
			markMemberActive(ctx.chat.id, user.id);
		}
	});

	bot.use(moderationComposer);
	bot.use(remindersComposer);
	bot.use(photoComposer);
	bot.use(textToolsComposer);
	bot.use(triggersCommandsComposer);
	bot.use(mentionsCommandsComposer);
	bot.use(mentionsMatcherComposer);
	bot.use(triggersMatcherComposer);

	bot.on("message:text", async (ctx) => {
		if (!isGroupChat(ctx)) {
			await replyRich(ctx, richHtml("<p>🤔 Unknown command. Try /help.</p>"));
		}
	});

	return bot;
}
