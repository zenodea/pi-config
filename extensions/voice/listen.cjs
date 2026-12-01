// The speech model, run by listen.sh inside a box with no network and no files but these.
// Sound comes in on stdin (16 kHz, one channel, 32-bit floats); every change in what it
// hears goes out as one JSON line: { done, guess }. `done` is settled, `guess` is the
// phrase still being spoken, which the model may yet change. A pause settles a phrase.

const { join } = require("node:path");
// kit/ holds the npm packages sherpa-onnx-node and sherpa-onnx-linux-x64 2.0.3, unchanged.
const { OnlineRecognizer } = require("./kit/sherpa-onnx-node");

const RATE = 16000;
const model = join(__dirname, "model");
const recognizer = new OnlineRecognizer({
	featConfig: { sampleRate: RATE, featureDim: 80 },
	modelConfig: {
		transducer: { encoder: join(model, "encoder.int8.onnx"), decoder: join(model, "decoder.int8.onnx"), joiner: join(model, "joiner.int8.onnx") },
		tokens: join(model, "tokens.txt"),
		numThreads: 1,
		provider: "cpu",
	},
	decodingMethod: "greedy_search",
	enableEndpoint: true,
	rule1MinTrailingSilence: 2.4, // silence before any speech
	rule2MinTrailingSilence: 0.7, // the pause that settles a phrase
	rule3MinUtteranceLength: 30,
});
const stream = recognizer.createStream();

let done = "";
let sent = "";
function say(guess) {
	const line = JSON.stringify({ done, guess });
	if (line !== sent) process.stdout.write(`${(sent = line)}\n`);
}
function hear(samples) {
	stream.acceptWaveform({ samples, sampleRate: RATE });
	while (recognizer.isReady(stream)) recognizer.decode(stream);
	return recognizer.getResult(stream).text.trim();
}
const settle = (text) => (done = [done, text].filter(Boolean).join(" "));

let rest = Buffer.alloc(0);
process.stdin.on("data", (chunk) => {
	const bytes = Buffer.concat([rest, chunk]);
	const whole = bytes.length - (bytes.length % 4);
	rest = bytes.subarray(whole);
	const samples = new Float32Array(whole / 4);
	for (let i = 0; i < samples.length; i++) samples[i] = bytes.readFloatLE(i * 4);
	const text = hear(samples);
	if (!recognizer.isEndpoint(stream)) return say(text);
	settle(text);
	recognizer.reset(stream);
	say("");
});

// The microphone closed: half a second of silence lets the model finish its last word.
process.stdin.on("end", () => {
	const text = hear(new Float32Array(RATE / 2));
	stream.inputFinished();
	settle(text);
	say("");
});
