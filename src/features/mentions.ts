import { type Api, Composer, type Context, GrammyError } from "grammy";
import { memberVerifyTtlMs } from "../config.ts";
import {
	addUserToGroup,
	removeUserFromGroup,
	upsertGroup,
} from "../db/groups.ts";
import { onDatabaseReset } from "../db/index.ts";
import {
	deleteTagGroupById,
	deleteTagGroupByName,
	getTagGroupById,
	getTagGroupMap,
	listTagGroups,
	normalizeTagGroupName,
	type TagGroup,
	toggleTagGroupMember,
	upsertTagGroup,
} from "../db/tag-groups.ts";
import {
	findUsersByUsernames,
	getUsersByIds,
	type UserRecord,
	upsertUser,
} from "../db/users.ts";
import {
	editRich,
	escapeHtml,
	formatUserLabel,
	getMessageThreadId,
	getReplyToMessage,
	isAdminOrCreator,
	isGroupChat,
	type RichMessagePayload,
	replyRich,
	richHtml,
	sendMentionBatches,
} from "../rich.ts";

const TAG_TOKEN_RE =
	/(?:^|[^\p{L}\p{N}_])@([\p{L}\p{N}_]{1,32})(?=$|[^\p{L}\p{N}_])/giu;
const VERIFY_CONCURRENCY = 10;

const activeMemberCache = new Map<string, number>();
const adminsSeededAt = new Map<number, number>();

onDatabaseReset(() => {
	activeMemberCache.clear();
	adminsSeededAt.clear();
});

function memberCacheKey(chatId: number, userId: number): string {
	return `${chatId}:${userId}`;
}

export function markMemberActive(chatId: number, userId: number): void {
	activeMemberCache.set(memberCacheKey(chatId, userId), Date.now());
}

export function markMemberRemoved(chatId: number, userId: number): void {
	activeMemberCache.delete(memberCacheKey(chatId, userId));
}

function isRecentlyVerified(chatId: number, userId: number): boolean {
	const ts = activeMemberCache.get(memberCacheKey(chatId, userId));
	return ts !== undefined && Date.now() - ts < memberVerifyTtlMs;
}

async function seedChatAdmins(api: Api, chatId: number): Promise<void> {
	const lastSeeded = adminsSeededAt.get(chatId);
	if (lastSeeded !== undefined && Date.now() - lastSeeded < memberVerifyTtlMs) {
		return;
	}
	adminsSeededAt.set(chatId, Date.now());
	try {
		const admins = await api.getChatAdministrators(chatId);
		for (const admin of admins) {
			if (admin.user.is_bot) {
				continue;
			}
			upsertUser(
				admin.user.id,
				admin.user.first_name,
				admin.user.username ?? null,
			);
			addUserToGroup(chatId, admin.user.id);
			markMemberActive(chatId, admin.user.id);
		}
	} catch {
		adminsSeededAt.delete(chatId);
	}
}

async function verifyMember(
	api: Api,
	chatId: number,
	userId: number,
): Promise<boolean> {
	try {
		const member = await api.getChatMember(chatId, userId);
		if (
			member.status === "left" ||
			member.status === "kicked" ||
			member.user.is_bot
		) {
			removeUserFromGroup(chatId, userId);
			markMemberRemoved(chatId, userId);
			return false;
		}
		upsertUser(
			member.user.id,
			member.user.first_name,
			member.user.username ?? null,
		);
		markMemberActive(chatId, userId);
		return true;
	} catch (error) {
		if (
			error instanceof GrammyError &&
			error.error_code === 400 &&
			/user not found|USER_ID_INVALID|PARTICIPANT_ID_INVALID/i.test(
				error.description,
			)
		) {
			removeUserFromGroup(chatId, userId);
			markMemberRemoved(chatId, userId);
			return false;
		}
		return true;
	}
}

export async function resolveActiveGroupMembers(
	api: Api,
	chatId: number,
	chatTitle?: string,
): Promise<UserRecord[]> {
	await seedChatAdmins(api, chatId);
	const group = upsertGroup(chatId, chatTitle);
	const unverified = group.users.filter(
		(userId) => !isRecentlyVerified(chatId, userId),
	);

	for (let i = 0; i < unverified.length; i += VERIFY_CONCURRENCY) {
		const chunk = unverified.slice(i, i + VERIFY_CONCURRENCY);
		await Promise.all(chunk.map((userId) => verifyMember(api, chatId, userId)));
	}

	const refreshed = upsertGroup(chatId, chatTitle);
	const records = getUsersByIds(refreshed.users);
	const recordById = new Map(records.map((user) => [user.userId, user]));

	return refreshed.users.map(
		(userId) =>
			recordById.get(userId) ?? {
				userId,
				name: "user",
				username: null,
				fullRights: false,
			},
	);
}

export function extractTagTokens(text: string): string[] {
	if (!text.includes("@")) {
		return [];
	}
	const tokens = new Set<string>();
	for (const match of text.matchAll(TAG_TOKEN_RE)) {
		const token = match[1];
		if (token) {
			tokens.add(token.toLowerCase());
		}
	}
	return [...tokens];
}

function renderTagGroupLine(
	group: TagGroup,
	usersById: Map<number, UserRecord>,
): string {
	const memberLabels = group.memberIds.map((userId) => {
		const user = usersById.get(userId);
		return user ? formatUserLabel(user) : String(userId);
	});
	const membersPart =
		memberLabels.length > 0 ? ` — ${memberLabels.join(", ")}` : " — empty";
	return `<p><b>@${escapeHtml(group.name)}</b> (${group.memberIds.length})${membersPart}  <tg-button type="callback_data" style="primary" data="tg:toggle:${group.id}">Join / Leave</tg-button> <tg-button type="callback_data" style="danger" data="tg:del:${group.id}">Delete</tg-button></p>`;
}

export function buildGroupsRichMessage(chatId: number): RichMessagePayload {
	const groups = listTagGroups(chatId);
	if (groups.length === 0) {
		return richHtml(
			`<h2>🏷 Tag groups</h2>
<p>No tag groups in this chat yet.</p>
<p>Create one with <code>/add_group games @alice @bob</code> or reply to someone with <code>/add_group games</code>.</p>`,
			{ skipEntityDetection: true },
		);
	}

	const allMemberIds = groups.flatMap((group) => group.memberIds);
	const usersById = new Map(
		getUsersByIds(allMemberIds).map((user) => [user.userId, user]),
	);

	const rows = groups.map((group) => renderTagGroupLine(group, usersById));
	return richHtml(
		`<h2>🏷 Tag groups</h2>
${rows.join("\n")}
<footer>Mention @name in any message to ping a group.</footer>`,
		{ skipEntityDetection: true },
	);
}

function collectAddGroupMembers(
	ctx: Context,
	rawName: string,
	argsText: string,
): { memberIds: number[]; unresolvedUsernames: string[] } {
	const memberIds = new Set<number>();
	const mentionedUsernames = new Set<string>();

	const message = ctx.message;
	if (message?.text && message.entities) {
		const cmdEnd = message.text.search(/\s/);
		const nameOffset =
			cmdEnd === -1 ? -1 : message.text.indexOf(rawName, cmdEnd);
		const membersStartOffset =
			nameOffset === -1 ? message.text.length : nameOffset + rawName.length;

		for (const entity of message.entities) {
			if (entity.offset < membersStartOffset) {
				continue;
			}
			if (entity.type === "text_mention" && !entity.user.is_bot) {
				upsertUser(
					entity.user.id,
					entity.user.first_name,
					entity.user.username ?? null,
				);
				if (ctx.chat) {
					addUserToGroup(ctx.chat.id, entity.user.id);
				}
				memberIds.add(entity.user.id);
			} else if (entity.type === "mention") {
				const raw = message.text.slice(
					entity.offset + 1,
					entity.offset + entity.length,
				);
				if (raw) {
					mentionedUsernames.add(raw.toLowerCase());
				}
			}
		}
	}

	for (const token of argsText.split(/\s+/)) {
		if (token.startsWith("@") && token.length > 1) {
			mentionedUsernames.add(token.slice(1).toLowerCase());
		}
	}

	const reply = getReplyToMessage(ctx);
	if (reply?.from && !reply.from.is_bot) {
		upsertUser(
			reply.from.id,
			reply.from.first_name,
			reply.from.username ?? null,
		);
		if (ctx.chat) {
			addUserToGroup(ctx.chat.id, reply.from.id);
		}
		memberIds.add(reply.from.id);
	}

	const resolvedByUsername = findUsersByUsernames([...mentionedUsernames]);
	const unresolvedUsernames: string[] = [];
	for (const username of mentionedUsernames) {
		const user = resolvedByUsername.get(username);
		if (user) {
			memberIds.add(user.userId);
		} else {
			unresolvedUsernames.push(`@${username}`);
		}
	}

	return {
		memberIds: [...memberIds],
		unresolvedUsernames,
	};
}

export const mentionsCommandsComposer = new Composer();

mentionsCommandsComposer.command("groups", async (ctx) => {
	if (!isGroupChat(ctx) || !ctx.chat) {
		await replyRich(
			ctx,
			richHtml("<p>🏷 Tag groups are only available in group chats.</p>"),
		);
		return;
	}
	await replyRich(ctx, buildGroupsRichMessage(ctx.chat.id));
});

mentionsCommandsComposer.command("add_group", async (ctx) => {
	if (!isGroupChat(ctx) || !ctx.chat || !ctx.from) {
		await replyRich(
			ctx,
			richHtml("<p>🏷 Tag groups are only available in group chats.</p>"),
		);
		return;
	}

	const rawArgs = ctx.match.trim();
	const [rawName = "", ...restTokens] = rawArgs.split(/\s+/);
	const name = normalizeTagGroupName(rawName);
	if (!name) {
		await replyRich(
			ctx,
			richHtml(
				`<h2>🏷 Add tag group</h2>
<p>Usage: <code>/add_group name @alice @bob</code> (or reply to a user).</p>
<p>Name may contain letters, numbers, and <code>_</code> (1–32 chars, except <code>all</code>).</p>`,
				{ skipEntityDetection: true },
			),
		);
		return;
	}

	const { memberIds, unresolvedUsernames } = collectAddGroupMembers(
		ctx,
		rawName,
		restTokens.join(" "),
	);
	const targetMembers =
		memberIds.length === 0 && unresolvedUsernames.length === 0
			? [ctx.from.id]
			: memberIds;

	const { group, created } = upsertTagGroup(
		ctx.chat.id,
		name,
		ctx.from.id,
		targetMembers,
	);
	const usersById = new Map(
		getUsersByIds(group.memberIds).map((user) => [user.userId, user]),
	);

	const unresolvedBlock =
		unresolvedUsernames.length > 0
			? `\n<p>⚠️ Unknown users: <code>${escapeHtml(unresolvedUsernames.join(", "))}</code> — ask them to send any message in this chat or tap <b>Join / Leave</b>.</p>`
			: "";

	await replyRich(
		ctx,
		richHtml(
			`<h2>${created ? "✅ Tag group created" : "✅ Tag group updated"}</h2>
${renderTagGroupLine(group, usersById)}${unresolvedBlock}`,
			{ skipEntityDetection: true },
		),
	);
});

mentionsCommandsComposer.command("del_group", async (ctx) => {
	if (!isGroupChat(ctx) || !ctx.chat || !ctx.from) {
		return;
	}
	const name = normalizeTagGroupName(ctx.match);
	if (!name) {
		await replyRich(
			ctx,
			richHtml("<p>Usage: <code>/del_group name</code></p>", {
				skipEntityDetection: true,
			}),
		);
		return;
	}
	const existing = getTagGroupMap(ctx.chat.id).get(name);
	if (!existing) {
		await replyRich(
			ctx,
			richHtml(`<p>🤔 Tag group <b>@${escapeHtml(name)}</b> not found.</p>`, {
				skipEntityDetection: true,
			}),
		);
		return;
	}
	if (existing.createdBy !== ctx.from.id && !(await isAdminOrCreator(ctx))) {
		await replyRich(
			ctx,
			richHtml(
				"<p>😤 Only the group creator or chat admins can delete this group.</p>",
			),
		);
		return;
	}
	deleteTagGroupByName(ctx.chat.id, name);
	await replyRich(
		ctx,
		richHtml(`<p>🗑 Tag group <b>@${escapeHtml(name)}</b> deleted.</p>`, {
			skipEntityDetection: true,
		}),
	);
});

mentionsCommandsComposer.callbackQuery(/^tg:toggle:(\d+)$/, async (ctx) => {
	if (!ctx.chat || !ctx.from) {
		await ctx.answerCallbackQuery();
		return;
	}
	const groupId = Number(ctx.match[1]);
	const result = toggleTagGroupMember(ctx.chat.id, groupId, ctx.from.id);
	if (!result) {
		await ctx.answerCallbackQuery({ text: "Tag group no longer exists." });
		await editRich(ctx, buildGroupsRichMessage(ctx.chat.id));
		return;
	}
	await ctx.answerCallbackQuery({
		text: result.joined
			? `Joined @${result.group.name}`
			: `Left @${result.group.name}`,
	});
	await editRich(ctx, buildGroupsRichMessage(ctx.chat.id));
});

mentionsCommandsComposer.callbackQuery(/^tg:del:(\d+)$/, async (ctx) => {
	if (!ctx.chat || !ctx.from) {
		await ctx.answerCallbackQuery();
		return;
	}
	const groupId = Number(ctx.match[1]);
	const existing = getTagGroupById(ctx.chat.id, groupId);
	if (!existing) {
		await ctx.answerCallbackQuery({ text: "Tag group already deleted." });
		await editRich(ctx, buildGroupsRichMessage(ctx.chat.id));
		return;
	}
	if (existing.createdBy !== ctx.from.id && !(await isAdminOrCreator(ctx))) {
		await ctx.answerCallbackQuery({
			text: "Only the group creator or chat admins can delete this group.",
			show_alert: true,
		});
		return;
	}
	deleteTagGroupById(ctx.chat.id, groupId);
	await ctx.answerCallbackQuery({ text: `Deleted @${existing.name}` });
	await editRich(ctx, buildGroupsRichMessage(ctx.chat.id));
});

export const mentionsMatcherComposer = new Composer();

async function handleGroupMentions(
	ctx: Context,
	text: string,
): Promise<boolean> {
	if (!isGroupChat(ctx) || !ctx.chat || !ctx.msg) {
		return false;
	}

	const tokens = extractTagTokens(text);
	if (tokens.length === 0) {
		return false;
	}

	const chatId = ctx.chat.id;
	const senderId = ctx.from?.id;
	const hasAll = tokens.includes("all");
	const tagMap = getTagGroupMap(chatId);
	const matchedTagGroups: TagGroup[] = [];

	for (const token of tokens) {
		if (token === "all") {
			continue;
		}
		const tagGroup = tagMap.get(token);
		if (tagGroup) {
			matchedTagGroups.push(tagGroup);
		}
	}

	if (!hasAll && matchedTagGroups.length === 0) {
		return false;
	}

	const recipients = new Map<number, UserRecord>();

	if (hasAll) {
		const chatTitle = "title" in ctx.chat ? ctx.chat.title : undefined;
		const activeMembers = await resolveActiveGroupMembers(
			ctx.api,
			chatId,
			chatTitle,
		);
		for (const user of activeMembers) {
			if (user.userId !== senderId) {
				recipients.set(user.userId, user);
			}
		}
	}

	if (matchedTagGroups.length > 0) {
		const memberIds = matchedTagGroups
			.flatMap((group) => group.memberIds)
			.filter((userId) => userId !== senderId && !recipients.has(userId));
		const users = getUsersByIds(memberIds);
		const userById = new Map(users.map((user) => [user.userId, user]));
		for (const userId of memberIds) {
			recipients.set(
				userId,
				userById.get(userId) ?? {
					userId,
					name: "user",
					username: null,
					fullRights: false,
				},
			);
		}
	}

	const targets = [...recipients.values()];
	if (targets.length === 0) {
		await replyRich(
			ctx,
			richHtml("<p>😶 Nobody else to mention in this group yet.</p>"),
			ctx.msg.message_id,
		);
		return true;
	}

	await sendMentionBatches(ctx.api, chatId, targets, {
		messageThreadId: getMessageThreadId(ctx),
		replyToMessageId: ctx.msg.message_id,
	});
	return true;
}

mentionsMatcherComposer.on(
	["message:text", "message:caption"],
	async (ctx, next) => {
		const text = ctx.msg.text ?? ctx.msg.caption ?? "";
		if (text.includes("@")) {
			const handled = await handleGroupMentions(ctx, text);
			if (handled) {
				return;
			}
		}
		await next();
	},
);
