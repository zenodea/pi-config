export const BOX: { height: number; min: number; char: number; pad: number; gap: number; line: number };
export const SHAPES: readonly ["rect", "oval", "diamond", "cylinder", "text"];
export function boxWidth(text: string): number;
export function wrap(text: string, max: number): string[];
export function boxSize(node: { text: string; shape?: (typeof SHAPES)[number]; w?: number; h?: number }): { w: number; h: number; rows: string[] };
