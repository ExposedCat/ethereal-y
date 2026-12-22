import { type Api, type Context, GrammyError } from "grammy";
import type { InputRichMessage, Message } from "grammy/types";
import { creatorId, mentionBatchSize } from "./config.ts";
import type { UserRecord } from "./db/users.ts";

export type RichMessagePayload = InputRichMessage;

export function escapeHtml(text: string): string {
	return text
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&quot;");
}

export function richHtml(
	html: string,
	options?: { skipEntityDetection?: boolean },
): RichMessagePayload {
	return {
		html,
		...(options?.skipEntityDetection ? { skip_entity_detection: true } : {}),
	};
}

export function richParagraphs(
	text: string,
	options?: { skipEntityDetection?: boolean },
): RichMessagePayload {
	const html = text
		.split(/\n{2,}/)
		.map((paragraph) => `<p>${paragraph.replaceAll("\n", "<br>")}</p>`)
		.join("\n");
	return richHtml(html, options);
}

export function getMessageThreadId(ctx: Context): number | undefined {
	const msg = ctx.msg;
	return msg?.is_topic_message ? msg.message_thread_id : undefined;
}

export function threadOption(threadId: number | null | undefined): {
	message_thread_id?: number;
} {
	return typeof threadId === "number" ? { message_thread_id: threadId } : {};
}

export function getReplyToMessage(ctx: Context): Message | undefined {
	const message = ctx.message;
	const reply = message?.reply_to_message;
	if (
		!reply ||
		"forum_topic_created" in reply ||
		(message.is_topic_message && reply.message_id === message.message_thread_id)
	) {
		return undefined;
	}
	return reply;
}

export function isGroupChat(ctx: Context): boolean {
	return ctx.chat?.type === "group" || ctx.chat?.type === "supergroup";
}

export async function isAdminOrCreator(ctx: Context): Promise<boolean> {
	if (!ctx.from || !ctx.chat) {
		return false;
	}
	if (ctx.from.id === creatorId) {
		return true;
	}
	if (!isGroupChat(ctx)) {
		return false;
	}
	try {
		const member = await ctx.api.getChatMember(ctx.chat.id, ctx.from.id);
		return member.status === "creator" || member.status === "administrator";
	} catch {
		return false;
	}
}

export function replyRich(
	ctx: Context,
	richMessage: RichMessagePayload,
	replyToMessageId?: number,
) {
	return ctx.replyWithRichMessage(
		richMessage,
		replyToMessageId === undefined
			? undefined
			: {
					reply_parameters: {
						message_id: replyToMessageId,
						allow_sending_without_reply: true,
					},
				},
	);
}

export async function editRich(
	ctx: Context,
	richMessage: RichMessagePayload,
): Promise<void> {
	try {
		await ctx.editMessageText(richMessage);
	} catch (error) {
		if (
			error instanceof GrammyError &&
			error.error_code === 400 &&
			error.description.includes("message is not modified")
		) {
			return;
		}
		throw error;
	}
}

export function formatUserMention(user: UserRecord): string {
	if (user.username) {
		return `@${user.username}`;
	}
	const display = user.name.trim() || "user";
	return `<a href="tg://user?id=${user.userId}">${escapeHtml(display)}</a>`;
}

export function formatUserLabel(user: UserRecord): string {
	const display =
		user.name.trim() ||
		(user.username ? `@${user.username}` : String(user.userId));
	return escapeHtml(display);
}

export async function sendMentionBatches(
	api: Api,
	chatId: number,
	users: readonly UserRecord[],
	options?: {
		messageThreadId?: number | null;
		replyToMessageId?: number;
		separator?: string;
	},
): Promise<void> {
	const separator = options?.separator ?? " ";
	const replyParameters =
		options?.replyToMessageId === undefined
			? {}
			: {
					reply_parameters: {
						message_id: options.replyToMessageId,
						allow_sending_without_reply: true,
					},
				};

	for (let i = 0; i < users.length; i += mentionBatchSize) {
		const batch = users.slice(i, i + mentionBatchSize);
		const text = batch.map(formatUserMention).join(separator);
		await api.sendMessage(chatId, text, {
			parse_mode: "HTML",
			link_preview_options: { is_disabled: true },
			...threadOption(options?.messageThreadId),
			...replyParameters,
		});
	}
}
