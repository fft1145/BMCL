'use strict';

const { contextBridge, ipcRenderer } = require('electron');

function on(channel, handler) {
  const wrapped = (event, payload) => handler(payload);
  ipcRenderer.on(channel, wrapped);
  return () => ipcRenderer.removeListener(channel, wrapped);
}

contextBridge.exposeInMainWorld('bmcl', {
  // 基础
  openPrivacy: () => ipcRenderer.invoke('shell:openPrivacy'),
  info: () => ipcRenderer.invoke('app:info'),
  preflight: () => ipcRenderer.invoke('preflight'),
  getNotices: () => ipcRenderer.invoke('notices:fetch'),
  getFestival: () => ipcRenderer.invoke('festival:get'),

  // 设置
  getSettings: () => ipcRenderer.invoke('settings:get'),
  saveSettings: (value) => ipcRenderer.invoke('settings:save', value),
  getVersionSettings: (versionId) => ipcRenderer.invoke('settings:getVersion', versionId),
  saveVersionSettings: (versionId, patch) => ipcRenderer.invoke('settings:saveVersion', versionId, patch),
  clearVersionSettings: (versionId) => ipcRenderer.invoke('settings:clearVersion', versionId),

  // 版本
  listInstalled: () => ipcRenderer.invoke('versions:installed'),
  deleteVersion: (id) => ipcRenderer.invoke('versions:delete', id),
  listSaves: () => ipcRenderer.invoke('saves:list'),
  listRemote: () => ipcRenderer.invoke('versions:list'),
  installVersion: (id) => ipcRenderer.invoke('versions:install', id),
  installFabric: (gameVersion, loaderVersion) => ipcRenderer.invoke('versions:installFabric', gameVersion, loaderVersion),
  installForge: (gameVersion, loader, loaderVersion) => ipcRenderer.invoke('versions:installForge', gameVersion, loader, loaderVersion),
  installOptifine: (gameVersion, loaderVersion) => ipcRenderer.invoke('versions:installOptifine', gameVersion, loaderVersion),
  listForgeLoaders: (gameVersion, loader) => ipcRenderer.invoke('forge:loaders', gameVersion, loader),
  listOptifineLoaders: (gameVersion) => ipcRenderer.invoke('optifine:loaders', gameVersion),
  listFabricLoaders: (gameVersion) => ipcRenderer.invoke('fabric:loaders', gameVersion),

  // 游戏
  launch: (id) => ipcRenderer.invoke('game:launch', id),

  // 基岩版
  bedrock: {
    status: () => ipcRenderer.invoke('bedrock:status'),
    launch: () => ipcRenderer.invoke('bedrock:launch'),
    openStore: () => ipcRenderer.invoke('bedrock:store'),
    openDir: () => ipcRenderer.invoke('bedrock:openDir'),
    mods: () => ipcRenderer.invoke('bedrock:mods'),
    importPacks: () => ipcRenderer.invoke('bedrock:import'),
    removeMod: (type, id) => ipcRenderer.invoke('bedrock:remove', type, id),
    downloads: () => ipcRenderer.invoke('bedrock:downloads'),
    refresh: () => ipcRenderer.invoke('bedrock:refresh'),
    latest: () => ipcRenderer.invoke('bedrock:latest'),
    downloadsDir: () => ipcRenderer.invoke('bedrock:downloadsDir'),
    addDownload: (entry) => ipcRenderer.invoke('bedrock:addDownload', entry),
    removeDownload: (id) => ipcRenderer.invoke('bedrock:removeDownload', id),
    openLink: (url) => ipcRenderer.invoke('bedrock:openLink', url)
  },
  stop: () => ipcRenderer.invoke('game:stop'),
  openGameDir: () => ipcRenderer.invoke('game:openDir'),
  scanGameDirs: () => ipcRenderer.invoke('game:scanDirs'),
  setGameDir: (dir) => ipcRenderer.invoke('game:setDir', dir),
  rescanVersions: () => ipcRenderer.invoke('versions:rescan'),
  pickDirectory: (title) => ipcRenderer.invoke('dialog:pickDir', title),
  pickFile: (title) => ipcRenderer.invoke('dialog:pickFile', title),

  // 崩溃 / 网络 / 更新
  diagnoseCrash: () => ipcRenderer.invoke('crash:diagnose'),
  checkNetwork: () => ipcRenderer.invoke('net:check'),
  checkUpdate: (opts) => ipcRenderer.invoke('update:check', opts),
  applyUpdate: (release) => ipcRenderer.invoke('update:apply', release),

  // Java / 修复
  probeJava: (javaPath) => ipcRenderer.invoke('java:probe', javaPath),
  scanRepair: () => ipcRenderer.invoke('repair:scan'),
  runRepair: () => ipcRenderer.invoke('repair:run'),

  // 账号
  listAccounts: () => ipcRenderer.invoke('account:list'),
  getActiveAccount: () => ipcRenderer.invoke('account:active'),
  addAccount: (name) => ipcRenderer.invoke('account:add', name),
  removeAccount: (id) => ipcRenderer.invoke('account:remove', id),
  setActiveAccount: (id) => ipcRenderer.invoke('account:setActive', id),
  msLoginStart: () => ipcRenderer.invoke('account:msStart'),
  msLoginPoll: (flowId) => ipcRenderer.invoke('account:msPoll', flowId),
  msLoginCancel: (flowId) => ipcRenderer.invoke('account:msCancel', flowId),
  refreshAccount: (id) => ipcRenderer.invoke('account:refresh', id),
  uploadSkin: (variant) => ipcRenderer.invoke('account:skinUpload', variant),
  resetSkin: () => ipcRenderer.invoke('account:skinReset'),

  // 模组
  searchMods: (query, options) => ipcRenderer.invoke('mods:search', query, options),
  getModVersions: (source, projectId, gameVersion) => ipcRenderer.invoke('mods:versions', source, projectId, gameVersion),
  getModDetail: (source, projectId) => ipcRenderer.invoke('mods:detail', source, projectId),
  installMod: (modVersion, projectType, versionId) => ipcRenderer.invoke('mods:install', modVersion, projectType, versionId),
  listInstalledMods: (type, versionId) => ipcRenderer.invoke('mods:list', type, versionId),
  openModsDir: (type, versionId) => ipcRenderer.invoke('mods:openDir', type, versionId),

  // 陶瓦联机
  onlineJoin: (code) => ipcRenderer.invoke('online:join', code),
  onlineHost: (port) => ipcRenderer.invoke('online:host', port),
  onlineStop: () => ipcRenderer.invoke('online:stop'),
  onlineStatus: () => ipcRenderer.invoke('online:status'),
  onlineMembers: () => ipcRenderer.invoke('online:members'),

  // 跨启动器互通大厅
  onlineScaffoldJoin: (code) => ipcRenderer.invoke('online:scaffoldJoin', code),
  onlineScaffoldHost: (port) => ipcRenderer.invoke('online:scaffoldHost', port),
  onlineScaffoldStop: () => ipcRenderer.invoke('online:scaffoldStop'),
  onlineScaffoldStatus: () => ipcRenderer.invoke('online:scaffoldStatus'),
  onlineScaffoldMembers: () => ipcRenderer.invoke('online:scaffoldMembers'),
  onOnlineScaffoldStatus: (handler) => on('online:scaffoldStatus', handler),

  // 服务端下载与一键开服
  serverVersions: () => ipcRenderer.invoke('server:versions'),
  serverCreate: (options) => ipcRenderer.invoke('server:create', options),
  serverStop: () => ipcRenderer.invoke('server:stop'),
  serverStatus: () => ipcRenderer.invoke('server:status'),
  serverTunnel: () => ipcRenderer.invoke('server:tunnel'),
  onServerTunnel: (handler) => on('server:tunnel', handler),
  serverOpenDir: () => ipcRenderer.invoke('server:openDir'),
  onServerStatus: (handler) => on('server:status', handler),
  onServerLog: (handler) => on('server:log', handler),

  // Oracle Cloud 自动开服
  ociGetConfig: () => ipcRenderer.invoke('oci:getConfig'),
  ociSaveConfig: (patch) => ipcRenderer.invoke('oci:saveConfig', patch),
  ociGenKey: () => ipcRenderer.invoke('oci:genKey'),
  ociTest: () => ipcRenderer.invoke('oci:test'),
  ociDeploy: (options) => ipcRenderer.invoke('oci:deploy', options),
  ociCancel: () => ipcRenderer.invoke('oci:cancel'),
  ociStatus: () => ipcRenderer.invoke('oci:status'),
  ociOpenConsole: (target) => ipcRenderer.invoke('oci:openConsole', target),
  onOciStatus: (handler) => on('oci:status', handler),
  onOciLog: (handler) => on('oci:log', handler),

  // 工具
  cleanJunk: () => ipcRenderer.invoke('tools:cleanJunk'),
  getLaunchCount: () => ipcRenderer.invoke('tools:launchCount'),
  createShortcut: () => ipcRenderer.invoke('tools:createShortcut'),

  // 通用下载
  downloadFile: (url, destDir, fileName) => ipcRenderer.invoke('download:file', url, destDir, fileName),
  downloadSkin: (playerName) => ipcRenderer.invoke('download:skin', playerName),

  // 系统
  openExternal: (url) => ipcRenderer.invoke('shell:open', url),
  openPath: (target) => ipcRenderer.invoke('shell:openPath', target),
  launcherDataInfo: () => ipcRenderer.invoke('launcher:dataInfo'),
  launcherClearData: (key) => ipcRenderer.invoke('launcher:clearData', key),
  winMinimize: () => ipcRenderer.invoke('window:minimize'),
  winMaximize: () => ipcRenderer.invoke('window:maximize'),
  winClose: () => ipcRenderer.invoke('window:close'),

  // ===== 2.3.0 =====
  javaList: () => ipcRenderer.invoke('java:list'),
  javaPickDirs: () => ipcRenderer.invoke('java:pickDirs'),
  javaScanDir: (dir) => ipcRenderer.invoke('java:scanDir', dir),
  javaRescan: () => ipcRenderer.invoke('java:rescan'),
  javaRemoveDir: (dir) => ipcRenderer.invoke('java:removeDir', dir),
  javaSetDefault: (path) => ipcRenderer.invoke('java:setDefault', path),
  javaMajorDirs: () => ipcRenderer.invoke('java:majorDirs'),
  javaSetMajorDir: (major, dir) => ipcRenderer.invoke('java:setMajorDir', major, dir),
  javaClearMajorDir: (major) => ipcRenderer.invoke('java:clearMajorDir', major),
  javaRuntimes: () => ipcRenderer.invoke('java:runtimes'),
  javaDefaultDir: () => ipcRenderer.invoke('java:defaultDir'),
  javaDownload: (payload) => ipcRenderer.invoke('java:download', payload),
  javaAutofillPlan: () => ipcRenderer.invoke('java:autofillPlan'),
  javaAutofill: (payload) => ipcRenderer.invoke('java:autofill', payload),
  onJavaProgress: (handler) => on('java:progress', handler),
  onJavaAutofillProgress: (handler) => on('java:autofillProgress', handler),

  aiChat: (payload) => ipcRenderer.invoke('ai:chat', payload),
  aiCrash: (payload) => ipcRenderer.invoke('ai:crash', payload),
  aiTranslate: (payload) => ipcRenderer.invoke('ai:translate', payload),

  musicSearch: (keyword, page, source) => ipcRenderer.invoke('music:search', keyword, page, source),
  musicResolve: (id, source) => ipcRenderer.invoke('music:resolve', id, source),

  themePresets: () => ipcRenderer.invoke('theme:presets'),
  pickWallpaper: () => ipcRenderer.invoke('wallpaper:pick'),
  clearWallpaper: () => ipcRenderer.invoke('wallpaper:clear'),

  skinHistory: () => ipcRenderer.invoke('skin:history'),
  removeSkinHistory: (id) => ipcRenderer.invoke('skin:removeHistory', id),
  applySkinHistory: (id, variant) => ipcRenderer.invoke('skin:applyHistory', id, variant),
  skinCapes: () => ipcRenderer.invoke('skin:capes'),
  setCape: (capeId) => ipcRenderer.invoke('skin:setCape', capeId),
  clearCape: () => ipcRenderer.invoke('skin:clearCape'),
  skinCurrentFile: () => ipcRenderer.invoke('skin:currentFile'),
  skinCurrentCape: () => ipcRenderer.invoke('skin:currentCape'),
  uploadLocalSkin: (variant) => ipcRenderer.invoke('account:skinUploadLocal', variant),

  // 事件
  onLog: (handler) => on('app:log', handler),
  onGameLog: (handler) => on('game:log', handler),
  onGameState: (handler) => on('game:state', handler),
  onGameProgress: (handler) => on('game:progress', handler),
  onGameCrash: (handler) => on('game:crash', handler),
  onInstallProgress: (handler) => on('install:progress', handler),
  onUpdateProgress: (handler) => on('update:progress', handler),
  onDownloadProgress: (handler) => on('download:progress', handler),
  onCustomDownload: (handler) => on('download:custom', handler),
  onOnlineStatus: (handler) => on('online:status', handler),

  // 系统信息（用于启动器账号登录时上报）
  getOsInfo: () => ipcRenderer.invoke('os:info'),
  getClientIp: () => ipcRenderer.invoke('client:ip')
});
