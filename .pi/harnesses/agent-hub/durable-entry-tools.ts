import { defineExtension, defineTool } from "@earendil-works/pi-durable";
import { obj, str } from "@earendil-works/pi-schema";

/** The caller supplies a request-scoped live Pi capability, never a cwd or
 * filesystem reader. Without that capability the registry must omit read. */
export function createDurableReadExtension(readThroughSession: (path: string) => Promise<string>) {
	const read = defineTool({
		name: "read",
		description: "Read a file through the attached Fleet session's guarded read tool.",
		parameters: obj({ path: str() }),
		execute: async ({ path }) => ({ output: [{ type: "text", text: await readThroughSession(path) }] }),
	});
	return defineExtension({ name: "fleet-source-read", tools: [read] });
}
