// More of the script, after filter.ts (then areas.ts): the # picker and names. '#"…"' offers threads alone, so no
// word (pin, a stance) is ever taken from a thread.
import { k, S, t } from "./script.ts";

S('#"pin: threads alone, and a new thread called pin', k("n", "Meta+a"), t('a note #"pin'));
S("↵: the thread pin, made and linked inline", k("Enter"));
S("#pin: the action first, the thread pin under it", t(" #pin"));
S('#"pin": the thread alone, exact title first', k("Backspace", "Backspace", "Backspace"), t('"pin"'));
S('#"job ap: spaces and all', k("Meta+a"), t('x #"job ap'));
S("⇧↵ files into Job apps, the quoted text gone", k("Shift+Enter"));
S('#"3: threads, no stance', t(' #"3'));
S("clear and leave", k("Meta+a", "Backspace", "Escape", "Escape"));
