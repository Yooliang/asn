export const storableText = (s: string): string => s.replaceAll("\u0000", "").toWellFormed();
