/** The Node boundary of the classic script; its remaining helpers are for the pages. */
export class Invalid extends Error {}
export function validate(kind: "document" | "slides" | "dashboard" | "diagram" | "canvas" | "whiteboard", value: unknown, pathOK: (path: string) => boolean): unknown;
