<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import PCard from '@/components/widget/PCard.vue'
import PButton from '@/components/widget/PButton.vue'
import PHint from '@/components/widget/PHint.vue'
import PTextBox from '@/components/widget/PTextBox.vue'
import SetupItem from '@/components/widget/SetupItem.vue'
import { useAppStore } from '@/stores/app'
import {
  bridge,
  type JavaInfo,
  type RepairReport,
  type RuntimeInfo,
  type ThemePreset,
  type UpdateResult,
} from '@/api/bridge'

const store = useAppStore()

const settings = computed(() => store.settings)

const playerName = computed({
  get: () => settings.value?.playerName ?? '',
  set: (value: string) => void store.save({ playerName: value }),
})

const isolation = computed({
  get: () => settings.value?.versionIsolation ?? 'all',
  set: (value: string) =>
    void store.save({ versionIsolation: value as 'all' | 'off' | 'version' }),
})

const memory = computed({
  get: () => settings.value?.memoryMB ?? 2048,
  set: (value: number) => void store.save({ memoryMB: Number(value) }),
})

const source = computed({
  get: () => settings.value?.source ?? 'bmclapi',
  set: (value: string) => void store.save({ source: value as 'bmclapi' | 'official' }),
})

const aiProvider = computed({
  get: () => (settings.value?.aiProvider as string) ?? 'minimax',
  set: (value: string) => void store.save({ aiProvider: value }),
})

const aiApiKey = computed({
  get: () => (settings.value?.aiApiKey as string) ?? '',
  set: (value: string) => void store.save({ aiApiKey: value }),
})

const repair = ref<RepairReport | null>(null)
const repairing = ref(false)
const update = ref<UpdateResult | null>(null)
const checking = ref(false)
const updating = ref(false)

const runtimes = ref<RuntimeInfo[]>([])
const runtimeName = ref('')
const javaDir = ref('')
const javaBusy = ref(false)

const themes = ref<ThemePreset[]>([])
const themeKey = ref('default')

const netState = ref('')

function message(error: unknown) {
  store.error = String(error)
}

onMounted(async () => {
  if (!bridge.tauri) return
  try {
    runtimes.value = await bridge.javaRuntimes()
    runtimeName.value = runtimes.value[0]?.name ?? ''
    javaDir.value = await bridge.javaDefaultDir()
    themes.value = await bridge.themePresets()
    themeKey.value = (settings.value?.uiThemePreset as string) || 'default'
    applyTheme(themeKey.value)
  } catch (error) {
    message(error)
  }
})

function toggle(key: 'autoUpdate' | 'crashWatch' | 'checkDownloads', value: boolean) {
  void store.save({ [key]: value })
}

async function setDefaultJava(item: JavaInfo) {
  try {
    await bridge.setDefaultJava(item.path)
    await store.save({ javaPath: item.path })
    await store.refreshJava()
  } catch (error) {
    message(error)
  }
}

async function pickJavaDirs() {
  if (!bridge.tauri) return
  javaBusy.value = true
  try {
    const picked = await bridge.pickJavaDirs()
    for (const dir of picked.added) {
      await bridge.scanJavaDir(dir)
    }
    await store.refreshJava()
  } catch (error) {
    message(error)
  } finally {
    javaBusy.value = false
  }
}

async function downloadJava() {
  if (!bridge.tauri) return
  javaBusy.value = true
  try {
    const result = await bridge.downloadJava({ dir: javaDir.value, name: runtimeName.value })
    await store.refreshJava()
    if (result.javaPath) await store.save({ javaPath: result.javaPath })
  } catch (error) {
    message(error)
  } finally {
    javaBusy.value = false
  }
}

async function autofillJava() {
  if (!bridge.tauri) return
  javaBusy.value = true
  try {
    await bridge.javaAutofill({ dir: javaDir.value })
    await store.refreshJava()
  } catch (error) {
    message(error)
  } finally {
    javaBusy.value = false
  }
}

async function scanRepair() {
  repairing.value = true
  try {
    repair.value = await bridge.repairScan()
  } catch (error) {
    message(error)
  } finally {
    repairing.value = false
  }
}

async function runRepair() {
  repairing.value = true
  try {
    repair.value = await bridge.repairRun()
    await store.save({})
  } catch (error) {
    message(error)
  } finally {
    repairing.value = false
  }
}

async function checkUpdate() {
  checking.value = true
  try {
    update.value = await bridge.checkUpdate()
  } catch (error) {
    message(error)
  } finally {
    checking.value = false
  }
}

async function applyUpdate() {
  const asset = update.value?.asset
  if (!asset) return
  updating.value = true
  try {
    await bridge.applyUpdate(asset, true)
  } catch (error) {
    message(error)
  } finally {
    updating.value = false
  }
}

async function checkNet() {
  try {
    const result = await bridge.netCheck()
    netState.value = result.allowed
      ? `网络可用（HTTP ${result.status}）`
      : `网络异常：${result.reason ?? '未知原因'}`
  } catch (error) {
    netState.value = String(error)
  }
}

async function pickWallpaper() {
  try {
    const result = await bridge.pickWallpaper()
    if (!result.canceled) store.log('已设置背景：' + (result.path ?? ''))
  } catch (error) {
    message(error)
  }
}

async function clearWallpaper() {
  await bridge.clearWallpaper()
  store.log('已清除背景')
}

function applyTheme(key: string) {
  const preset = themes.value.find((item) => item.key === key)
  if (!preset) return
  const root = document.documentElement
  const map: Record<string, string> = {
    bg: '--base-background',
    side: '--color-background-soft',
    card: '--color-card',
    line: '--color-line',
    text: '--color-text-black',
    muted: '--color-text-grey',
    accent: '--color-tint',
    accentStrong: '--color-tint-dark',
    accentSoft: '--color-tint-lighter',
  }
  for (const [name, variable] of Object.entries(map)) {
    const value = preset.vars[name]
    if (value) root.style.setProperty(variable, value)
  }
}

async function selectTheme(key: string) {
  themeKey.value = key
  applyTheme(key)
  await store.save({ uiThemePreset: key })
}

async function cleanJunk() {
  try {
    const result = await bridge.cleanJunk()
    store.log(`已清理 ${result.removed} 个文件，释放 ${result.freed} 字节`)
  } catch (error) {
    message(error)
  }
}

async function shortcut() {
  try {
    const result = await bridge.createShortcut()
    store.log('快捷方式已创建：' + result.path)
  } catch (error) {
    message(error)
  }
}
</script>

<template>
  <section class="pcl-page">
    <PHint v-if="!store.ready" severity="info">正在读取设置…</PHint>
    <PHint v-if="store.error" severity="error">{{ store.error }}</PHint>

    <PCard title="启动设置" default-fold-status="unfold">
      <div class="pcl-card-body">
        <div class="settings-grid">
          <SetupItem label="玩家名">
            <PTextBox v-model="playerName" placeholder="离线模式玩家名" />
          </SetupItem>

          <SetupItem label="内存分配">
            <div class="memory-row">
              <input v-model.number="memory" type="range" min="512" max="16384" step="256" />
              <span class="memory-text">{{ memory }} MB</span>
            </div>
          </SetupItem>

          <SetupItem label="版本隔离">
            <div class="dropdown-wrapper">
              <select v-model="isolation">
                <option value="all">隔离所有实例</option>
                <option value="version">仅隔离版本文件</option>
                <option value="off">不隔离</option>
              </select>
            </div>
          </SetupItem>

          <SetupItem label="下载源">
            <div class="dropdown-wrapper">
              <select v-model="source">
                <option value="bmclapi">BMCLAPI（国内加速）</option>
                <option value="official">官方源</option>
              </select>
            </div>
          </SetupItem>

          <SetupItem label="自动检查更新">
            <PButton compact :type="settings?.autoUpdate ? 'tint' : 'default'" @click="toggle('autoUpdate', !settings?.autoUpdate)">
              {{ settings?.autoUpdate ? '已开启' : '已关闭' }}
            </PButton>
          </SetupItem>

          <SetupItem label="崩溃自检">
            <PButton compact :type="settings?.crashWatch ? 'tint' : 'default'" @click="toggle('crashWatch', !settings?.crashWatch)">
              {{ settings?.crashWatch ? '已开启' : '已关闭' }}
            </PButton>
          </SetupItem>

          <SetupItem label="AI 服务商">
            <div class="dropdown-wrapper">
              <select v-model="aiProvider">
                <option value="minimax">MiniMax（内置）</option>
                <option value="deepseek">DeepSeek（自填 Key）</option>
              </select>
            </div>
          </SetupItem>

          <SetupItem label="AI Key（可选）">
            <PTextBox v-model="aiApiKey" placeholder="留空使用内置公共 Key" />
          </SetupItem>
        </div>
      </div>
    </PCard>

    <PCard title="游戏目录" default-fold-status="unfold">
      <div class="pcl-card-body">
        <div class="path-row">
          <span class="path-text" :title="store.gameDir">{{ store.gameDir || '未设置' }}</span>
          <PButton @click="store.pickGameDir()">选择目录</PButton>
          <PButton :disabled="!store.gameDir" @click="store.openGameDir()">打开</PButton>
        </div>
      </div>
    </PCard>

    <PCard title="Java 环境" default-fold-status="unfold">
      <div class="pcl-card-body">
        <div v-for="item in store.javaList" :key="item.path" class="java-row">
          <span class="java-version">{{ item.version || item.major }}</span>
          <span class="java-path" :title="item.path">{{ item.path }}</span>
          <PButton compact @click="setDefaultJava(item)">设为默认</PButton>
        </div>
        <p v-if="!store.javaList.length" class="muted">还没有检测到 Java，点下面的按钮扫描。</p>

        <div class="row">
          <PTextBox v-model="javaDir" placeholder="Java 下载目录" />
          <div class="dropdown-wrapper">
            <select v-model="runtimeName">
              <option v-for="runtime in runtimes" :key="runtime.name" :value="runtime.name">
                {{ runtime.label }} · {{ runtime.version }}
              </option>
            </select>
          </div>
          <PButton compact :disabled="javaBusy" @click="downloadJava">下载</PButton>
        </div>

        <div class="pcl-button-row">
          <PButton :disabled="store.busy" @click="store.scanJava()">扫描 Java</PButton>
          <PButton :disabled="javaBusy" @click="pickJavaDirs">添加目录</PButton>
          <PButton :disabled="javaBusy" @click="autofillJava">一键补全</PButton>
        </div>
      </div>
    </PCard>

    <PCard title="界面" default-fold-status="fold">
      <div class="pcl-card-body">
        <div class="settings-grid">
          <SetupItem label="主题">
            <div class="dropdown-wrapper">
              <select :value="themeKey" @change="selectTheme(($event.target as HTMLSelectElement).value)">
                <option v-for="preset in themes" :key="preset.key" :value="preset.key">
                  {{ preset.label }}
                </option>
              </select>
            </div>
          </SetupItem>
        </div>
        <div class="pcl-button-row">
          <PButton compact @click="pickWallpaper">选择背景</PButton>
          <PButton compact @click="clearWallpaper">清除背景</PButton>
        </div>
      </div>
    </PCard>

    <PCard title="维护与更新" default-fold-status="fold">
      <div class="pcl-card-body">
        <div class="pcl-button-row">
          <PButton compact :disabled="repairing" @click="scanRepair">检查问题</PButton>
          <PButton compact :disabled="repairing" @click="runRepair">一键修复</PButton>
          <PButton compact :disabled="checking" @click="checkUpdate">
            {{ checking ? '检查中…' : '检查更新' }}
          </PButton>
          <PButton compact @click="checkNet">网络检测</PButton>
          <PButton compact @click="cleanJunk">清理垃圾</PButton>
          <PButton compact @click="shortcut">创建快捷方式</PButton>
        </div>
        <p v-if="netState" class="muted">{{ netState }}</p>

        <div v-if="repair" class="issue-list">
          <div v-for="issue in repair.issues" :key="issue.id" class="issue-row">
            <span class="issue-status" :data-status="issue.status">
              {{ issue.status === 'ok' ? '正常' : issue.status === 'fixed' ? '已修复' : issue.status === 'fail' ? '失败' : '待处理' }}
            </span>
            <span class="issue-title">{{ issue.title }}</span>
            <span class="issue-detail">{{ issue.detail }}</span>
          </div>
        </div>

        <div v-if="update" class="issue-list">
          <p class="muted">
            当前 {{ update.currentVersion }} ·
            {{ update.hasUpdate ? '发现新版本 ' + update.release.version : '已是最新版本' }}
          </p>
          <p v-if="update.hasUpdate" class="notes">{{ update.release.notes }}</p>
          <div v-if="update.hasUpdate" class="pcl-button-row">
            <PButton compact :disabled="updating" @click="applyUpdate">
              {{ updating ? '下载中…' : '下载更新包' }}
            </PButton>
            <PButton compact @click="store.openWebsite()">打开发布页</PButton>
          </div>
        </div>
      </div>
    </PCard>

    <PCard title="关于" default-fold-status="fold" fold-arrow="right">
      <div class="pcl-card-body about">
        <p>BMCL {{ store.info?.version }} · Minecraft 启动器</p>
        <p>数据目录：{{ store.info?.dataDir }}</p>
        <p>运行环境：{{ store.info?.os }} / {{ store.info?.arch }}</p>
        <div class="pcl-button-row">
          <PButton @click="store.openWebsite()">访问官网</PButton>
        </div>
      </div>
    </PCard>
  </section>
</template>

<style scoped>
.memory-row {
  display: flex;
  align-items: center;
  gap: 12px;
}

.memory-text {
  min-width: 90px;
  color: var(--color-text-grey);
  font-variant-numeric: tabular-nums;
}

.path-row,
.row {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
}

.path-text {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--color-text-grey);
}

.java-row {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
}

.java-version {
  min-width: 90px;
  color: var(--color-tint);
}

.java-path {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--color-text-grey);
}

.issue-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.issue-row {
  display: flex;
  gap: 10px;
  align-items: baseline;
  min-width: 0;
}

.issue-status {
  min-width: 48px;
  color: var(--color-text-grey);
  font-size: 12px;
}

.issue-status[data-status='fixed'],
.issue-status[data-status='ok'] {
  color: var(--color-tint);
}

.issue-status[data-status='fail'] {
  color: #c94f4f;
}

.issue-title {
  min-width: 150px;
  color: var(--color-text-black);
}

.issue-detail {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--color-text-grey);
}

.notes {
  white-space: pre-wrap;
  color: var(--color-text-grey);
  max-height: 180px;
  overflow-y: auto;
}

.muted {
  color: var(--color-text-grey);
}

.about {
  gap: 8px;
  color: var(--color-text-grey);
}
</style>
