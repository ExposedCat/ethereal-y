import {
	createNew,
	getForGroup,
	removeOne,
	sendTriggerMessage,
	triggerResponse,
} from "../services/database/trigger.js";

class Trigger {
	constructor({
		id,
		groupId,
		originalMessageId,
		keyword,
		deleteTrigger,
		caseSensitive,
		regexTrigger,
	}) {
		this.id = id;
		this.groupId = groupId;
		this.originalMessageId = originalMessageId;
		this.keyword = keyword;
		this.deleteTrigger = Boolean(deleteTrigger);
		this.caseSensitive = Boolean(caseSensitive);
		this.regexTrigger = Boolean(regexTrigger);
	}

	static createNew(
		groupId,
		keyword,
		originalMessageId,
		caseSensitive,
		regexTrigger,
	) {
		return createNew(
			Trigger,
			groupId,
			keyword,
			originalMessageId,
			caseSensitive,
			regexTrigger,
		);
	}

	static removeOne(groupId, keyword) {
		return removeOne(Trigger, groupId, keyword);
	}

	static getForGroup(groupId) {
		return getForGroup(Trigger, groupId);
	}

	static triggerResponse(groupId, text) {
		return triggerResponse(Trigger, groupId, text);
	}

	send(replyMessageId, messageThreadId) {
		return sendTriggerMessage.bind(this)(replyMessageId, messageThreadId);
	}
}

export { Trigger };
