import { firstMatch } from "super-regex";
import { getDatabase, onDatabaseReset } from "./index.ts";

export interface TriggerRecord {
	id: number;
	groupId: number;
	originalMessageId: number | null;
	keyword: string;
	deleteTrigger: boolean;
	caseSensitive: boolean;
	regexTrigger: boolean;
}

interface TriggerRow {
	id: number;
	group_id: number;
	original_message_id: number | null;
	keyword: string;
	delete_trigger: number;
	case_sensitive: number;
	regex_trigger: number;
}

interface CompiledTrigger {
	record: TriggerRecord;
	lowerKeyword: string;
	regex: RegExp | null;
}

const triggerCache = new Map<number, CompiledTrigger[]>();

onDatabaseReset(() => {
	triggerCache.clear();
});

function mapTriggerRow(row: TriggerRow): TriggerRecord {
	return {
		id: row.id,
		groupId: row.group_id,
		originalMessageId: row.original_message_id,
		keyword: row.keyword,
		deleteTrigger: Boolean(row.delete_trigger),
		caseSensitive: Boolean(row.case_sensitive),
		regexTrigger: Boolean(row.regex_trigger),
	};
}

function compileTrigger(record: TriggerRecord): CompiledTrigger {
	let regex: RegExp | null = null;
	if (record.regexTrigger) {
		try {
			regex = new RegExp(record.keyword, record.caseSensitive ? "" : "i");
		} catch {
			regex = null;
		}
	}
	return {
		record,
		lowerKeyword: record.keyword.toLowerCase(),
		regex,
	};
}

function loadGroupTriggers(groupId: number): CompiledTrigger[] {
	const rows = getDatabase()
		.prepare(
			`SELECT id, group_id, original_message_id, keyword, delete_trigger, case_sensitive, regex_trigger
			FROM triggers
			WHERE group_id = ?
			ORDER BY id ASC`,
		)
		.all(groupId) as unknown as TriggerRow[];
	const compiled = rows.map((row) => compileTrigger(mapTriggerRow(row)));
	triggerCache.set(groupId, compiled);
	return compiled;
}

export function getTriggersForGroup(groupId: number): TriggerRecord[] {
	const compiled = triggerCache.get(groupId) ?? loadGroupTriggers(groupId);
	return compiled.map((entry) => entry.record);
}

export function upsertTrigger(
	groupId: number,
	keyword: string,
	originalMessageId: number | null,
	caseSensitive: boolean,
	regexTrigger: boolean,
): TriggerRecord {
	const db = getDatabase();
	const deleteTrigger = originalMessageId === null ? 1 : 0;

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
	).run(
		groupId,
		keyword,
		originalMessageId,
		deleteTrigger,
		caseSensitive ? 1 : 0,
		regexTrigger ? 1 : 0,
	);

	triggerCache.delete(groupId);
	const row = db
		.prepare(
			`SELECT id, group_id, original_message_id, keyword, delete_trigger, case_sensitive, regex_trigger
			FROM triggers
			WHERE group_id = ? AND keyword = ?`,
		)
		.get(groupId, keyword) as unknown as TriggerRow;

	return mapTriggerRow(row);
}

export function removeTriggerByKeyword(
	groupId: number,
	keyword: string,
): boolean {
	const result = getDatabase()
		.prepare("DELETE FROM triggers WHERE group_id = ? AND keyword = ?")
		.run(groupId, keyword);
	triggerCache.delete(groupId);
	return Number(result.changes) > 0;
}

export function removeTriggerById(
	groupId: number,
	triggerId: number,
): TriggerRecord | null {
	const existing =
		getTriggersForGroup(groupId).find((item) => item.id === triggerId) ?? null;
	if (!existing) {
		return null;
	}
	getDatabase()
		.prepare("DELETE FROM triggers WHERE id = ? AND group_id = ?")
		.run(triggerId, groupId);
	triggerCache.delete(groupId);
	return existing;
}

export function matchTrigger(
	groupId: number,
	text: string,
): TriggerRecord | null {
	const compiled = triggerCache.get(groupId) ?? loadGroupTriggers(groupId);
	if (compiled.length === 0) {
		return null;
	}

	let lowerText: string | null = null;
	for (const entry of compiled) {
		const { record } = entry;
		if (!record.regexTrigger) {
			if (record.caseSensitive) {
				if (text.includes(record.keyword)) {
					return record;
				}
			} else {
				lowerText ??= text.toLowerCase();
				if (lowerText.includes(entry.lowerKeyword)) {
					return record;
				}
			}
		} else if (entry.regex) {
			const match = firstMatch(entry.regex, text, { timeout: 5_000 });
			if (match !== undefined) {
				return record;
			}
		}
	}
	return null;
}
