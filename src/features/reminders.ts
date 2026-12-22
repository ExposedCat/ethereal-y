import { type Api, Composer } from "grammy";
import schedule from "node-schedule";
import { todayWords, tomorrowWords } from "../data/date-words.ts";
import {
	createReminderRecord,
	deleteReminder,
	getAllReminders,
	getReminder,
	type ReminderRecord,
	updateReminderSubscriber,
} from "../db/reminders.ts";
import { getUsersByIds } from "../db/users.ts";
import {
	editRich,
	escapeHtml,
	getMessageThreadId,
	type RichMessagePayload,
	replyRich,
	richHtml,
	sendMentionBatches,
	threadOption,
} from "../rich.ts";

const scheduledJobs = new Map<number, schedule.Job>();

function isIsoDateString(value: string): boolean {
	return value.length >= 20 && value[10] === "T";
}

function reminderButtonsRow(reminderId: number, count: number): string {
	return `<tg-button-row>
<tg-button type="callback_data" style="success" data="rem:sub:1:${reminderId}">➕ (${count})</tg-button>
<tg-button type="callback_data" style="danger" data="rem:sub:0:${reminderId}">➖</tg-button>
</tg-button-row>`;
}

export function buildReminderRichMessage(
	bodyHtml: string,
	reminderId: number,
	subscribersCount: number,
): RichMessagePayload {
	return richHtml(
		`<p>${bodyHtml}</p>\n${reminderButtonsRow(reminderId, subscribersCount)}`,
		{ skipEntityDetection: true },
	);
}

function parseDateTimeArguments(dateArg: string, timeArg: string): Date | null {
	const timeParts = timeArg.split(":");
	const hours = Number(timeParts[0]);
	const minutes = timeParts[1] !== undefined ? Number(timeParts[1]) : 0;
	if (
		!Number.isInteger(hours) ||
		!Number.isInteger(minutes) ||
		hours < 0 ||
		hours > 23 ||
		minutes < 0 ||
		minutes > 59
	) {
		return null;
	}

	const now = new Date();
	const normalizedDate = dateArg.toLowerCase();
	let day: number;
	let month: number;

	if (todayWords.has(normalizedDate)) {
		day = now.getDate();
		month = now.getMonth() + 1;
	} else if (tomorrowWords.has(normalizedDate)) {
		const tomorrow = new Date(
			now.getFullYear(),
			now.getMonth(),
			now.getDate() + 1,
		);
		day = tomorrow.getDate();
		month = tomorrow.getMonth() + 1;
	} else {
		const [dayStr, monthStr] = dateArg.split(".");
		day = Number(dayStr);
		month = Number(monthStr);
		if (
			!Number.isInteger(day) ||
			!Number.isInteger(month) ||
			day < 1 ||
			day > 31 ||
			month < 1 ||
			month > 12
		) {
			return null;
		}
	}

	const candidate = new Date(now.getFullYear(), month - 1, day, hours, minutes);
	if (Number.isNaN(candidate.getTime())) {
		return null;
	}
	return candidate;
}

export async function deliverReminder(
	api: Api,
	reminder: ReminderRecord,
): Promise<boolean> {
	if (reminder.subscribers.length === 0) {
		deleteReminder(reminder.reminderId);
		cancelReminderJob(reminder.reminderId);
		return true;
	}

	let success = true;
	try {
		const isRecurring = !isIsoDateString(reminder.date);
		const body = `🕓 Reminder: «${escapeHtml(reminder.notification)}»`;
		const rich = isRecurring
			? buildReminderRichMessage(
					body,
					reminder.reminderId,
					reminder.subscribers.length,
				)
			: richHtml(`<p>${body}</p>`, { skipEntityDetection: true });

		await api.sendRichMessage(
			reminder.chatId,
			rich,
			threadOption(reminder.messageThreadId),
		);

		const users = getUsersByIds(reminder.subscribers);
		await sendMentionBatches(api, reminder.chatId, users, {
			messageThreadId: reminder.messageThreadId,
			separator: ", ",
		});
	} catch (error) {
		console.error("Failed to send reminder:", error);
		success = false;
	}

	if (!success || isIsoDateString(reminder.date)) {
		deleteReminder(reminder.reminderId);
		cancelReminderJob(reminder.reminderId);
	}
	return success;
}

function cancelReminderJob(reminderId: number): void {
	const existing = scheduledJobs.get(reminderId);
	if (existing) {
		existing.cancel();
		scheduledJobs.delete(reminderId);
	}
}

export function cancelAllReminderJobs(): void {
	for (const job of scheduledJobs.values()) {
		job.cancel();
	}
	scheduledJobs.clear();
}

export function scheduleReminderRecord(
	api: Api,
	reminder: ReminderRecord,
): schedule.Job | null {
	cancelReminderJob(reminder.reminderId);
	const rule = isIsoDateString(reminder.date)
		? new Date(reminder.date)
		: reminder.date;

	const job = schedule.scheduleJob(String(reminder.reminderId), rule, () => {
		const fresh = getReminder(reminder.reminderId);
		if (fresh) {
			void deliverReminder(api, fresh);
		} else {
			cancelReminderJob(reminder.reminderId);
		}
	});
	if (job) {
		scheduledJobs.set(reminder.reminderId, job);
	}
	return job;
}

export function scheduleAllReminders(api: Api): void {
	const reminders = getAllReminders();
	for (const reminder of reminders) {
		const job = scheduleReminderRecord(api, reminder);
		if (!job) {
			deleteReminder(reminder.reminderId);
		}
	}
}

export const remindersComposer = new Composer();

remindersComposer.hears(
	/^\+(?:(\d+)d)?(?:(\d+)h)?(?:(\d+)m)?\s+([\s\S]+)$/,
	async (ctx) => {
		if (!ctx.chat || !ctx.from) {
			return;
		}
		const days = Number(ctx.match[1] ?? 0);
		const hours = Number(ctx.match[2] ?? 0);
		const minutes = Number(ctx.match[3] ?? 0);
		const notification = ctx.match[4]?.trim() ?? "";
		if (!days && !hours && !minutes) {
			return;
		}
		if (!notification) {
			return;
		}

		const targetDate = new Date(
			Date.now() + ((days * 24 + hours) * 60 + minutes) * 60_000,
		);
		const reminder = createReminderRecord({
			reminderId: ctx.chat.id + ctx.msg.message_id,
			notification,
			date: targetDate.toISOString(),
			chatId: ctx.chat.id,
			messageThreadId: getMessageThreadId(ctx) ?? null,
			subscribers: [ctx.from.id],
		});

		const job = scheduleReminderRecord(ctx.api, reminder);
		if (!job) {
			deleteReminder(reminder.reminderId);
			await replyRich(
				ctx,
				richHtml("<p>🤯 Invalid date. Specify a date in the future.</p>"),
			);
			return;
		}

		const formattedDate = targetDate.toLocaleDateString("ru-RU");
		const formattedTime = targetDate.toLocaleTimeString("ru-RU");
		await replyRich(
			ctx,
			buildReminderRichMessage(
				`✍️ You will be notified at <b>${formattedDate} ${formattedTime}</b>: «${escapeHtml(notification)}»`,
				reminder.reminderId,
				1,
			),
		);
	},
);

remindersComposer.command("reminder", async (ctx) => {
	if (!ctx.chat || !ctx.from) {
		return;
	}
	const parts = ctx.match.trim().split(/\s+/);
	const dateArg = parts[0];
	const timeArg = parts[1];
	const notification = parts.slice(2).join(" ").trim();
	if (!dateArg || !timeArg || !notification) {
		await replyRich(
			ctx,
			richHtml(
				`<h2>🕓 Reminder</h2>
<p><code>/reminder 31.01 12:00 Buy milk</code><br><code>/reminder tomorrow 09:30 Standup</code><br><code>+15m Check oven</code></p>`,
				{ skipEntityDetection: true },
			),
		);
		return;
	}

	const targetDate = parseDateTimeArguments(dateArg, timeArg);
	if (!targetDate || targetDate.getTime() <= Date.now()) {
		await replyRich(
			ctx,
			richHtml("<p>🤯 Invalid date. Specify a date in the future.</p>"),
		);
		return;
	}

	const reminder = createReminderRecord({
		reminderId: ctx.chat.id + ctx.msg.message_id,
		notification,
		date: targetDate.toISOString(),
		chatId: ctx.chat.id,
		messageThreadId: getMessageThreadId(ctx) ?? null,
		subscribers: [ctx.from.id],
	});

	const job = scheduleReminderRecord(ctx.api, reminder);
	if (!job) {
		deleteReminder(reminder.reminderId);
		await replyRich(
			ctx,
			richHtml("<p>🤯 Invalid date. Specify a date in the future.</p>"),
		);
		return;
	}

	const formattedDate = targetDate.toLocaleDateString("ru-RU");
	const formattedTime = targetDate.toLocaleTimeString("ru-RU");
	await replyRich(
		ctx,
		buildReminderRichMessage(
			`✍️ You will be notified at <b>${formattedDate} ${formattedTime}</b>: «${escapeHtml(notification)}»`,
			reminder.reminderId,
			1,
		),
	);
});

remindersComposer.command("cron", async (ctx) => {
	if (!ctx.chat || !ctx.from) {
		return;
	}
	const parts = ctx.match.trim().split(/\s+/);
	if (parts.length < 6) {
		await replyRich(
			ctx,
			richHtml(
				`<h2>🔁 Recurring reminder</h2>
<p><code>/cron 30 9 * * 1-5 Morning standup</code></p>`,
				{ skipEntityDetection: true },
			),
		);
		return;
	}

	const cronRule = parts.slice(0, 5).join(" ");
	const notification = parts.slice(5).join(" ").trim();
	const reminder = createReminderRecord({
		reminderId: ctx.chat.id + ctx.msg.message_id,
		notification,
		date: cronRule,
		chatId: ctx.chat.id,
		messageThreadId: getMessageThreadId(ctx) ?? null,
		subscribers: [ctx.from.id],
	});

	const job = scheduleReminderRecord(ctx.api, reminder);
	if (!job) {
		deleteReminder(reminder.reminderId);
		await replyRich(
			ctx,
			richHtml(
				"<p>🤯 Invalid cron rule. Use 5-field cron syntax (e.g. <code>30 9 * * *</code>).</p>",
				{ skipEntityDetection: true },
			),
		);
		return;
	}

	const nextInvocation = job.nextInvocation();
	const nextRun = nextInvocation
		? nextInvocation.toLocaleString("ru-RU")
		: cronRule;
	await replyRich(
		ctx,
		buildReminderRichMessage(
			`✍️ Recurring reminder set: <code>${escapeHtml(cronRule)}</code><br>Next notification: <b>${nextRun}</b>`,
			reminder.reminderId,
			1,
		),
	);
});

remindersComposer.callbackQuery(
	/^(?:rem:sub:|subscribe_)([01])[:_](-?\d+)$/,
	async (ctx) => {
		if (!ctx.from) {
			await ctx.answerCallbackQuery();
			return;
		}
		const subscribe = ctx.match[1] === "1";
		const reminderId = Number(ctx.match[2]);
		const result = updateReminderSubscriber(reminderId, ctx.from.id, subscribe);
		if (!result) {
			await ctx.answerCallbackQuery({
				text: "Reminder no longer exists.",
				show_alert: true,
			});
			await editRich(ctx, richHtml("<p>🕓 Reminder has already finished.</p>"));
			return;
		}
		if (!result.changed) {
			await ctx.answerCallbackQuery({
				text: subscribe
					? "You are already subscribed."
					: "You are not subscribed.",
				show_alert: true,
			});
			return;
		}
		const reminder = getReminder(reminderId);
		if (reminder) {
			const body = isIsoDateString(reminder.date)
				? `✍️ You will be notified at <b>${new Date(reminder.date).toLocaleDateString("ru-RU")} ${new Date(reminder.date).toLocaleTimeString("ru-RU")}</b>: «${escapeHtml(reminder.notification)}»`
				: `✍️ Recurring reminder <code>${escapeHtml(reminder.date)}</code>: «${escapeHtml(reminder.notification)}»`;
			await editRich(
				ctx,
				buildReminderRichMessage(body, reminderId, result.count),
			);
		}
		await ctx.answerCallbackQuery({
			text: subscribe ? "Subscribed" : "Unsubscribed",
		});
	},
);
