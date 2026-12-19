import { type ExtensionAPI, type ExtensionContext, SettingsManager } from "@earendil-works/pi-coding-agent";

// Pi normally saves a model for new sessions only on Ctrl+S.
export default function (pi: ExtensionAPI) {
	if (process.env.PI_SUBAGENT) return;

	async function remember(ctx: ExtensionContext) {
		if (ctx.mode !== "tui" || !ctx.model) return;
		const { provider, id } = ctx.model;
		const settings = SettingsManager.create(ctx.cwd, undefined, { projectTrusted: false });
		if (settings.getDefaultProvider() === provider && settings.getDefaultModel() === id) return;
		settings.setDefaultModelAndProvider(provider, id);
		await settings.flush();
		for (const { error } of settings.drainErrors()) ctx.ui.notify(`Could not remember model: ${error.message}`, "warning");
	}

	pi.on("model_select", ({ source }, ctx) => {
		if (source === "set" || source === "cycle") return remember(ctx);
	});
	// Resuming a session or opening another tab only counts once you use it.
	pi.on("input", ({ source }, ctx) => {
		if (source === "interactive") return remember(ctx);
	});
}
