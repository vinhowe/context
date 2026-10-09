// A thread split off from an entry (threadof.ts) is named by the entry's first words, as Discord
// names a thread started from a message.

/** A new thread's name: at most this many of the first entry's words, and this many letters. */
const WORDS = 6;
const LETTERS = 48;

/** The first words of a line, as plain text: links as their words, no web addresses or marks. */
export function firstWords(line: string): string {
  const plain = line
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/https?:\/\/\S+/g, "")
    .replace(/[*_`>]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  const words: string[] = [];
  for (const w of plain.split(" ")) {
    if (words.length >= WORDS || [...words, w].join(" ").length > LETTERS) break;
    words.push(w);
  }
  return words.join(" ").replace(/[,.;:!?-]+$/, "");
}
