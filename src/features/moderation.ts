import { type Api, Composer, type Context } from "grammy";
import type { ChatPermissions } from "grammy/types";
import { captchaDelayMs } from "../config.ts";
import { addUserToGroup, isUserInGroup, upsertGroup } from "../db/groups.ts";
import { createPollRecord, deletePoll, getPoll } from "../db/polls.ts";
import { upsertUser } from "../db/users.ts";
import {
	editRich,
	escapeHtml,
	getReplyToMessage,
	isAdminOrCreator,
	isGroupChat,
	replyRich,
	richHtml,
} from "../rich.ts";
import { markMemberActive } from "./mentions.ts";

const UNRESTRICTED_PERMISSIONS: ChatPermissions = {
	can_send_messages: true,
	can_send_audios: true,
	can_send_documents: true,
	can_send_photos: true,
	can_send_videos: true,
	can_send_video_notes: true,
	can_send_voice_notes: true,
	can_send_polls: true,
	can_send_other_messages: true,
	can_add_web_page_previews: true,
	can_invite_users: true,
};

type RestrictionAction = "mute" | "ban" | "unmute";

async function applyRestriction(
	api: Api,
	chatId: number,
	userId: number,
	action: RestrictionAction,
	minutes = 0,
): Promise<{ ok: true; name: string } | { ok: false; reason: string }> {
	try {
		const member = await api.getChatMember(chatId, userId);
		if (member.status !== "member" && member.status !== "restricted") {
			return {
				ok: false,
				reason: "🤨 Can't change permissions of this user.",
			};
		}
		if (action === "mute") {
			const untilDate =
				minutes > 0 ? Math.round((Date.now() + minutes * 60_000) / 1000) : 0;
			await api.restrictChatMember(
				chatId,
				userId,
				{ can_send_messages: false },
				untilDate ? { until_date: untilDate } : undefined,
			);
		} else if (action === "ban") {
			await api.banChatMember(chatId, userId);
		} else {
			await api.restrictChatMember(chatId, userId, UNRESTRICTED_PERMISSIONS);
		}
		return { ok: true, name: member.user.first_name };
	} catch {
		return { ok: false, reason: "🤯 Bot doesn't have enough rights." };
	}
}

async function handleRestrictCommand(
	ctx: Context,
	action: RestrictionAction,
	rawMinutes: string,
): Promise<void> {
	if (!isGroupChat(ctx) || !ctx.chat) {
		return;
	}
	if (!(await isAdminOrCreator(ctx))) {
		await replyRich(ctx, richHtml("<p>😤 You don't have enough rights.</p>"));
		return;
	}
	const reply = getReplyToMessage(ctx);
	const targetUserId = reply?.from?.id;
	if (!targetUserId) {
		await replyRich(ctx, richHtml("<p>🤔 Reply message is not specified.</p>"));
		return;
	}

	const minutes = Number(rawMinutes.trim()) || 0;
	const result = await applyRestriction(
		ctx.api,
		ctx.chat.id,
		targetUserId,
		action,
		minutes,
	);
	if (!result.ok) {
		await replyRich(ctx, richHtml(`<p>${result.reason}</p>`));
		return;
	}

	const escapedName = escapeHtml(result.name);
	if (action === "mute") {
		const duration =
			minutes > 0 && minutes < 527_040 ? `${minutes} minute(s)` : "forever";
		await replyRich(
			ctx,
			richHtml(`<p>💢 ${escapedName} restricted for ${duration}.</p>`),
		);
	} else if (action === "ban") {
		await replyRich(ctx, richHtml(`<p>💢 ${escapedName} banned.</p>`));
	} else {
		await replyRich(
			ctx,
			richHtml(`<p>😇 All restrictions removed for ${escapedName}.</p>`),
		);
	}
}

export const moderationComposer = new Composer();

moderationComposer.command("mute", (ctx) =>
	handleRestrictCommand(ctx, "mute", ctx.match),
);
moderationComposer.command("ban", (ctx) =>
	handleRestrictCommand(ctx, "ban", ""),
);
moderationComposer.command("unmute", (ctx) =>
	handleRestrictCommand(ctx, "unmute", ""),
);

moderationComposer.command(["voteban", "votemute"], async (ctx) => {
	if (!isGroupChat(ctx) || !ctx.chat) {
		return;
	}
	const reply = getReplyToMessage(ctx);
	if (!reply?.from) {
		await replyRich(ctx, richHtml("<p>🤔 Reply message is not specified.</p>"));
		return;
	}
	const ban = ctx.msg.text.startsWith("/voteban");
	const target = reply.from;
	try {
		const sent = await ctx.replyWithPoll(
			`Vote to ${ban ? "ban" : "mute"} ${target.first_name}`,
			["Yes", "No"],
			{ is_anonymous: false },
		);
		createPollRecord({
			pollId: sent.poll.id,
			chatId: ctx.chat.id,
			targetId: target.id,
			messageId: sent.message_id,
			ban,
		});
	} catch (error) {
		console.error("Can't start vote poll:", error);
	}
});

moderationComposer.on("poll", async (ctx) => {
	const poll = getPoll(ctx.poll.id);
	if (!poll) {
		return;
	}
	const yesVotes = ctx.poll.options[0]?.voter_count ?? 0;
	try {
		const membersCount = await ctx.api.getChatMemberCount(poll.chatId);
		const requiredVotes = Math.max(1, Math.floor(membersCount * 0.3));
		if (yesVotes < requiredVotes) {
			return;
		}
		deletePoll(poll.pollId);
		await ctx.api.stopPoll(poll.chatId, poll.messageId);
		if (poll.ban) {
			await ctx.api.banChatMember(poll.chatId, poll.targetId);
		} else {
			await ctx.api.restrictChatMember(poll.chatId, poll.targetId, {
				can_send_messages: false,
			});
		}
	} catch (error) {
		console.error("Can't apply poll action:", error);
	}
});

moderationComposer.on("message:new_chat_members", async (ctx) => {
	if (!isGroupChat(ctx) || !ctx.chat || !ctx.from) {
		return;
	}
	const chatTitle = "title" in ctx.chat ? ctx.chat.title : undefined;
	upsertGroup(ctx.chat.id, chatTitle);
	const newMembers = ctx.msg.new_chat_members;
	const firstNew = newMembers[0];
	if (!firstNew) {
		return;
	}
	const isInvited = firstNew.id !== ctx.from.id;

	for (const newMember of newMembers) {
		if (newMember.id === ctx.me.id || newMember.is_bot) {
			continue;
		}
		upsertUser(newMember.id, newMember.first_name, newMember.username ?? null);
		const alreadyRegistered = isUserInGroup(ctx.chat.id, newMember.id);
		const greetingText = `👋 Hello, <a href="tg://user?id=${newMember.id}">${escapeHtml(newMember.first_name)}</a>!`;

		if (isInvited || alreadyRegistered) {
			await replyRich(ctx, richHtml(`<p>${greetingText}</p>`));
			addUserToGroup(ctx.chat.id, newMember.id, chatTitle);
			markMemberActive(ctx.chat.id, newMember.id);
			continue;
		}

		const greeting = await replyRich(
			ctx,
			richHtml(
				`<p>${greetingText}</p>\n<tg-button-row><tg-button type="callback_data" style="primary" data="captcha:${newMember.id}">I am not a robot</tg-button></tg-button-row>`,
			),
		);
		const muted = await applyRestriction(
			ctx.api,
			ctx.chat.id,
			newMember.id,
			"mute",
		);
		if (!muted.ok) {
			continue;
		}
		const chatId = ctx.chat.id;
		const greetingId = greeting.message_id;
		const memberId = newMember.id;
		const timer = setTimeout(async () => {
			if (isUserInGroup(chatId, memberId)) {
				return;
			}
			try {
				await ctx.api.deleteMessage(chatId, greetingId);
				await ctx.api.banChatMember(chatId, memberId);
			} catch {}
		}, captchaDelayMs);
		timer.unref();
	}
});

moderationComposer.callbackQuery(/^captcha[:_](\d+)$/, async (ctx) => {
	if (!ctx.chat || !ctx.from) {
		await ctx.answerCallbackQuery();
		return;
	}
	const expectedUserId = Number(ctx.match[1]);
	if (expectedUserId !== ctx.from.id) {
		await ctx.answerCallbackQuery({
			text: "This captcha is for another user.",
			show_alert: true,
		});
		return;
	}
	try {
		await ctx.api.restrictChatMember(
			ctx.chat.id,
			ctx.from.id,
			UNRESTRICTED_PERMISSIONS,
		);
	} catch {}
	addUserToGroup(ctx.chat.id, ctx.from.id);
	markMemberActive(ctx.chat.id, ctx.from.id);
	await editRich(
		ctx,
		richHtml(
			`<p>👋 Welcome, <a href="tg://user?id=${ctx.from.id}">${escapeHtml(ctx.from.first_name)}</a>! ✅</p>`,
		),
	);
	await ctx.answerCallbackQuery({ text: "Verified!" });
});
