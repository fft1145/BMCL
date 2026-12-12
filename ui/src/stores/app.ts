import { defineStore } from 'pinia'
import { listen, type UnlistenFn } from '@tauri-apps/api/event'
import {
  bridge,
  type Account,
  type JavaInfo,
  type Notice,
  type OnlineStatus,
  type Settings,
  type VersionInfo,
} from '@/api/bridge'

interface InstallState {
  running: boolean
  stage: string
  done: number
  total: number
}

interface AppState {
  ready: boolean
  busy: boolean
  error: string | null
  info: {
    version: string
    os: string
    arch: string
    dataDir: string
    gameDir: string
    website: string
  } | null
  settings: Settings | null
  versions: VersionInfo[]
  gameDir: string
  gameDirValid: boolean
  javaList: JavaInfo[]
  selectedVersion: string
  launching: boolean
  logs: string[]
  accounts: Account[]
  activeAccountId: string
  activeAccount: Account | null
  notices: Notice[]
  install: InstallState
  online: OnlineStatus
  launchCount: number
  repairReport: Record<string, unknown> | null
}

let unlisten: UnlistenFn[] = []

export const useAppStore = defineStore('app', {
  state: (): AppState => ({
    ready: false,
    busy: false,
    error: null,
    info: null,
    settings: null,
    versions: [],
    gameDir: '',
    gameDirValid: false,
    javaList: [],
    selectedVersion: '',
    launching: false,
    logs: [],
    accounts: [],
    activeAccountId: '',
    activeAccount: null,
    notices: [],
    install: { running: false, stage: '', done: 0, total: 0 },
    online: { status: 'idle', mode: '', progress: 0, message: '', code: '', address: '', port: 0 },
    launchCount: 0,
    repairReport: null,
  }),

  getters: {
    currentVersion(state): VersionInfo | undefined {
      return (
        state.versions.find((item) => item.id === state.selectedVersion) ?? state.versions[0]
      )
    },
    defaultJava(state): JavaInfo | undefined {
      const path = state.settings?.javaPath
      return state.javaList.find((item) => item.path === path) ?? state.javaList.find((i) => i.ok)
    },
    playerLabel(state): string {
      return (
        state.activeAccount?.name ||
        state.settings?.playerName ||
        '未登录'
      )
    },
  },

  actions: {
    log(line: string) {
      this.logs.push(line)
      if (this.logs.length > 400) this.logs.splice(0, this.logs.length - 400)
    },

    async initialize() {
      if (!bridge.tauri) {
        this.ready = true
        this.error = '网页预览模式：未检测到 Rust 后端，功能不可用。'
        return
      }
      try {
        this.info = await bridge.appInfo()
      } catch (error) {
        this.log('读取应用信息失败：' + String(error))
      }
      try {
        this.settings = await bridge.getSettings()
        this.gameDir = this.settings.gameDir
      } catch (error) {
        this.error = String(error)
      }
      await Promise.all([
        this.refreshVersions(),
        this.refreshJava(),
        this.refreshAccounts(),
        this.refreshNotices(),
      ])
      await this.bindEvents()
      void bridge
        .launchCount()
        .then((count) => {
          this.launchCount = count
        })
        .catch(() => undefined)
      void this.refreshOnline()
      this.ready = true
    },

    async bindEvents() {
      if (unlisten.length || !bridge.tauri) return
      unlisten = await Promise.all([
        listen<string>('game:log', (event) => this.log(event.payload)),
        listen<string>('game:state', (event) => {
          this.launching = event.payload === 'running'
          this.log('游戏状态：' + event.payload)
        }),
        listen<{ stage: string; done: number; total: number }>('install:progress', (event) => {
          this.install = {
            running: event.payload.stage !== '完成',
            stage: event.payload.stage,
            done: event.payload.done,
            total: event.payload.total,
          }
          if (event.payload.stage === '完成') {
            this.log('安装完成，正在刷新版本列表')
            void this.refreshVersions()
          }
        }),
        listen<{ percent: number }>('download:progress', (event) => {
          this.install = {
            running: (event.payload.percent ?? 0) < 100,
            stage: '下载文件',
            done: event.payload.percent ?? 0,
            total: 100,
          }
        }),
        listen<OnlineStatus | string>('online:status', (event) => {
          void this.refreshOnline()
          if (typeof event.payload === 'string') this.log('联机状态：' + event.payload)
        }),
      ])
    },

    async refreshVersions() {
      if (!bridge.tauri) return
      try {
        const state = await bridge.listVersions()
        this.versions = state.versions
        this.gameDir = state.gameDir
        this.gameDirValid = state.valid
        if (!this.versions.some((item) => item.id === this.selectedVersion)) {
          this.selectedVersion = this.settings?.versionId || this.versions[0]?.id || ''
        }
      } catch (error) {
        this.error = String(error)
      }
    },

    async refreshJava() {
      if (!bridge.tauri) return
      try {
        this.javaList = await bridge.listJava()
      } catch (error) {
        this.log('扫描 Java 失败：' + String(error))
      }
    },

    async scanJava() {
      if (!bridge.tauri) return
      this.busy = true
      try {
        this.javaList = await bridge.scanJava()
      } catch (error) {
        this.error = String(error)
      } finally {
        this.busy = false
      }
    },

    async refreshNotices() {
      if (!bridge.tauri) return
      try {
        const data = await bridge.notices()
        this.notices = data.notices ?? []
      } catch (error) {
        this.log('读取公告失败：' + String(error))
      }
    },

    async refreshAccounts() {
      if (!bridge.tauri) return
      try {
        const data = await bridge.accounts()
        this.accounts = data.accounts ?? []
        this.activeAccountId = data.active ?? ''
        this.activeAccount = await bridge.activeAccount()
      } catch (error) {
        this.log('读取账号失败：' + String(error))
      }
    },

    async addOfflineAccount(name: string) {
      if (!bridge.tauri) return
      this.busy = true
      try {
        await bridge.addAccount(name)
        await this.refreshAccounts()
      } catch (error) {
        this.error = String(error)
      } finally {
        this.busy = false
      }
    },

    async removeAccount(id: string) {
      if (!bridge.tauri) return
      await bridge.removeAccount(id)
      await this.refreshAccounts()
    },

    async selectAccount(id: string) {
      if (!bridge.tauri) return
      await bridge.setActiveAccount(id)
      await this.refreshAccounts()
    },

    async refreshAccount(id: string) {
      if (!bridge.tauri) return
      this.busy = true
      try {
        await bridge.refreshAccount(id)
        await this.refreshAccounts()
      } catch (error) {
        this.error = String(error)
      } finally {
        this.busy = false
      }
    },

    /** 微软设备码登录：返回设备码，后台自动轮询。 */
    async startMicrosoftLogin(): Promise<{ flowId: string; userCode: string; verificationUri: string }> {
      if (!bridge.tauri) throw new Error('没有 Rust 后端')
      const flow = await bridge.msLoginStart()
      void this.pollMicrosoftLogin(flow.flowId, flow.interval)
      return flow
    },

    async pollMicrosoftLogin(flowId: string, interval: number) {
      let wait = Math.max(3, interval) * 1000
      const deadline = Date.now() + 15 * 60 * 1000
      while (Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, wait))
        try {
          const result = await bridge.msLoginPoll(flowId)
          if (!result.pending) {
            this.log('正版登录成功')
            await this.refreshAccounts()
            return
          }
          if (result.slowDown && result.interval) wait = result.interval * 1000
        } catch (error) {
          this.error = String(error)
          return
        }
      }
      this.error = '登录超时，请重新发起'
    },

    async save(patch: Partial<Settings>) {
      if (!bridge.tauri) return
      this.settings = await bridge.saveSettings({
        ...(this.settings ?? {}),
        ...patch,
      } as Settings)
    },

    async pickGameDir() {
      if (!bridge.tauri) return
      const dir = await bridge.pickDirectory('选择 Minecraft 游戏目录')
      if (!dir) return
      this.settings = await bridge.setGameDir(dir)
      await this.refreshVersions()
    },

    selectVersion(id: string) {
      this.selectedVersion = id
      void this.save({ versionId: id })
    },

    async launch() {
      const version = this.currentVersion
      if (!version || this.launching) return
      this.busy = true
      this.error = null
      try {
        const result = await bridge.launch(version.id)
        this.launching = true
        this.log(`已启动 ${version.id}（PID ${result.pid}）`)
        this.launchCount = await bridge.launchCount().catch(() => this.launchCount)
      } catch (error) {
        this.error = String(error)
      } finally {
        this.busy = false
      }
    },

    async stop() {
      if (!bridge.tauri) return
      try {
        await bridge.stop()
      } catch (error) {
        this.error = String(error)
      }
      this.launching = false
    },

    async openGameDir() {
      if (!bridge.tauri) return
      try {
        await bridge.openGameDir(this.selectedVersion)
      } catch (error) {
        this.error = String(error)
      }
    },

    async openWebsite() {
      const url = this.info?.website || 'https://bmcl26.traesite.cn'
      if (!bridge.tauri) {
        window.open(url, '_blank', 'noopener,noreferrer')
        return
      }
      await bridge.openExternal(url)
    },

    async refreshOnline() {
      if (!bridge.tauri) return
      try {
        this.online = await bridge.onlineStatus()
      } catch (error) {
        this.log('读取联机状态失败：' + String(error))
      }
    },

    async deleteVersion(id: string) {
      if (!bridge.tauri) return
      this.busy = true
      try {
        await bridge.deleteVersion(id)
        await this.refreshVersions()
        if (this.selectedVersion === id) this.selectedVersion = this.versions[0]?.id ?? ''
      } catch (error) {
        this.error = String(error)
      } finally {
        this.busy = false
      }
    },
  },
})

export type { Account }
