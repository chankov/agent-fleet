import type { ExtensionAPI } from "@mariozechner/pi-coding-agent";
import type { CommandContext } from "./context.ts";

export function registerComs(pi: ExtensionAPI, commandCtx: CommandContext): void {
	pi.registerCommand("af-coms", {
		description: "Refresh/filter peers, or control a journaled message with --resume <msg_id> or --cancel <msg_id>",
		handler: async (args, ctx) => commandCtx.handleComs(args, ctx),
	});
}
