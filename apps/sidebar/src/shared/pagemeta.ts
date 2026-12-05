/** Text for a markdown link's brackets (also imported by `@context/context`). */
export const linkText = (title: string): string => title.replace(/([[\]\\])/g, "\\$1");
