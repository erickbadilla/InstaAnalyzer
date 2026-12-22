/**
 * English message catalog — the source of truth for keys.
 * `es.ts` is typed against these keys, so a missing translation is a
 * compile error rather than a silent fallback.
 */
export const en = {
  // App / navigation
  "app.name": "InstaAnalyzer",
  "app.tagline": "Local-first follower analytics & privacy",
  "nav.dashboard": "Dashboard",
  "nav.relationships": "Relationships",
  "nav.snapshots": "Snapshots",
  "nav.movement": "Movement",
  "nav.operations": "Operations",
  "nav.privacy": "Privacy lists",
  "nav.blocked": "Blocked",
  "nav.accounts": "Accounts",
  "nav.browser": "Browser",
  "nav.settings": "Settings",
  "nav.primary": "Main navigation",
  "nav.more": "More",
  "nav.moreMenu": "More sections",

  // Session gate
  "gate.title": "Session required",
  "gate.body":
    "This dashboard needs a session token that is generated every time the local server starts. Open the app from your terminal:",
  "gate.hint":
    "Your browser will open the dashboard with the token. No Instagram credentials ever enter this tool.",
  "gate.tryAgain": "I opened it — reload",
  "gate.revokedTitle": "Access revoked",
  "gate.revokedBody":
    "This device's access was revoked by the host. Scan a new pairing code to reconnect.",
  "gate.revokedHint":
    "The host can pair this device again from the Remote access screen.",

  // Common
  "common.loading": "Loading…",
  "common.retry": "Retry",
  "common.cancel": "Cancel",
  "common.confirm": "Confirm",
  "common.save": "Save",
  "common.delete": "Delete",
  "common.close": "Close",
  "common.dismiss": "Dismiss",
  "common.create": "Create",
  "common.edit": "Edit",
  "common.search": "Search…",
  "common.all": "All",
  "common.previous": "Previous",
  "common.next": "Next",
  "common.pageOf": "Page {page} of {pages}",
  "common.selected": "{count} selected",
  "common.updatedAt": "Updated {when}",
  "common.capturedAt": "Captured {when}",
  "common.error": "Something went wrong",
  "common.dataStale":
    "This data was captured {when} — it may be outdated. Re-fetch it from the browser to refresh.",

  // Dashboard
  "dash.title": "Overview",
  "dash.latestSnapshot": "Latest snapshot",
  "dash.recentSnapshots": "Recent snapshots",
  "dash.recentOperations": "Recent operations",
  "dash.noData": "No data yet",
  "dash.noDataBody": "Fetch your follower and following lists from the browser to start seeing your relationship analytics.",
  "dash.quickActions": "Quick actions",
  "dash.followers": "Followers",
  "dash.following": "Following",
  "dash.mutual": "Mutual",
  "dash.notFollowingBack": "Not following back",
  "dash.fans": "Fans",

  // Relationships
  "rel.title": "Relationships",
  "rel.fetchButton": "Fetch followers & following",
  "rel.viewLabel": "Relationship view",
  "rel.view.followers": "Followers",
  "rel.view.following": "Following",
  "rel.view.notFollowingBack": "Not following back",
  "rel.view.fans": "Fans",
  "rel.view.mutual": "Mutual",
  "rel.searchPlaceholder": "Search username or name…",
  "rel.sort.username": "Username",
  "rel.sort.profileId": "Profile ID",
  "rel.order.asc": "Ascending",
  "rel.order.desc": "Descending",
  "rel.column.profile": "Profile",
  "rel.column.relationship": "Relationship",
  "rel.column.lastSeen": "Last seen",
  "rel.rel.mutual": "Mutual",
  "rel.rel.fan": "Fan",
  "rel.rel.notFollowingBack": "Not following back",
  "rel.rel.none": "Unrelated",
  "rel.selectAll": "Select all ({count} in view)",
  "rel.selectAllMatching": "Select all {count} matching",
  "rel.deselectAll": "Clear selection",
  "rel.selectVisible": "Select visible",
  "rel.prepareUnfollow": "Prepare unfollow",
  "rel.prepareRemoveFollower": "Prepare remove follower",
  "rel.saveAsList": "Save as list",
  "rel.empty": "No profiles in this view",
  "rel.emptyBody": "Try a different search, or fetch fresh data from the browser.",
  "rel.selected": "Selected {count} profile(s) matching the filter",
  "rel.openOnInstagram": "Open on Instagram",

  // Operations
  "ops.title": "Operations",
  "ops.column.operation": "Operation",
  "ops.column.type": "Type",
  "ops.column.status": "Status",
  "ops.column.verification": "Verification",
  "ops.column.progress": "Progress",
  "ops.column.updated": "Updated",
  "ops.type.UNFOLLOW_ACCOUNT": "Unfollow",
  "ops.type.REMOVE_FOLLOWER": "Remove follower",
  "ops.type.HIDE_STORY_FROM_ACCOUNT": "Hide story",
  "ops.type.HIDE_STORY_FROM_SELECTION": "Hide stories (selection)",
  "ops.type.SHOW_STORY_TO_ACCOUNT": "Show story",
  "ops.type.SHOW_STORY_TO_SELECTION": "Show stories (selection)",
  "ops.type.APPLY_CLOSE_FRIENDS_SELECTION": "Close Friends (selection)",
  "ops.type.BLOCK_ACCOUNT": "Block",
  "ops.type.UNBLOCK_ACCOUNT": "Unblock",
  "ops.status.draft": "Draft",
  "ops.status.ready": "Ready",
  "ops.status.awaiting_confirmation": "Awaiting confirmation",
  "ops.status.awaiting_user_action": "Awaiting your action",
  "ops.status.running": "Running",
  "ops.status.paused": "Paused",
  "ops.status.completed": "Completed",
  "ops.status.partially_completed": "Partially completed",
  "ops.status.failed": "Failed",
  "ops.status.cancelled": "Cancelled",
  "ops.status.unsupported": "Unsupported",
  "ops.ver.unverified": "Unverified",
  "ops.ver.user_confirmed": "User-confirmed",
  "ops.ver.externally_verified": "Externally verified",
  "ops.progress": "{done} of {total} targets",
  "ops.confirmPrompt":
    "Confirm preparation of {count} action(s)? Nothing is automated — you will complete each action in Instagram yourself, then mark it here.",
  "ops.userGuidedNote":
    "Complete each action in Instagram yourself (unfollow / remove follower), then mark it done or failed below. Only your own confirmation is recorded — nothing is assumed or faked.",
  "ops.item.done": "Done",
  "ops.item.failed": "Failed",
  "ops.item.verifiedInWindow": "I checked it in the window — it worked",
  "ops.execute.title": "Browser execution",
  "ops.execute.consent":
    "This performs the action in your own visible browser window — one account at a time, at a human pace. You stay in control and can stop it at any moment. Each action is checked after it happens, and if Instagram shows a security challenge the run pauses for your review.",
  "ops.execute.button": "Execute in browser",
  "ops.execute.starting": "Starting…",
  "ops.execute.resume": "Resume run",
  "ops.execute.stop": "Stop run",
  "ops.execute.stopping": "Stopping…",
  "ops.execute.cancel": "Cancel operation",
  "ops.execute.stopped": "The run stopped before finishing:",
  "ops.execute.progress": "{done} of {total} actions",
  "ops.backToList": "All operations",
  "ops.empty": "No operations yet",
  "ops.emptyBody":
    "Select profiles in Relationships, then prepare an unfollow or remove-follower operation.",
  // Close Friends apply: the consent-time diff (ADR 0015 point 4) and the
  // zero-selection consequence (an empty list clears the platform list).
  "ops.cfPreviewKnown":
    "Compared with the Close Friends list from your last snapshot:",
  "ops.cfPreviewKept": "{count} kept",
  "ops.cfPreviewAdded": "{count} added",
  "ops.cfPreviewRemoved": "{count} removed",
  "ops.cfPreviewRemovedNames": "Being removed",
  "ops.cfPreviewRemovedMore": "…and {count} more",
  "ops.cfPreviewUnknown":
    "Your last snapshot didn't include the Close Friends list, so the current membership is unknown — the run reads the live page and reconciles it against this selection.",
  "ops.emptyCloseFriends":
    "This selection is empty — applying it removes everyone from your Close Friends list.",
  "ops.notFound": "Operation not found",

  // Privacy
  "priv.title": "Privacy lists & audiences",
  "priv.newList": "New list",
  "priv.column.name": "List",
  "priv.column.kind": "Type",
  "priv.column.updated": "Updated",
  "priv.kind.story_exclusion": "Story exclusion",
  "priv.kind.story_inclusion": "Story inclusion",
  "priv.kind.close_friends": "Close Friends",
  "priv.name": "Name",
  "priv.kind": "Type",
  "priv.description": "Description (optional)",
  "priv.members": "Members",
  "priv.noMembers": "No members in this list",
  "priv.removeMember": "Remove {name} from the list",
  "priv.saveChanges": "Save changes",
  "priv.unsavedChanges": "Unsaved changes",
  "priv.membersMore": "…and {count} more",
  "priv.useAsMembers": "Use these as members",
  "priv.addMembers": "Add people",
  "priv.deleteList": "Delete list",
  "priv.deleteBody": "Delete this list? The profiles themselves are not affected.",
  "priv.preview": "Preview selection",
  "priv.previewResult": "{count} profile(s) in this selection",
  "priv.source": "Source",
  "priv.source.privacy_list": "Another list",
  "priv.source.all_followers": "All followers (latest snapshot)",
  "priv.source.all_following": "All people you follow (latest snapshot)",
  "priv.source.close_friends": "Current Close Friends (latest snapshot)",
  "priv.sourceList": "List",
  "priv.picker.view": "Choose from",
  "priv.picker.empty": "No matching profiles — try another search or view.",
  "priv.picker.oneWay": "Doesn't follow you back",
  "priv.picker.selectAll": "Select all ({count} in pool)",
  "priv.picker.hint": "Optional — pick the members to include, or add them later from the list.",
  "priv.picker.editHint":
    "Check a row to add the person, uncheck to remove — saved with Save changes.",
  "priv.apply": "Apply",
  "priv.applying": "Applying…",
  "priv.applyStarted": "Started — watch the browser window",
  "priv.applyNoMembers": "This list has no members yet — add some before applying.",
  "priv.applyOpTitle": "Hide stories from “{name}”",
  "priv.applyNote":
    "Apply hides your stories from each member on Instagram's 'Hide story from' settings page, in your visible browser — one person at a time, at a human pace. You start it and can stop it any time; people who are not your followers cannot be hidden this way.",
  "priv.applyInclusionOpTitle": "Show stories to “{name}”",
  "priv.applyInclusionNote":
    "Applying reconciles Instagram's 'Hide story from' settings page in your visible browser: every follower is hidden from your stories and the people in this list are unhidden, one change at a time, at a human pace. The result applies to all of your future stories, and people who are not your followers cannot be included this way. You start it and can stop it any time; large follower lists finish in resumable passes.",
  "priv.applyCfOpTitle": "Make “{name}” your Close Friends",
  "priv.applyCfClearOpTitle": "Clear your Close Friends list",
  "priv.applyCfNote":
    "Applying reconciles Instagram's Close Friends settings page in your visible browser: the page is a checklist of the people you follow, and every entry is checked or unchecked to match this list, one change at a time, at a human pace. After the run, your Close Friends list is exactly these people — everyone else is removed, which changes who can see content you shared to the Close Friends audience. You start it and can stop it any time; large lists finish in resumable passes.",
  "priv.applyCfEmptyNote":
    "This list is empty — applying it removes everyone from your Close Friends list.",
  "priv.cfPoolNote":
    "The Close Friends page only offers the people you follow — one-way followers can't be added there, so they can't be picked. The platform caps the list at 5,000 people.",
  "priv.cfLimit":
    "Close Friends is capped at {max} people on Instagram, and this list has {count} — remove {over} before applying.",
  "priv.guidedNote":
    "Story exclusion lists can be applied in your visible browser — you start the run and can stop it any time; it never acts on its own. Story inclusion lists are applied by reconciling the 'Hide story from' page (hiding every follower and unchecking the included people). Close Friends lists are applied by reconciling the Close Friends page until it matches the list exactly (an empty list clears it).",
  "priv.empty": "No lists yet",
  "priv.emptyBody":
    "Create lists of people to exclude from — or include in — your stories, or manage your Close Friends.",

  // Blocked (block / unblock — ADR 0023)
  "blocked.title": "Blocked accounts",
  "blocked.intro":
    "Block collected followers or following — or type any username — and unblock people from your stored blocked list. Both run in your visible browser, one account at a time, at a human pace; you start each run and can stop it any time.",
  "blocked.sync": "Sync lists (incl. blocked)",
  "blocked.syncing": "Collecting from the browser…",
  "blocked.syncProgress":
    "{followers} followers · {following} following · {blocked} blocked so far",
  "blocked.lastCollected": "Last collected {date}",
  "blocked.blockTitle": "Block accounts",
  "blocked.blockBody":
    "Pick people from your lists, or add usernames by hand. Blocking is the most destructive action in the app: it severs the relationship both ways — they can't see your content or message you, and you can't see theirs or message them. They are not notified, but they may notice.",
  "blocked.blockHint":
    "The run opens each profile in your visible browser and reads the result back — a change that doesn't stick is reported as failed.",
  "blocked.blockSelected": "Block selected ({count})",
  "blocked.usernamesLabel": "Or add usernames by hand",
  "blocked.usernamesPlaceholder": "username (no @ needed)",
  "blocked.usernamesAdd": "Add",
  "blocked.usernamesRemove": "Remove @{name}",
  "blocked.unblockTitle": "Unblock accounts",
  "blocked.unblockBody":
    "Unblocking runs against the live blocked-accounts page — the stored list below is only this picker's cache. Unblocking does NOT restore any follow: the person can see your public content and message you again, but they would have to follow you again themselves.",
  "blocked.unblockSelected": "Unblock selected ({count})",
  "blocked.emptyStored": "Nothing stored as blocked yet",
  "blocked.emptyStoredBody":
    "Run “Sync lists” to capture the blocked-accounts page, then pick people here to unblock.",

  // Story viewing (experimental — ADR 0024)
  "nav.storyViewer": "Stories",
  "story.title": "Story viewer",
  "story.intro":
    "View selected accounts' stories without triggering Instagram's view receipt, and download the media. Experimental — at your own risk.",
  "story.gateTitle": "Story viewing is off",
  "story.gateBody":
    "This is an experimental feature. Instagram records a view every time a story is opened, and there is no official incognito mode. This feature blocks that view record — a form of platform evasion Instagram may detect. Enable it only if you accept the account risk.",
  "story.enable": "Enable story viewing",
  "story.captureTitle": "Capture stories",
  "story.captureBody":
    "Pick people from your lists, or add usernames by hand. The run opens each target's story viewer in your visible browser with the view record blocked, and downloads the media to a temp folder.",
  "story.targetsLabel": "Or add usernames by hand",
  "story.targetsPlaceholder": "username (no @ needed)",
  "story.targetsAdd": "Add",
  "story.targetsRemove": "Remove @{name}",
  "story.view": "View stories ({count})",
  "story.viewing": "Viewing stories…",
  "story.consentTitle": "Before you view stories",
  "story.consentConfirm": "I understand — view stories",
  "story.viewerTitle": "Captured stories",
  "story.empty": "No stories captured yet",
  "story.emptyBody":
    "Capture stories above, then swipe through them here and save what you want to keep.",
  "story.save": "Save",
  "story.saveAll": "Save all",
  "story.saveTitle": "Save to a folder",
  "story.saveBody":
    "The story media is copied (not moved) into the folder you choose. Use the button to open the folder picker.",
  "story.chooseFolder": "Choose folder…",
  "story.pickingFolder": "Opening dialog…",
  "story.noFolderSelected": "No folder selected yet",
  "story.saveFolderLabel": "Destination folder",
  "story.saveFolderPlaceholder": "/absolute/path/to/folder",
  "story.saveConfirm": "Save",
  "story.saved": "Saved to {path}",
  "story.saveAllDone": "Saved {saved} of {total} items to {path}.",
  "story.saveAllPartial": "Saved {saved} of {total} items ({failed} failed).",
  "story.prev": "Previous story",
  "story.next": "Next story",
  "story.counter": "{current} of {total}",
  "story.byAuthor": "by @{author}",
  "story.authorLabel": "Story author",
  "story.unknownAuthor": "unknown author",
  "story.video": "video",
  "story.image": "image",
  "story.blockedNote":
    "View-record blocked by the agent (best effort — not externally verified).",
  "story.delete": "Delete",
  "story.deleteAll": "Delete all",
  "story.deleteTitle": "Delete captured stories",
  "story.deleteSingleBody":
    "Delete all {count} stories by @{author}? This cannot be undone. Saved copies are kept.",
  "story.deleteAllBody":
    "Delete all {count} captured stories? This cannot be undone. Saved copies are kept.",
  "story.deleteConfirm": "Delete",
  "story.deleted": "Deleted {count} stories.",

  // Silent DM reading (experimental — ADR 0025; spec `dm-reading`)
  "nav.dmViewer": "Direct messages",
  "dm.title": "Direct messages",
  "dm.intro":
    "Read selected Direct threads without triggering Instagram's \"Seen\" receipt, and view the captured messages here. Experimental — at your own risk.",
  "dm.gateTitle": "DM reading is off",
  "dm.gateBody":
    "This is an experimental feature. Instagram records a \"Seen\" receipt every time a Direct thread is opened, and there is no official incognito mode. This feature blocks that receipt — a form of platform evasion that Instagram may detect. Enable it only if you accept the risk to your account.",
  "dm.enable": "Enable DM reading",
  "dm.scanTitle": "Discover threads",
  "dm.scanBody":
    "Scan your Direct inbox read-only — it lists your threads without opening any of them or leaving a receipt. Pick the threads you want to read silently.",
  "dm.scan": "Scan inbox",
  "dm.scanning": "Scanning…",
  "dm.rescan": "Re-scan",
  "dm.scanEmpty": "No threads found",
  "dm.scanEmptyBody":
    "The inbox scan returned no threads. Try again, or check that your session is logged in.",
  "dm.selectThreads": "Select the threads to read",
  "dm.selectAll": "Select all",
  "dm.deselectAll": "Deselect all",
  "dm.read": "Read selected ({count})",
  "dm.reading": "Reading…",
  "dm.threadUnread": "unread",
  "dm.threadGroup": "group",
  "dm.noPreview": "(no preview)",
  "dm.consentTitle": "Before you read DMs",
  "dm.consentConfirm": "I understand — read DMs",
  "dm.viewerTitle": "Captured messages",
  "dm.empty": "No messages captured yet",
  "dm.emptyBody":
    "Scan your inbox and read a thread above; the captured messages will appear here, grouped by thread.",
  "dm.threadLabel": "Thread",
  "dm.messageCount": "{count} messages",
  "dm.delete": "Delete",
  "dm.deleteAll": "Delete all",
  "dm.deleteTitle": "Delete captured messages",
  "dm.deleteThreadBody":
    "Delete all {count} messages in this thread? This cannot be undone.",
  "dm.deleteAllBody": "Delete all {count} captured messages? This cannot be undone.",
  "dm.deleteConfirm": "Delete",
  "dm.deleted": "Deleted {count} messages.",
  "dm.noTimestamp": "no timestamp",
  "dm.mediaCard": "Media",
  "dm.mediaUnavailable": "Preview unavailable — media is kept for this session only",
  "dm.reactionsLabel": "Reactions",
  "dm.audioPlay": "Play voice message",
  "dm.audioPause": "Pause voice message",
  "dm.audioMessage": "Voice message",

  // Active stories (story-tray scan — spec `story-tray-scan`)
  "nav.activeStories": "Active stories",
  "tray.title": "Active stories",
  "tray.intro":
    "See which people you follow have active stories right now — read from your home feed's stories tray. Reading the tray is receipt-free: it never triggers a view record.",
  "tray.scan": "Scan tray",
  "tray.scanning": "Scanning…",
  "tray.rescan": "Re-scan",
  "tray.scannedAt": "Scanned {date}",
  "tray.listTitle": "People with active stories",
  "tray.empty": "No scan yet",
  "tray.emptyBody":
    "Run a scan to see which people you follow have active stories. The scan reads your home feed's stories tray — it never triggers a view record.",
  "tray.noHits": "No active stories found",
  "tray.noHitsBody":
    "The latest scan found no stories from people you follow. Stories expire in about 24 hours — re-scan to refresh.",
  "tray.noMatches": "No matching users",
  "tray.noMatchesBody":
    "No active stories match your search — try a different username.",
  "tray.keptNote": "{kept} of {total} tray users kept — people you follow only.",
  "tray.searchPlaceholder": "Search username…",
  "tray.selectTarget": "Select @{username} as a story-viewing target",
  "tray.new": "NEW",
  "tray.seen": "Seen",
  "tray.selectAll": "Select all",
  "tray.deselectAll": "Deselect all",
  "tray.viewSelected": "View selected ({count})",
  "tray.optInTitle": "Story viewing is off",
  "tray.optInBody":
    "Viewing stories requires the experimental story-viewing opt-in. Enable it to hand these targets to the story viewer — nothing is viewed until you confirm the run's consent.",
  "tray.optInEnable": "Enable story viewing",

  // Accounts
  "acc.title": "Accounts",
  "acc.new": "Add account",
  "acc.displayName": "Display name",
  "acc.username": "Instagram username (optional)",
  "acc.usernameHint":
    "Keeps collections matched to the right account. Leave blank if you don't know it.",
  "acc.column.name": "Name",
  "acc.column.username": "Instagram",
  "acc.column.created": "Created",
  "acc.deleteConfirm": "Delete this account?",
  "acc.deleteBody":
    "All snapshots, lists and operations for this account will be removed. This cannot be undone.",
  "acc.inUse":
    "This account still has data ({details}). Confirm to delete it and everything attached.",
  "acc.active": "Active",
  "acc.empty": "No accounts yet",
  "acc.emptyBody": "Add the Instagram account you want to manage first.",

  // Browser
  "brw.title": "Browser session",
  "brw.intro":
    "A visible browser with your own Instagram login, in a dedicated per-account profile. The app never sees your password.",
  "brw.phase.closed": "Closed",
  "brw.phase.starting": "Starting",
  "brw.phase.active": "Active",
  "brw.phase.restricted": "Restricted",
  "brw.phase.error": "Error",
  "brw.start": "Open browser session",
  "brw.close": "Close browser session",
  "brw.note":
    "You stay in control: every action is visible in the window. Nothing is hidden, automated behind your back, or faked.",

  // Browser collection (fast data path)
  "brw.collect.title": "Fast data refresh",
  "brw.collect.intro":
    "The app reads your followers and following lists directly from this logged-in browser — in minutes. The window stays visible the whole time; nothing is hidden.",
  "brw.collect.button": "Fetch followers, following & blocked",
  "brw.collect.refetch": "Re-fetch (new snapshot)",
  "brw.collect.requiresLogin": "Start the session and log in at the open window first, then fetch.",
  "brw.collect.progress": "Collecting from the browser…",
  "brw.collect.done": "Snapshot created: {followers} followers, {following} following.",
  "brw.collect.doneOf":
    "Snapshot created: {followers} of {followersTotal} followers, {following} of {followingTotal} following.",
  "brw.collect.upToDate":
    "The last collection is recent — no new snapshot was created. Re-fetch if you want fresh data.",
  "brw.collect.state.running": "Reading lists…",
  "brw.collect.state.done": "Complete",
  "brw.collect.state.not_logged_in": "Not logged in",
  "brw.collect.state.restricted": "Instagram challenge",
  "brw.collect.state.error": "Failed",
  "brw.collect.counts": "{followers} followers · {following} following · {blocked} blocked so far",
  "brw.collect.countsOf":
    "{followers} of {followersTotal} followers · {following} of {followingTotal} following · {blocked} blocked so far",

  // Browser gate (the pre-action prompt: open the browser, log in, continue)
  "brw.gate.title": "Browser session required",
  "brw.gate.body":
    "This action runs in your visible browser session. Open it and log in at the window — the action continues automatically once the session is ready.",
  "brw.gate.open": "Open browser",
  "brw.gate.opening": "Opening…",
  "brw.gate.starting": "Starting the browser session…",
  "brw.gate.loginRequired":
    "Log in at the open browser window — the action continues automatically once you are logged in.",
  "brw.gate.restricted":
    "Instagram is showing a security challenge. Resolve it in the open browser window — the action continues automatically once the session is active again.",
  "brw.gate.noAccount": "Add an account first — the browser session belongs to an account.",

  // Snapshots
  "snap.title": "Snapshots",
  "snap.compare": "Compare",
  "snap.column.source": "Source",
  "snap.column.label": "Label",
  "snap.column.captured": "Captured",
  "snap.column.followers": "Followers",
  "snap.column.following": "Following",
  "snap.source.instagram_export": "Instagram export",
  "snap.source.browser": "Browser",
  "snap.source.manual": "Manual",
  "snap.pickOlder": "Older snapshot",
  "snap.pickNewer": "Newer snapshot",
  "snap.unchanged": "{count} unchanged",
  "snap.deleteSnapshot": "Delete snapshot",
  "snap.deleteBody": "Snapshots are the source of your analytics. Deleting cannot be undone.",
  "snap.empty": "No snapshots yet",
  "snap.emptyBody": "Fetch your lists from the browser to create your first snapshot.",

  // Movement (ADR 0016)
  "movement.title": "Follower movement",
  "movement.headlineBoth": "Since last check ({when}): −{lost} followers, +{gained} new",
  "movement.headlineLost": "Since last check ({when}): −{lost} followers",
  "movement.headlineGained": "Since last check ({when}): +{gained} new followers",
  "movement.headlineNeutral": "Since last check ({when}): no change in followers",
  "movement.noPrevious": "No previous snapshot yet",
  "movement.noPreviousBody":
    "This view is the diff of your two most recent snapshots. Fetch from the browser again to create one.",
  "movement.olderSnapshot": "Previous: {source} · {when}",
  "movement.newerSnapshot": "Latest: {source} · {when}",
  "movement.newFollowers": "New followers",
  "movement.lostFollowers": "Lost followers",
  "movement.newFollows": "New follows",
  "movement.unfollows": "Unfollows",
  "movement.viewAll": "View all",
  "movement.bridgeUnfollow": "Unfollow the {count} who stopped following you",
  "movement.bridgeRemove": "Remove the {count} new followers who don't follow you back",
  "movement.trendTitle": "Follower count over time",
  "movement.trend.followers": "Followers",
  "movement.trend.following": "Following",
  "movement.tab.follower": "Followers",
  "movement.tab.following": "Following",
  "movement.kindLabel": "Followers or following",
  "movement.directionLabel": "Gained or lost",
  "movement.emptyGained.follower": "No new followers since the last check",
  "movement.emptyGained.following": "No new follows since the last check",
  "movement.emptyLost.follower": "No followers lost since the last check",
  "movement.emptyLost.following": "No follows lost since the last check",
  "movement.empty": "No movement since the last check",

  // Remote access (spec `remote-access`)
  "nav.remoteAccess": "Remote access",
  "remote.title": "Remote access",
  "remote.intro":
    "Reach this dashboard from your own devices over a private Tailscale tailnet. The app stays bound to 127.0.0.1 — Tailscale proxies the tailnet HTTPS endpoint to it.",
  "remote.status.on": "Remote access is on",
  "remote.status.off": "Remote access is off",
  "remote.tailnetUrl": "Tailnet URL",
  "remote.serving": "Serving",
  "remote.notServing": "Not serving",
  "remote.enable": "Enable remote access",
  "remote.disable": "Disable remote access",
  "remote.exposureNote":
    "Every device on your tailnet can reach this URL. Paired-device credentials still gate the API; tailnet ACLs are your responsibility.",
  "remote.checkAgain": "Check again",
  "remote.tailscale.not_installed": "Not installed",
  "remote.tailscale.not_running": "Not running",
  "remote.tailscale.needs_login": "Needs login",
  "remote.tailscale.connected": "Connected",
  "remote.wizard.notInstalled.title": "Tailscale not found",
  "remote.wizard.notInstalled.body":
    "Remote access needs Tailscale. Install it from the official site, then come back here.",
  "remote.wizard.notInstalled.action": "Download Tailscale",
  "remote.wizard.notRunning.title": "Tailscale is not running",
  "remote.wizard.notRunning.body": "Start Tailscale on this machine, then come back here.",
  "remote.wizard.needsLogin.title": "Log in to Tailscale",
  "remote.wizard.needsLogin.body":
    "Sign in through the official Tailscale flow. This app never asks for your Tailscale credentials.",
  "remote.wizard.needsLogin.action": "Open Tailscale",
  "remote.wizard.connected.title": "Tailscale is connected",
  "remote.wizard.connected.body":
    "Enable remote access to expose the dashboard to your tailnet over HTTPS.",
  "remote.wizard.magicdns":
    "MagicDNS is disabled, so there is no tailnet hostname. Enable it in the Tailscale admin console to get a trusted-certificate hostname.",
  "remote.pair.title": "Pair a device",
  "remote.pair.intro":
    "Scan this QR code with your phone to pair it. The code is single-use and expires soon.",
  "remote.pair.label": "Device name",
  "remote.pair.labelPlaceholder": "e.g. iPhone",
  "remote.pair.generate": "Generate pairing code",
  "remote.pair.scanHint": "Scan with your phone's camera",
  "remote.pair.typedCode": "Or type this code on your phone",
  "remote.pair.expiresIn": "Expires in {time}",
  "remote.pair.expired": "This code has expired. Generate a new one.",
  "remote.pair.noHostname":
    "A tailnet hostname is needed to build the pairing link. Enable MagicDNS first.",
  // Phone-side pairing claim (design D5): the device that scanned the QR.
  "pair.title": "Pairing this device…",
  "pair.failedTitle": "Pairing failed",
  "pair.failedHint":
    "Ask the host to generate a new pairing code, then scan it again.",
  "pair.failedGeneric":
    "Could not reach the host. Check your connection and try again.",
  "remote.devices.title": "Paired devices",
  "remote.devices.empty": "No devices paired yet.",
  "remote.devices.lastSeen": "Last seen {when}",
  "remote.devices.neverSeen": "Never used",
  "remote.devices.revoked": "Revoked",
  "remote.devices.revoke": "Revoke",
  "remote.devices.revokeConfirm":
    "Revoke this device's credential? It will no longer be able to reach the dashboard.",

  // Notifications (paired-device Web Push; design D6)
  "remote.notifications.title": "Notifications on this device",
  "remote.notifications.intro":
    "Get a notification when an operation finishes, or when Instagram pauses a run and you need to resume. Notifications carry counts only — never usernames or message text.",
  "remote.notifications.enable": "Enable notifications",
  "remote.notifications.disable": "Disable notifications",
  "remote.notifications.on": "Notifications are on for this device",
  "remote.notifications.off": "Notifications are off",
  "remote.notifications.denied":
    "Notifications are blocked in this browser's site settings. Allow notifications for this site, then try again.",
  "remote.notifications.unsupported": "This browser does not support push notifications.",

  // Settings
  "set.title": "Settings",
  "set.appearance": "Appearance",
  "set.theme": "Theme",
  "set.theme.light": "Light",
  "set.theme.dark": "Dark",
  "set.theme.system": "System",
  "set.language": "Language",
  "set.lang.en": "English",
  "set.lang.es": "Español",
  "set.storyViewing": "Story viewing (experimental)",
  "set.storyViewingBody":
    "View stories without triggering Instagram's view receipt, and download the media. Experimental platform evasion — at your own risk. Off by default; each run still asks for explicit consent.",
  "set.storyViewingEnable": "Enable story viewing",
  "set.storyViewingDisable": "Disable story viewing",
  "set.dmReading": "Silent DM reading (experimental)",
  "set.dmReadingBody":
    "Read Direct threads without triggering Instagram's \"Seen\" receipt, and view the captured messages. Experimental platform evasion — at your own risk. Off by default; each run still asks for explicit consent.",
  "set.dmReadingEnable": "Enable DM reading",
  "set.dmReadingDisable": "Disable DM reading",
  "set.about": "About",
  "set.version": "Version",
  "set.schema": "Database schema",
  "set.localNote":
    "Everything runs and is stored on this machine. No account data is sent anywhere, and no Instagram credentials are ever entered into this app.",
} as const;

export type MsgKey = keyof typeof en;
