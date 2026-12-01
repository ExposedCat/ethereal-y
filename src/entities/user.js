import {
	getOneUser,
	getUserNames,
	updateUserData,
} from "../services/database/user.js";

class User {
	constructor({ userId, name, fullRights }) {
		this.userId = userId;
		this.name = name;
		this.fullRights = Boolean(fullRights);
	}

	static getOne(userId, name) {
		return getOneUser(User, userId, name);
	}

	static getNames(userIds) {
		return getUserNames(User, userIds);
	}

	updateData(updates) {
		return updateUserData.bind(this)(User, updates);
	}
}

export { User };
