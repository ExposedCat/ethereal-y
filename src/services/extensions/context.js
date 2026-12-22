function getMessageThreadId(ctx) {
	const message =
		ctx.message ?? ctx.editedMessage ?? ctx.callbackQuery?.message;
	return message?.is_topic_message ? message.message_thread_id : undefined;
}

function threadExtra(messageThreadId) {
	return typeof messageThreadId === "number"
		? { message_thread_id: messageThreadId }
		: {};
}

function getReplyToMessage(ctx) {
	const message = ctx.message;
	const reply = message?.reply_to_message;
	if (
		!reply ||
		reply.forum_topic_created ||
		(message.is_topic_message && reply.message_id === message.message_thread_id)
	) {
		return undefined;
	}
	return reply;
}

function sendTextMessage(ctx, text, extra = {}) {
	return ctx.telegram.sendMessage(ctx.chat.id, text, {
		...threadExtra(getMessageThreadId(ctx)),
		...extra,
		parse_mode: "HTML",
		disable_web_page_preview: true,
	});
}

const showPopup = (ctx, text) => ctx.answerCbQuery(text, true);

export {
	getMessageThreadId,
	getReplyToMessage,
	sendTextMessage,
	showPopup,
	threadExtra,
};
