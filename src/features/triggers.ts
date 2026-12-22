import { Composer, GrammyError } from "grammy";
import {
	getTriggersForGroup,
	matchTrigger,
	removeTriggerById,
	removeTriggerByKeyword,
	type TriggerRecord,
	upsertTrigger,
} from "../db/triggers.ts";
import {
	editRich,
	escapeHtml,
	getMessageThreadId,
	getReplyToMessage,
	isAdminOrCreator,
	isGroupChat,
	type RichMessagePayload,
	replyRich,
	richHtml,
	threadOption,
} from "../rich.ts";

function formatTriggerRow(trigger: TriggerRecord): string {
	const flags = [
		trigger.caseSensitive ? "🔠" : "",
		trigger.deleteTrigger ? "🗑" : "",
		trigger.regexTrigger ? "®️" : "",
	]
		.filter(Boolean)
		.join(" ");
	const suffix = flags ? ` ${flags}` : "";
	return `<p>· <code>${escapeHtml(trigger.keyword)}</code>${suffix}  <tg-button type="callback_data" style="danger" data="bind:del:${trigger.id}">Delete</tg-button></p>`;
}

export function buildBindingsRichMessage(groupId: number): RichMessagePayload {
	const triggers = getTriggersForGroup(groupId);
	if (triggers.length === 0) {
		return richHtml("<h2>🔗 Bindings</h2>\n<p>😶 Bindings not found.</p>", {
			skipEntityDetection: true,
		});
	}
	return richHtml(
		`<h2>🔗 Bindings (${triggers.length})</h2>\n${triggers.map(formatTriggerRow).join("\n")}`,
		{ skipEntityDetection: true },
	);
}

export const triggersCommandsComposer = new Composer();

triggersCommandsComposer.hears(
	/^\/bind_delete(?:@\w+)?\s+(-s\s+)?([\s\S]+)$/,
	async (ctx) => {
		if (!ctx.chat || !ctx.from) {
			return;
		}
		if (!(await isAdminOrCreator(ctx))) {
			await replyRich(ctx, richHtml("<p>😤 You don't have enough rights.</p>"));
			return;
		}
		const caseSensitive = ctx.match[1] === "-s ";
		const keyword = ctx.match[2]?.trim() ?? "";
		if (!keyword) {
			return;
		}
		upsertTrigger(ctx.chat.id, keyword, null, caseSensitive, false);
		await replyRich(
			ctx,
			richHtml(`<p>✍️ «${escapeHtml(keyword)}» binding added (🗑)</p>`, {
				skipEntityDetection: true,
			}),
		);
	},
);

triggersCommandsComposer.hears(
	/^\/bind(?:@\w+)?\s+((?:-[rs]\s+)*)([\s\S]+)$/,
	async (ctx) => {
		if (!ctx.chat || !ctx.from) {
			return;
		}
		if (!(await isAdminOrCreator(ctx))) {
			await replyRich(ctx, richHtml("<p>😤 You don't have enough rights.</p>"));
			return;
		}
		const originalMessageId = getReplyToMessage(ctx)?.message_id;
		if (!originalMessageId) {
			await replyRich(
				ctx,
				richHtml("<p>🤔 Reply message is not specified.</p>"),
			);
			return;
		}
		const flags = ctx.match[1] ?? "";
		const regexTrigger = flags.includes("-r ");
		const caseSensitive = flags.includes("-s ");
		const keyword = ctx.match[2]?.trim() ?? "";
		if (!keyword) {
			return;
		}
		if (regexTrigger) {
			try {
				new RegExp(keyword, caseSensitive ? "" : "i");
			} catch (error) {
				await replyRich(
					ctx,
					richHtml(`<p>🤬 RegExp error: ${escapeHtml(String(error))}</p>`, {
						skipEntityDetection: true,
					}),
				);
				return;
			}
		}
		upsertTrigger(
			ctx.chat.id,
			keyword,
			originalMessageId,
			caseSensitive,
			regexTrigger,
		);
		await replyRich(
			ctx,
			richHtml(`<p>✍️ «${escapeHtml(keyword)}» binding added.</p>`, {
				skipEntityDetection: true,
			}),
		);
	},
);

triggersCommandsComposer.command("unbind", async (ctx) => {
	if (!ctx.chat || !ctx.from) {
		return;
	}
	if (!(await isAdminOrCreator(ctx))) {
		await replyRich(ctx, richHtml("<p>😤 You don't have enough rights.</p>"));
		return;
	}
	const keyword = ctx.match.trim();
	if (!keyword) {
		await replyRich(
			ctx,
			richHtml("<p>Usage: <code>/unbind keyword</code></p>", {
				skipEntityDetection: true,
			}),
		);
		return;
	}
	const removed = removeTriggerByKeyword(ctx.chat.id, keyword);
	if (!removed) {
		await replyRich(
			ctx,
			richHtml(`<p>🤔 «${escapeHtml(keyword)}» binding not found.</p>`, {
				skipEntityDetection: true,
			}),
		);
		return;
	}
	await replyRich(
		ctx,
		richHtml(`<p>🗑 «${escapeHtml(keyword)}» binding removed.</p>`, {
			skipEntityDetection: true,
		}),
	);
});

triggersCommandsComposer.command("bindings", async (ctx) => {
	if (!ctx.chat) {
		return;
	}
	await replyRich(ctx, buildBindingsRichMessage(ctx.chat.id));
});

triggersCommandsComposer.callbackQuery(/^bind:del:(\d+)$/, async (ctx) => {
	if (!ctx.chat || !ctx.from) {
		await ctx.answerCallbackQuery();
		return;
	}
	if (!(await isAdminOrCreator(ctx))) {
		await ctx.answerCallbackQuery({
			text: "Only admins can delete bindings.",
			show_alert: true,
		});
		return;
	}
	const triggerId = Number(ctx.match[1]);
	const removed = removeTriggerById(ctx.chat.id, triggerId);
	await ctx.answerCallbackQuery({
		text: removed ? `Removed "${removed.keyword}"` : "Binding already removed.",
	});
	await editRich(ctx, buildBindingsRichMessage(ctx.chat.id));
});

export const triggersMatcherComposer = new Composer();

triggersMatcherComposer.on("message:text", async (ctx, next) => {
	if (!isGroupChat(ctx) || !ctx.chat) {
		await next();
		return;
	}
	const trigger = matchTrigger(ctx.chat.id, ctx.msg.text);
	if (!trigger) {
		await next();
		return;
	}

	const threadId = getMessageThreadId(ctx);
	if (trigger.deleteTrigger || trigger.originalMessageId === null) {
		try {
			await ctx.deleteMessage();
		} catch {}
		return;
	}

	try {
		await ctx.api.copyMessage(
			ctx.chat.id,
			ctx.chat.id,
			trigger.originalMessageId,
			{
				...threadOption(threadId),
				reply_parameters: {
					message_id: ctx.msg.message_id,
					allow_sending_without_reply: true,
				},
			},
		);
	} catch (error) {
		if (
			error instanceof GrammyError &&
			error.description.includes("message to copy not found")
		) {
			removeTriggerByKeyword(ctx.chat.id, trigger.keyword);
			await replyRich(
				ctx,
				richHtml(
					`<p>Original trigger response message was deleted, so trigger <code>${escapeHtml(trigger.keyword)}</code> has been removed.</p>`,
					{ skipEntityDetection: true },
				),
			);
			return;
		}
		console.error("Can't send bound trigger message:", error);
	}
});
