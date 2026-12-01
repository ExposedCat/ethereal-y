import {
	addUserToGroup,
	getAllGroups,
	getOneGroup,
	groupExists,
	updateGroupData,
} from "../services/database/group.js";

class Group {
	constructor({ groupId, title, users, lastPair }) {
		this.groupId = groupId;
		this.title = title;
		this.users = users;
		this.lastPair = lastPair;
	}

	static getOne(groupId, title) {
		return getOneGroup(Group, groupId, title);
	}

	static getAll() {
		return getAllGroups(Group);
	}

	static exists(filter) {
		return groupExists(filter);
	}

	static addUser(groupId, userId) {
		return addUserToGroup(groupId, userId);
	}

	updateData(updates) {
		return updateGroupData.bind(this)(Group, updates);
	}
}

export { Group };
