// Shared contract for inspecting and selectively importing data from Google Chrome profiles.
import type { BrowserPermissionDecision, BrowserPermissionKind } from "./browser-overlay.js";

export interface ChromeProfileSummary {
  readonly id: string;
  readonly name: string;
  readonly path: string;
}

export interface ChromeImportCookieDomain {
  readonly domain: string;
  readonly cookieCount: number;
  readonly secureCount: number;
  readonly hosts: readonly string[];
}

export interface ChromeImportExtensionItem {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly manifestVersion: number;
  readonly description: string;
  readonly sourceDir: string;
  readonly alreadyInstalled: boolean;
  readonly hasStorage: boolean;
}

export interface ChromeImportBookmark {
  readonly title: string;
  readonly url: string;
}

export interface ChromeImportBookmarkFolder {
  readonly id: string;
  readonly title: string;
  readonly path: string;
  readonly bookmarks: readonly ChromeImportBookmark[];
}

export interface ChromeImportPermissionItem {
  readonly origin: string;
  readonly permission: BrowserPermissionKind;
  readonly decision: BrowserPermissionDecision;
}

export interface ChromeImportHistorySummary {
  readonly totalUrls: number;
  readonly last7Days: number;
  readonly last30Days: number;
  readonly last90Days: number;
}

export interface ChromeProfilePreview {
  readonly profile: ChromeProfileSummary;
  readonly cookies: readonly ChromeImportCookieDomain[];
  readonly totalCookies: number;
  readonly extensions: readonly ChromeImportExtensionItem[];
  readonly bookmarkFolders: readonly ChromeImportBookmarkFolder[];
  readonly totalBookmarks: number;
  readonly permissions: readonly ChromeImportPermissionItem[];
  readonly history: ChromeImportHistorySummary;
  readonly warnings: readonly string[];
}

export type ChromeCookieConflictMode = "skip" | "overwrite";
export type ChromeBookmarkImportMode = "pin" | "tabs";
export type ChromeHistoryWindowDays = 7 | 30 | 90 | 0;

export interface ChromeImportRequest {
  readonly profileId: string;
  readonly cookies: {
    readonly enabled: boolean;
    readonly domains: readonly string[];
    readonly conflict: ChromeCookieConflictMode;
  };
  readonly extensions: {
    readonly enabled: boolean;
    readonly ids: readonly string[];
    readonly copyStorage: boolean;
  };
  readonly bookmarks: {
    readonly enabled: boolean;
    readonly urls: readonly string[];
    readonly mode: ChromeBookmarkImportMode;
  };
  readonly history: {
    readonly enabled: boolean;
    readonly days: ChromeHistoryWindowDays;
    readonly maxEntries: number;
  };
  readonly permissions: {
    readonly enabled: boolean;
    readonly items: readonly ChromeImportPermissionItem[];
    readonly overwrite: boolean;
  };
}

export interface ChromeImportReport {
  readonly ok: boolean;
  readonly cookies: {
    readonly imported: number;
    readonly skipped: number;
    readonly failed: number;
    readonly error?: string;
  };
  readonly extensions: {
    readonly imported: number;
    readonly skipped: number;
    readonly failed: number;
    readonly storageCopied: number;
    readonly errors: readonly string[];
  };
  readonly bookmarks: { readonly imported: number; readonly skipped: number };
  readonly history: { readonly imported: number };
  readonly permissions: { readonly imported: number; readonly skipped: number };
}

export interface BrowserHistoryEntry {
  readonly url: string;
  readonly title: string;
  readonly visitCount: number;
  readonly lastVisitedAt: number;
}
