/**
 * IPC channel names for main <-> renderer communication
 */
export const IPC_CHANNELS = {
  // Skills
  SKILLS_GET_ALL: 'skills:getAll',

  // Agents
  AGENTS_GET_ALL: 'agents:getAll',
  AGENTS_REMOVE_EMPTY_FOLDER: 'agents:removeEmptyFolder',

  // Source
  SOURCE_GET_STATS: 'source:getStats',

  // Files
  FILES_LIST_DETAILED: 'files:listDetailed',
  FILES_CANCEL_LIST: 'files:cancelList',
  FILES_READ_DETAILED: 'files:readDetailed',
  FILES_LIST: 'files:list',
  FILES_READ: 'files:read',
  FILES_READ_BINARY: 'files:readBinary',

  // Skills management
  SKILLS_UNLINK_FROM_AGENT: 'skills:unlinkFromAgent',
  SKILLS_REMOVE_ALL_FROM_AGENT: 'skills:removeAllFromAgent',
  SKILLS_CREATE_SYMLINKS: 'skills:createSymlinks',
  SKILLS_COPY_TO_AGENTS: 'skills:copyToAgents',
  // Skills bulk delete + undo
  SKILLS_DELETE_BATCH: 'skills:deleteSkills',
  SKILLS_CLEAR_ORPHAN_SYMLINKS: 'skills:clearOrphanSymlinks',
  SKILLS_CLEAR_BROKEN_SYMLINK_SLOTS: 'skills:clearBrokenSymlinkSlots',
  SKILLS_UNLINK_MANY_FROM_AGENT: 'skills:unlinkManyFromAgent',
  SKILLS_RESTORE_DELETED: 'skills:restoreDeletedSkills',
  SKILLS_DELETE_PROGRESS: 'skills:deleteProgress',

  // Skill lock (skills CLI .skill-lock.json) — stale-record detection + prune
  SKILLS_LOCK_SCAN_STALE: 'skills:lock:scanStale',
  SKILLS_LOCK_PRUNE: 'skills:lock:prune',
  SKILLS_LOCK_READ: 'skills:lock:read',

  // Protect: write bits and backups of Local skills, owned by the main process
  PROTECTION_CHECK: 'protection:check',
  PROTECTION_PROTECT: 'protection:protect',
  PROTECTION_REPAIR: 'protection:repair',
  PROTECTION_RESTORE: 'protection:restore',
  PROTECTION_UNPROTECT: 'protection:unprotect',
  PROTECTION_DELETE_BACKUPS: 'protection:deleteBackups',
  PROTECTION_ADOPT_SAVED: 'protection:adoptSaved',

  // Sync
  SYNC_PREVIEW: 'sync:preview',
  SYNC_EXECUTE: 'sync:execute',

  // Shell (main-process-only APIs exposed via IPC)
  SHELL_OPEN_EXTERNAL: 'shell:openExternal',

  // App CLI command (~/.local/bin/skills-desktop)
  CLI_COMMAND_GET_STATUS: 'cliCommand:getStatus',
  CLI_COMMAND_INSTALL: 'cliCommand:install',
  CLI_COMMAND_REMOVE: 'cliCommand:remove',

  // Update
  UPDATE_DOWNLOAD: 'update:download',
  UPDATE_INSTALL: 'update:install',
  UPDATE_CHECK: 'update:check',
  UPDATE_CHECKING: 'update:checking',
  UPDATE_AVAILABLE: 'update:available',
  UPDATE_NOT_AVAILABLE: 'update:not-available',
  UPDATE_PROGRESS: 'update:progress',
  UPDATE_DOWNLOADED: 'update:downloaded',
  UPDATE_ERROR: 'update:error',

  // Settings window
  SETTINGS_OPEN: 'settings:open',
  SETTINGS_GET: 'settings:get',
  SETTINGS_SET: 'settings:set',
  SETTINGS_CHANGED: 'settings:changed',

  // Background files and application are Main-owned; no renderer filesystem paths cross this API.
  BACKGROUNDS_LIST: 'backgrounds:list',
  BACKGROUNDS_IMPORT_IMAGE: 'backgrounds:importImage',
  BACKGROUNDS_DISCARD_DRAFT: 'backgrounds:discardDraft',
  BACKGROUNDS_PREVIEW: 'backgrounds:preview',
  BACKGROUNDS_APPLY: 'backgrounds:apply',
  BACKGROUNDS_CLEAR: 'backgrounds:clear',
  BACKGROUNDS_REMOVE_UPLOAD: 'backgrounds:removeUpload',
  BACKGROUNDS_SET_LAYOUT: 'backgrounds:setLayout',
  BACKGROUNDS_GET_SNAPSHOT: 'backgrounds:getSnapshot',
  BACKGROUNDS_RETRY_DISPLAY: 'backgrounds:retryDisplay',
  BACKGROUNDS_CHANGED: 'backgrounds:changed',

  // Theme (cross-window). Theme lives in renderer Redux + localStorage, not
  // in settings.json, so it has no main-process owner to broadcast from —
  // the window that changed it asks main to fan the resolved state out.
  THEME_BROADCAST: 'theme:broadcast',
  THEME_CHANGED: 'theme:changed',

  // View menu: main owns the shortcut, the renderer owns the Inspector.
  VIEW_TOGGLE_INSPECTOR: 'view:toggleInspector',
  VIEW_RESET_SIDEBAR_WIDTH: 'view:resetSidebarWidth',

  // Activity timeline (dashboard) — append-only event log persisted under
  // userData. `list` hydrates the widget on mount; `changed` broadcasts the
  // new log after each recorded add/remove/sync.
  ACTIVITY_LIST: 'activity:list',
  ACTIVITY_CHANGED: 'activity:changed',

  // Folder actions (Reveal in Finder, Open in Terminal)
  FOLDER_REVEAL_IN_FINDER: 'folder:revealInFinder',
  FOLDER_OPEN_IN_TERMINAL: 'folder:openInTerminal',

  // Main window introspection — used by Settings → "Use current window size"
  // to capture the live bounds before persisting them as the launch size.
  WINDOW_GET_MAIN_BOUNDS: 'window:getMainBounds',
} as const

export type IpcChannel = (typeof IPC_CHANNELS)[keyof typeof IPC_CHANNELS]
