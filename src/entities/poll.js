import {
	applyPollAction,
	createPoll,
	deletePoll,
	getOnePoll,
	updatePollData,
} from "../services/database/poll.js";

class Poll {
	constructor({ pollId, chatId, targetId, messageId, ban }) {
		this.pollId = pollId;
		this.chatId = chatId;
		this.targetId = targetId;
		this.messageId = messageId;
		this.ban = Boolean(ban);
	}

	static create(data) {
		return createPoll(Poll, data);
	}

	static getOne(pollId) {
		return getOnePoll(Poll, pollId);
	}

	static deleteOne(filter) {
		return deletePoll(filter);
	}

	updateData(updates) {
		return updatePollData.bind(this)(Poll, updates);
	}

	apply(ctx) {
		return applyPollAction.bind(this)(Poll, ctx);
	}
}

export { Poll };
