export const STATUS_LINE = Symbol.for("dotfiles.pi.status-line");
export const OPEN_UNREAD_DM = "dotfiles.pi.chat.open-unread-dm";
export const OPEN_GALLERY = "dotfiles.pi.artifacts.open-gallery";

/** Clickable columns in the status text, before the editor fits it to the border. */
export type StatusHit = { start: number; end: number; open(): void };
