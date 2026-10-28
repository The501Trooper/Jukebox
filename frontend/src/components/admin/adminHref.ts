export type AdminTab = 'users' | 'app' | 'library' | 'downloader' | 'issues'

/** Link target for a specific /admin tab, e.g. from the user menu or ConnectModal */
export const adminHref = (tab: AdminTab) => `/admin?tab=${tab}`
