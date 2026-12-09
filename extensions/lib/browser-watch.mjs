// The pane only passes bytes. The browser extension draws the page and handles its input.
import { connect } from "node:net";

const pipe = connect(process.argv[2]);
const bye = (why) => {
	process.stdout.write("\x1b]22;\x07\x1b[?1003l\x1b[?1004l\x1b[?1006l\x1b[?2048l\x1b[?25h\x1b[?1049l" + why);
	process.exit(0);
};
pipe.on("error", () => bye("The agent's browser is not open: it opens on the agent's first browser_ call.\n"));
pipe.on("close", () => bye(""));
process.stdin.setRawMode(true);
process.stdin.pipe(pipe).pipe(process.stdout);
