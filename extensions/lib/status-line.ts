export const STATUS_LINE = Symbol.for("dotfiles.pi.status-line");
export const OPEN_BLOCKED = "dotfiles.pi.chat.open-blocked";
export const OPEN_UNREAD_DM = "dotfiles.pi.chat.open-unread-dm";
/** True while the full-screen chat covers the transcript and editor. */
export const CHAT_VISIBLE = "dotfiles.pi.chat.visible";
export const OPEN_ARTIFACT = "dotfiles.pi.artifacts.open-version";
export const OPEN_GALLERY = "dotfiles.pi.artifacts.open-gallery";

/** Clickable columns in the status text, before the editor fits it to the border. */
export type StatusHit = { start: number; end: number; open(): void };
