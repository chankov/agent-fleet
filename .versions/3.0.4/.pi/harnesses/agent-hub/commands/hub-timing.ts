import type { ExtensionAPI } from "@mariozechner/pi-coding-agent";
import type { CommandContext } from "./context.ts";

export function registerHubTiming(pi: ExtensionAPI, commandCtx: CommandContext): void {
	pi.registerCommand("af-hub-timing", {
		description: "Local Hub sync timings (start, report, stop); no input or output payloads",
		handler: async (args, ctx) => commandCtx.handleHubTiming(args, ctx),
	});
}
