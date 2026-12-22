import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Composer, InputFile } from "grammy";
import sharp from "sharp";
import { replyRich, richHtml } from "../rich.ts";

const FRAME_PATH = resolve(
	fileURLToPath(new URL("../../media/ukraine.jpg", import.meta.url)),
);

async function buildFramedImage(sourceBuffer: Buffer): Promise<Buffer> {
	const metadata = await sharp(sourceBuffer).metadata();
	const size = Math.min(metadata.width ?? 0, metadata.height ?? 0);
	if (size <= 0) {
		throw new Error("Invalid source image dimensions");
	}

	const circleMask = Buffer.from(
		`<svg viewBox="0 0 ${size} ${size}"><circle cx="${size / 2}" cy="${size / 2}" r="${size / 2}"/></svg>`,
		"utf-8",
	);

	const rounded = await sharp(sourceBuffer)
		.resize(size, size)
		.composite([{ input: circleMask, blend: "dest-in" }])
		.png()
		.toBuffer();

	const backgroundSize = Math.floor(size * 1.1);
	return sharp(FRAME_PATH)
		.resize(backgroundSize, backgroundSize)
		.composite([{ input: rounded }])
		.png()
		.toBuffer();
}

export const photoComposer = new Composer();

photoComposer.on("message:photo", async (ctx, next) => {
	const caption = ctx.msg.caption?.trim() ?? "";
	const command = caption.split(/\s+/)[0]?.split("@")[0];
	if (command !== "/ua_frame") {
		await next();
		return;
	}

	const largestPhoto = ctx.msg.photo.at(-1);
	if (!largestPhoto) {
		return;
	}

	try {
		const file = await ctx.api.getFile(largestPhoto.file_id);
		if (!file.file_path) {
			throw new Error("Telegram did not return file_path");
		}
		const url = `https://api.telegram.org/file/bot${ctx.api.token}/${file.file_path}`;
		const response = await fetch(url);
		if (!response.ok) {
			throw new Error(`Failed to download photo: ${response.status}`);
		}
		const inputBuffer = Buffer.from(await response.arrayBuffer());
		const outputBuffer = await buildFramedImage(inputBuffer);
		await ctx.replyWithDocument(new InputFile(outputBuffer, "ua-frame.png"));
	} catch (error) {
		console.error("Frame processing error:", error);
		await replyRich(ctx, richHtml("<p>😱 Unknown error.</p>"));
	}
});
