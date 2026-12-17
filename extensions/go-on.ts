/**
 * Asks the agent to go on when its reply stops at a colon.
 *
 * Some models end their turn on the sentence that leads up to a figure or an example ("Here is how
 * it fits together:"), as if they had still to show it. The reply is complete as far as pi can tell,
 * so nothing follows until I type something. Here the agent is told to go on from there, once per run:
 * a reply that ends on a colon again is left alone.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const GO_ON =
	"Your reply ended on a colon, with nothing after it, and the user is still waiting for what it introduces. Go on from there without repeating what you wrote: make the tool call or write the rest. If nothing was meant to follow, finish with one short sentence.";

/** Whether a text stops at a colon, also inside closing Markdown as in "**Like this:**". */
const stopsAtColon = (text: string) => /[:：][\s*_]*$/.test(text);

export default function (pi: ExtensionAPI) {
	let asked = false;

	pi.on("agent_before_settle", (event) => {
		const last = event.context.contextMessages.at(-1);
		if (asked || event.continue || last?.role !== "assistant" || last.stopReason !== "stop") return;
		const end = last.content.at(-1);
		if (end?.type !== "text" || !stopsAtColon(end.text)) return;
		asked = true;
		return { entries: [...event.entries, { type: "custom_message", customType: "go-on", content: GO_ON, display: false }], continue: true };
	});

	pi.on("agent_settled", () => {
		asked = false;
	});
}
