// The apps Context watches, by the sites they're on, named as the phone's breaks name them (so X
// in Chrome and on the phone are one app). The manifest's content_scripts match the same sites.
import { EXTRA_SITES } from "./config";

const BASE_SITES: { app: string; hosts: string[] }[] = [
  { app: "X", hosts: ["x.com", "twitter.com"] },
  { app: "YouTube", hosts: ["youtube.com"] },
  { app: "Instagram", hosts: ["instagram.com"] },
  { app: "LinkedIn", hosts: ["linkedin.com"] },
  { app: "Hacker News", hosts: ["news.ycombinator.com"] },
];

const SITES: { app: string; hosts: string[] }[] = [...BASE_SITES, ...EXTRA_SITES];

/** The apps watched, in order. */
export const APPS = SITES.map((s) => s.app);

/** The app a page's host is, if it's one watched. */
export function appOf(host: string): string | undefined {
  return SITES.find((s) => s.hosts.some((h) => host === h || host.endsWith("." + h)))?.app;
}
