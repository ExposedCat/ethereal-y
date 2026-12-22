import stream from "node:stream";
import vm from "node:vm";
import { Composer, type Context } from "grammy";
import { firstMatch, matches } from "super-regex";
import { creatorId } from "../config.ts";
import { roleplayReplacements } from "../data/replacements.ts";
import { getAllGroupIds, setGroupLastPair, upsertGroup } from "../db/groups.ts";
import { getUsersByIds, upsertUser } from "../db/users.ts";
import {
	escapeHtml,
	getReplyToMessage,
	isGroupChat,
	replyRich,
	richHtml,
	richParagraphs,
} from "../rich.ts";

const HELP_HTML = `<h2>✨ Ethereal Y</h2>
<p><b>Mentions &amp; Tag Groups</b><br>· <code>@all</code> — ping active chat members<br>· <code>/groups</code> — view &amp; manage chat tag groups<br>· <code>/add_group name @user1 @user2</code> — create or update a tag group<br>· <code>@name</code> — ping members of a tag group</p>
<p><b>Bindings</b><br>· <code>/bind [-r] [-s] keyword</code> (reply) — bind response<br>· <code>/bind_delete [-s] keyword</code> — auto-delete trigger<br>· <code>/bindings</code> — list &amp; delete bindings<br>· <code>/unbind keyword</code> — remove binding</p>
<p><b>Reminders</b><br>· <code>+1d2h30m text</code> — quick reminder<br>· <code>/reminder 31.01 12:00 text</code> — scheduled reminder<br>· <code>/cron 30 9 * * 1-5 text</code> — recurring reminder</p>
<p><b>Tools &amp; Moderation</b><br>· <code>/re /pattern/replacement/</code> (reply), <code>/do</code>, <code>/anon</code>, <code>/pair</code>, <code>/ua_frame</code> (photo)<br>· <code>/mute</code>, <code>/unmute</code>, <code>/ban</code>, <code>/voteban</code>, <code>/votemute</code></p>
<tg-button-row>
<tg-button type="url" style="primary" url="https://github.com/ExposedCat/ethereal-y">Source code</tg-button>
<tg-button type="url" url="https://github.com/ExposedCat/ethereal-y/blob/main/README.md">Reference</tg-button>
</tg-button-row>
<footer>Created by @ExposedCatDev</footer>`;

function applyRoleplay(text: string, name: string): string {
	let result = text;
	const ending = "(?=[^А-ЯЁа-яё*]|$)";
	for (const [from, to] of roleplayReplacements) {
		result = result.replace(new RegExp(from + ending, "gi"), to);
	}
	result = result.replace(/(?<=[А-ЯЁа-яё])\*(?=\s|\n|$)/g, "");
	return `${escapeHtml(name)}: *${escapeHtml(result)}*`;
}

function applyRegexReplace(
	spec: string,
	targetText: string,
): { ok: true; value: string } | { ok: false; error: string } {
	const parser = /(?:([gim]{0,3}))?\/(.+)\/((?:.|)+?)\/$/gm;
	const parsed = [...matches(parser, spec, { timeout: 3_000 })];
	if (parsed.length === 0) {
		return { ok: false, error: "🤯 Invalid syntax." };
	}

	let replaced = targetText;
	for (const { groups } of parsed) {
		const flags = groups[0] ?? "";
		const pattern = groups[1] ?? "";
		const replacement = groups[2] ?? "";
		try {
			const replacer = new RegExp(pattern, flags);
			const found = firstMatch(replacer, replaced, { timeout: 5_000 });
			if (found !== undefined) {
				replaced = replaced.replace(replacer, replacement);
			}
		} catch (error) {
			return {
				ok: false,
				error: `🤬 RegExp error: ${escapeHtml(String(error))}`,
			};
		}
	}
	return { ok: true, value: replaced };
}

function executeInUnsafeVM(
	code: string,
	ctx: Context,
): { stdout: string; stderr: string; critical: string } {
	const result = { stdout: "", stderr: "", critical: "" };
	try {
		const createWriter =
			(type: "stdout" | "stderr") =>
			(
				chunk: Buffer | string,
				_encoding: BufferEncoding,
				callback: () => void,
			) => {
				result[type] += chunk.toString();
				callback();
			};

		const stdoutStream = new stream.Writable({ write: createWriter("stdout") });
		const stderrStream = new stream.Writable({ write: createWriter("stderr") });
		const sandbox = {
			ctx,
			console: new console.Console(stdoutStream, stderrStream),
		};

		new vm.Script(code).runInNewContext(sandbox);
		return result;
	} catch (error) {
		result.critical = error instanceof Error ? error.message : String(error);
		return result;
	}
}

function pickRandom<T>(items: readonly T[]): T {
	return items[Math.floor(Math.random() * items.length)] as T;
}

export const textToolsComposer = new Composer();

textToolsComposer.command(["start", "help"], async (ctx) => {
	await replyRich(ctx, richHtml(HELP_HTML, { skipEntityDetection: true }));
});

textToolsComposer.command("do", async (ctx) => {
	if (!ctx.from) {
		return;
	}
	const actionText = ctx.match.trim();
	if (!actionText) {
		return;
	}
	await replyRich(
		ctx,
		richHtml(`<p>${applyRoleplay(actionText, ctx.from.first_name)}</p>`),
	);
	try {
		await ctx.deleteMessage();
	} catch {}
});

textToolsComposer.command("re", async (ctx) => {
	const reply = getReplyToMessage(ctx);
	const replyText = reply?.text ?? reply?.caption;
	if (!reply || !replyText) {
		await replyRich(ctx, richHtml("<p>🤔 Reply message is not specified.</p>"));
		return;
	}
	const result = applyRegexReplace(ctx.match, replyText);
	if (!result.ok) {
		await replyRich(ctx, richHtml(`<p>${result.error}</p>`));
		return;
	}
	if (!result.value) {
		await replyRich(
			ctx,
			richHtml("<p>🤯 RegExp error: Result message text is empty.</p>"),
		);
		return;
	}
	await replyRich(
		ctx,
		richParagraphs(escapeHtml(result.value)),
		reply.message_id,
	);
});

textToolsComposer.command("anon", async (ctx) => {
	const text = ctx.match.trim();
	if (!text) {
		return;
	}
	await replyRich(ctx, richHtml(`<p>Someone: «${escapeHtml(text)}»</p>`));
	try {
		await ctx.deleteMessage();
	} catch {}
});

textToolsComposer.command("pair", async (ctx) => {
	if (!isGroupChat(ctx) || !ctx.chat) {
		return;
	}
	const chatTitle = "title" in ctx.chat ? ctx.chat.title : undefined;
	const group = upsertGroup(ctx.chat.id, chatTitle);
	if (group.users.length < 2) {
		return;
	}

	const emoji = pickRandom(["❤️", "💚", "💙", "💛"]);
	const today = new Date();
	if (group.lastPair.date.toDateString() !== today.toDateString()) {
		const firstId = pickRandom(group.users);
		let secondId = pickRandom(group.users);
		while (secondId === firstId) {
			secondId = pickRandom(group.users);
		}
		const users = getUsersByIds([firstId, secondId]);
		if (users.length === 2) {
			const [first, second] = users;
			if (!first || !second) {
				return;
			}
			const link = (user: typeof first) =>
				`<a href="tg://user?id=${user.userId}">${escapeHtml(user.name)}</a>`;
			await replyRich(
				ctx,
				richHtml(
					`<p>Pair of the day is...</p><p>${link(first)} + ${link(second)} ${emoji}</p>`,
				),
			);
			setGroupLastPair(ctx.chat.id, today, first.userId, second.userId);
		}
		return;
	}

	const users = getUsersByIds([
		group.lastPair.firstUserId,
		group.lastPair.secondUserId,
	]);
	if (users.length === 2) {
		const [first, second] = users;
		if (!first || !second) {
			return;
		}
		await replyRich(
			ctx,
			richHtml(
				`<p>Pair of the day was already declared!</p><p>${escapeHtml(first.name)} + ${escapeHtml(second.name)} ${emoji}</p>`,
			),
		);
	}
});

textToolsComposer.command("broadcast", async (ctx) => {
	if (!ctx.from || !ctx.chat) {
		return;
	}
	const user = upsertUser(
		ctx.from.id,
		ctx.from.first_name,
		ctx.from.username ?? null,
	);
	if (!user.fullRights) {
		await replyRich(ctx, richHtml("<p>😤 You don't have enough rights.</p>"));
		return;
	}
	const originalMessageId = getReplyToMessage(ctx)?.message_id;
	if (!originalMessageId) {
		await replyRich(ctx, richHtml("<p>🤔 Reply message is not specified.</p>"));
		return;
	}
	const groupIds = getAllGroupIds();
	let sent = 0;
	for (const groupId of groupIds) {
		try {
			await ctx.api.copyMessage(groupId, ctx.chat.id, originalMessageId);
			sent++;
		} catch {}
	}
	await replyRich(
		ctx,
		richHtml(
			sent > 0
				? `<p>📩 Message sent to ${sent} groups.</p>`
				: "<p>😶 No groups found or couldn't send messages to any.</p>",
		),
	);
});

textToolsComposer.hears(/^!js\s+([\s\S]+)$/, async (ctx) => {
	if (ctx.from?.id !== creatorId) {
		return;
	}
	const code = ctx.match[1] ?? "";
	const { stdout, stderr, critical } = executeInUnsafeVM(code, ctx);
	const block = (label: string, content: string) =>
		`<pre><code class="language-${label}">${escapeHtml(content.trim() || " ")}</code></pre>`;
	const html = `${block("stdout", stdout)}\n${block("stderr", stderr)}${
		critical ? `\n${block("critical", critical)}` : ""
	}`;
	await replyRich(ctx, richHtml(html, { skipEntityDetection: true }));
});
