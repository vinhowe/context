// Dates in words, through one Intl formatter per locale and options: making a formatter is the
// slow part of toLocaleDateString (it makes one on every call), and rows ask for many dates.

const formatters = new Map<string, Intl.DateTimeFormat>();

/** The same as `d.toLocaleDateString(locale, opts)`, with the formatter kept. */
export function dateWords(d: Date, locale: string | undefined, opts: Intl.DateTimeFormatOptions): string {
  const key = `${locale ?? ""} ${JSON.stringify(opts)}`;
  let f = formatters.get(key);
  if (!f) formatters.set(key, (f = new Intl.DateTimeFormat(locale, opts)));
  return f.format(d);
}
