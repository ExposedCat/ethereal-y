import { run } from "@grammyjs/runner";
import { BOT_COMMANDS, createBot } from "./bot.ts";
import { databaseName, token } from "./config.ts";
import { closeDatabase, connectDatabase } from "./db/index.ts";
import {
	cancelAllReminderJobs,
	scheduleAllReminders,
} from "./features/reminders.ts";

if (!token) {
	console.error("CRITICAL: TOKEN environment variable is not set");
	process.exit(1);
}

console.info("Connecting to database..");
try {
	connectDatabase(databaseName);
} catch (error) {
	console.error("CRITICAL: Cannot connect to database:", error);
	process.exit(1);
}
console.info("Done");

const bot = createBot(token);

console.info("Scheduling reminders..");
scheduleAllReminders(bot.api);
console.info("Done");

console.info("Starting bot..");
try {
	await bot.api.setMyCommands(BOT_COMMANDS);
} catch (error) {
	console.warn("Could not register bot commands:", error);
}

const runner = run(bot, {
	runner: {
		fetch: {
			allowed_updates: [
				"message",
				"edited_message",
				"callback_query",
				"poll",
				"chat_member",
				"my_chat_member",
			],
		},
	},
});

console.info("-----------");
console.info("App started");
console.info("-----------");

let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
	if (shuttingDown) {
		return;
	}
	shuttingDown = true;
	console.info(`Received ${signal}, shutting down..`);
	if (runner.isRunning()) {
		await runner.stop();
	}
	cancelAllReminderJobs();
	closeDatabase();
	process.exit(0);
}

for (const signal of ["SIGINT", "SIGTERM"]) {
	process.once(signal, () => {
		void shutdown(signal);
	});
}
