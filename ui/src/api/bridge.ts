/**
 * Rust 后端调用封装。
 * 只做类型声明与 invoke，业务判断全部留在 Rust 侧。
 */
import { invoke, isTauri } from '@tauri-apps/api/core'

export interface AppInfo {
  version: string
  os: string
  arch: string
  dataDir: string
  gameDir: string
  website: string
}

export interface PreflightIssue {
  level: 'info' | 'warn' | 'error'
  message: string
}

export interface Settings {
  source: 'bmclapi' | 'official'
  versionId: string
  playerName: string
  memoryMB: number
  javaPath: string
  gameDir: string
  extraGameDirs: string[]
  autoUpdate: boolean
  versionIsolation: 'all' | 'off' | 'version'
  crashWatch: boolean
  checkDownloads: boolean
  uiTheme: 'pcl' | 'bmcl'
  language: string
  [key: string]: unknown
}

export interface VersionInfo {
  id: string
  name: string
  type: string
  javaMajor: number
  loader: string
  lastPlayed: string | null
}

export interface VersionState {
  gameDir: string
  valid: boolean
  versions: VersionInfo[]
  candidates: string[]
}

export interface JavaInfo {
  path: string
  version: string
  major: number
  vendor: string
  ok: boolean
  message: string
}

export interface RuntimeInfo {
  name: string
  label: string
  version: string
}

export interface LaunchResult {
  pid: number
  versionId: string
  command: string
}

export interface RemoteVersion {
  id: string
  type: string
  url: string
  time: string
  releaseTime: string
}

export interface RemoteManifest {
  source: string
  latest: { release: string; snapshot: string }
  versions: RemoteVersion[]
}

export interface Notice {
  id: string
  title: string
  body: string
  date: string
  level: 'info' | 'warning' | 'danger'
  url: string
}

export interface Account {
  id: string
  type: 'offline' | 'microsoft'
  name: string
  uuid: string
  createdAt?: string
  updatedAt?: string
  [key: string]: unknown
}

export interface AccountsData {
  active: string
  accounts: Account[]
}

export interface SkinRecord {
  id: string
  name: string
  variant: 'classic' | 'slim'
  source: string
  account: string
  file: string
  at: string
}

export interface CapeItem {
  id: string
  alias: string
  url: string
  active: boolean
}

export interface ModProject {
  id: string
  slug: string
  title: string
  author: string
  description: string
  downloads: number
  iconUrl: string
  categories: string[]
  versions: string[]
  projectType: string
  source: 'modrinth' | 'curseforge'
  webUrl?: string
}

export interface ModFile {
  id: string
  name: string
  versionNumber: string
  gameVersions: string[]
  loaders: string[]
  fileName: string
  fileUrl: string
  fileSize: number
  datePublished: string
  source: string
}

export interface InstalledMod {
  name: string
  size: number
  modifiedAt: number
}

export interface OnlineStatus {
  status: 'idle' | 'preparing' | 'running' | 'error'
  mode: 'host' | 'join' | ''
  progress: number
  message: string
  code: string
  address: string
  port: number
}

export interface RepairIssue {
  id: string
  title: string
  status: 'ok' | 'fixed' | 'fail' | 'skip'
  detail: string
}

export interface RepairReport {
  ok: boolean
  needFix?: boolean
  changedSettings?: boolean
  fixed?: number
  failed?: number
  issues: RepairIssue[]
  settings?: Settings
}

export interface UpdateAsset {
  name: string
  size: number
  url: string
  mirrors: string[]
  contentType: string
}

export interface UpdateRelease {
  tag: string
  version: string
  name: string
  notes: string
  htmlUrl: string
  publishedAt: string
  assets: UpdateAsset[]
}

export interface UpdateResult {
  hasUpdate: boolean
  currentVersion: string
  release: UpdateRelease
  asset: UpdateAsset | null
  source: string
  sourceId: string
}

export interface ThemePreset {
  key: string
  label: string
  dark: boolean
  vars: Record<string, string>
}

export interface MusicTrack {
  id: string
  source: string
  title: string
  author: string
  cover: string
  duration: string
  play: number
  pubdate: number
}

export interface MusicResolved {
  id: string
  source: string
  url: string
  backupUrls: string[]
  title: string
  author: string
  cover: string
  duration: number
}

const available = isTauri()

/** 网页预览（vite dev / 静态站点）下没有 Rust 后端，调用会抛错。 */
async function call<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  if (!available) throw new Error('当前环境没有 Rust 后端：' + command)
  return invoke<T>(command, args)
}

export const bridge = {
  tauri: available,

  appInfo: () => call<AppInfo>('app_info'),
  preflight: () => call<PreflightIssue[]>('preflight'),
  openExternal: (url: string) => call<void>('open_external_url', { url }),
  openPath: (path: string) => call<void>('open_path', { path }),
  pickDirectory: (title?: string) => call<string | null>('pick_directory', { title }),
  pickFile: (title?: string) => call<string | null>('pick_any_file', { title }),
  notices: () => call<{ notices: Notice[] }>('notices_fetch'),
  festival: () => call<Record<string, unknown>>('festival_get'),
  osInfo: () => call<{ platform: string; version: string; arch: string }>('os_info'),
  clientIp: () => call<string>('client_ip'),
  reportLaunch: () => call<{ enabled: boolean; ip: string; banned: boolean; reason: string }>(
    'report_launch',
  ),

  minimize: () => call<void>('window_minimize'),
  maximize: () => call<boolean>('window_maximize'),
  close: () => call<void>('window_close'),

  getSettings: () => call<Settings>('settings_get'),
  saveSettings: (settings: Partial<Settings>) => call<Settings>('settings_save', { settings }),
  getVersionSettings: (versionId: string) =>
    call<Settings>('settings_get_version', { versionId }),
  saveVersionSettings: (versionId: string, patch: Partial<Settings>) =>
    call<Settings>('settings_save_version', { versionId, patch }),
  clearVersionSettings: (versionId: string) =>
    call<Settings>('settings_clear_version', { versionId }),

  listVersions: () => call<VersionState>('versions_list'),
  rescanVersions: () => call<VersionState>('versions_rescan'),
  scanGameDirs: () => call<string[]>('game_scan_dirs'),
  setGameDir: (dir: string) => call<Settings>('game_set_dir', { dir }),

  remoteVersions: () => call<RemoteManifest>('versions_remote'),
  installVersion: (versionId: string) => call<Record<string, unknown>>('versions_install', { versionId }),
  installFabric: (gameVersion: string, loaderVersion = '') =>
    call<Record<string, unknown>>('versions_install_fabric', { gameVersion, loaderVersion }),
  installForge: (gameVersion: string, loader: string, loaderVersion = '') =>
    call<Record<string, unknown>>('versions_install_forge', { gameVersion, loader, loaderVersion }),
  installOptifine: (gameVersion: string, loaderVersion = '') =>
    call<Record<string, unknown>>('versions_install_optifine', { gameVersion, loaderVersion }),
  forgeLoaders: (gameVersion: string, loader: string) =>
    call<{ version: string; tag?: string }[]>('forge_loaders', { gameVersion, loader }),
  fabricLoaders: (gameVersion: string) =>
    call<{ version: string; stable: boolean }[]>('fabric_loaders', { gameVersion }),
  optifineLoaders: (gameVersion: string) =>
    call<{ version: string; type: string; patch: string; filename: string }[]>(
      'optifine_loaders',
      { gameVersion },
    ),
  deleteVersion: (versionId: string) => call<Record<string, unknown>>('versions_delete', { versionId }),
  listSaves: (versionId?: string) =>
    call<{ name: string; lastPlayed: number; dir: string }[]>('saves_list', { versionId }),

  probeJava: (path: string) => call<JavaInfo>('java_probe', { path }),
  listJava: () => call<JavaInfo[]>('java_list'),
  scanJava: () => call<JavaInfo[]>('java_scan'),
  pickJavaDirs: () => call<{ canceled: boolean; added: string[] }>('java_pick_dirs'),
  scanJavaDir: (dir: string) =>
    call<{ found: number; list: JavaInfo[] }>('java_scan_dir', { dir }),
  rescanJava: () => call<JavaInfo[]>('java_rescan'),
  removeJavaDir: (dir: string) =>
    call<{ javaDirs: string[]; javaList: JavaInfo[] }>('java_remove_dir', { dir }),
  setDefaultJava: (path: string) => call<Settings>('java_set_default', { path }),
  javaRuntimes: () => call<RuntimeInfo[]>('java_runtimes'),
  javaDefaultDir: () => call<string>('java_default_dir'),
  downloadJava: (payload: { dir: string; name?: string; major?: number }) =>
    call<{ reused: boolean; java: JavaInfo | null; list: JavaInfo[]; javaPath: string }>(
      'java_download',
      { payload },
    ),
  javaAutofillPlan: () => call<Record<string, unknown>>('java_autofill_plan'),
  javaAutofill: (payload: { dir: string }) =>
    call<Record<string, unknown>>('java_autofill', { payload }),

  launch: (versionId: string) => call<LaunchResult>('game_launch', { versionId }),
  stop: () => call<void>('game_stop'),
  openGameDir: (versionId?: string) => call<string>('game_open_dir', { versionId }),
  diagnoseCrash: (exitCode?: number) => call<Record<string, unknown>>('crash_diagnose', { exitCode }),

  accounts: () => call<AccountsData>('account_list'),
  activeAccount: () => call<Account | null>('account_active'),
  addAccount: (name: string) => call<Account>('account_add', { name }),
  removeAccount: (id: string) => call<AccountsData>('account_remove', { id }),
  setActiveAccount: (id: string) => call<Account>('account_set_active', { id }),
  msLoginStart: () =>
    call<{
      flowId: string
      userCode: string
      verificationUri: string
      expiresIn: number
      interval: number
      message: string
    }>('account_ms_start'),
  msLoginPoll: (flowId: string) =>
    call<{ pending: boolean; slowDown?: boolean; interval?: number; account?: Account }>(
      'account_ms_poll',
      { flowId },
    ),
  msLoginCancel: (flowId: string) => call<Record<string, unknown>>('account_ms_cancel', { flowId }),
  refreshAccount: (id: string) => call<Account>('account_refresh', { id }),
  uploadSkin: (variant: string, filePath?: string) =>
    call<{ ok: boolean; record: SkinRecord }>('account_skin_upload', { variant, filePath }),
  resetSkin: () => call<Record<string, unknown>>('account_skin_reset'),
  skinHistory: () => call<SkinRecord[]>('skin_history'),
  removeSkinHistory: (id: string) => call<Record<string, unknown>>('skin_remove_history', { id }),
  applySkinHistory: (id: string, variant = '') =>
    call<Record<string, unknown>>('skin_apply_history', { id, variant }),
  skinCapes: () => call<CapeItem[]>('skin_capes'),
  setCape: (capeId: string) => call<Record<string, unknown>>('skin_set_cape', { capeId }),
  clearCape: () => call<Record<string, unknown>>('skin_clear_cape'),
  skinCurrentFile: () => call<string | null>('skin_current_file'),

  searchMods: (query: string, options: Record<string, unknown>) =>
    call<ModProject[]>('mods_search', { query, options }),
  modVersions: (source: string, projectId: string, gameVersion?: string) =>
    call<ModFile[]>('mods_versions', { source, projectId, gameVersion }),
  installMod: (modVersion: ModFile, projectType?: string, versionId?: string) =>
    call<{ path: string; size: number; type: string }>('mods_install', {
      modVersion,
      projectType,
      versionId,
    }),
  installedMods: (kind: string, versionId?: string) =>
    call<InstalledMod[]>('mods_list', { kind, versionId }),
  openModsDir: (kind: string, versionId?: string) =>
    call<string>('mods_open_dir', { kind, versionId }),

  cleanJunk: () => call<{ freed: number; removed: number; errors: number }>('tools_clean_junk'),
  launchCount: () => call<number>('tools_launch_count'),
  createShortcut: () => call<{ path: string }>('tools_create_shortcut'),
  downloadFile: (url: string, destDir?: string, fileName?: string) =>
    call<{ path: string; bytes: number }>('download_file', { url, destDir, fileName }),
  downloadSkin: (playerName: string) => call<{ path: string; bytes: number }>('download_skin', {
    playerName,
  }),

  netCheck: () => call<{ allowed: boolean; url?: string; status?: number; reason?: string }>(
    'net_check',
  ),
  checkUpdate: (preferMirror = false) => call<UpdateResult>('update_check', { preferMirror }),
  applyUpdate: (asset: UpdateAsset, openFolder = false) =>
    call<{ url: string; size: number; path: string }>('update_apply', { asset, openFolder }),
  repairScan: () => call<RepairReport>('repair_scan'),
  repairRun: () => call<RepairReport>('repair_run'),

  themePresets: () => call<ThemePreset[]>('theme_presets'),
  pickWallpaper: () =>
    call<{ canceled: boolean; path?: string; type?: 'image' | 'video' }>('wallpaper_pick'),
  clearWallpaper: () => call<Record<string, unknown>>('wallpaper_clear'),

  aiChat: (payload: Record<string, unknown>) =>
    call<{ reply: string; model: string; builtin: boolean; provider: string }>('ai_chat', {
      payload,
    }),
  aiCrash: (payload: Record<string, unknown>) =>
    call<{ report: Record<string, unknown>; question: string; answer: { reply: string } }>(
      'ai_crash',
      { payload },
    ),

  musicSearch: (keyword: string, page = 1, source = 'bilibili') =>
    call<MusicTrack[]>('music_search', { keyword, page, source }),
  musicResolve: (id: string, source = 'bilibili') =>
    call<MusicResolved>('music_resolve', { id, source }),

  onlineJoin: (code: string) =>
    call<{ code: string; address: string; port: number }>('online_join', { code }),
  onlineHost: (port: number) =>
    call<{ code: string; address: string; port: number }>('online_host', { port }),
  onlineStop: () => call<Record<string, unknown>>('online_stop'),
  onlineStatus: () => call<OnlineStatus>('online_status'),
}

export type Bridge = typeof bridge
