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
  type CapeItem,
  type InstalledMod,
  type ModFile,
  type ModProject,
  type MusicResolved,
  type MusicTrack,
  type SkinRecord,
} from '@/api/bridge'

const store = useAppStore()

const offlineName = ref('')
const msFlow = ref<{ userCode: string; verificationUri: string } | null>(null)
const msBusy = ref(false)

const skins = ref<SkinRecord[]>([])
const capes = ref<CapeItem[]>([])

const modQuery = ref('')
const modSource = ref<'modrinth' | 'curseforge'>('modrinth')
const modKind = ref('mod')
const modResults = ref<ModProject[]>([])
const modFiles = ref<ModFile[]>([])
const modProject = ref<ModProject | null>(null)
const modBusy = ref(false)
const installed = ref<InstalledMod[]>([])

const musicKeyword = ref('')
const musicSource = ref<'bilibili' | 'netease'>('bilibili')
const musicList = ref<MusicTrack[]>([])
const current = ref<MusicResolved | null>(null)
const audio = ref<HTMLAudioElement | null>(null)
const playing = ref(false)

const aiInput = ref('')
const aiMessages = ref<{ role: 'user' | 'assistant'; content: string }[]>([])
const aiBusy = ref(false)

const crashReport = ref<Record<string, unknown> | null>(null)
const crashAnswer = ref('')
const crashBusy = ref(false)

const activeName = computed(() => store.activeAccount?.name ?? '')

onMounted(async () => {
  await Promise.all([loadSkins(), loadInstalled(), store.refreshAccounts()])
})

function message(error: unknown) {
  store.error = String(error)
}

async function addOffline() {
  if (!offlineName.value.trim()) return
  await store.addOfflineAccount(offlineName.value.trim())
  offlineName.value = ''
}

async function startMsLogin() {
  if (!bridge.tauri) return
  msBusy.value = true
  store.error = null
  try {
    const flow = await store.startMicrosoftLogin()
    msFlow.value = flow
    await bridge.openExternal(flow.verificationUri)
  } catch (error) {
    message(error)
  } finally {
    msBusy.value = false
  }
}

async function loadSkins() {
  if (!bridge.tauri) return
  try {
    skins.value = await bridge.skinHistory()
  } catch (error) {
    message(error)
  }
}

async function uploadSkin(variant: 'classic' | 'slim') {
  if (!bridge.tauri) return
  store.error = null
  try {
    await bridge.uploadSkin(variant)
    await loadSkins()
  } catch (error) {
    message(error)
  }
}

async function resetSkin() {
  try {
    await bridge.resetSkin()
  } catch (error) {
    message(error)
  }
}

async function applySkin(id: string) {
  try {
    await bridge.applySkinHistory(id)
  } catch (error) {
    message(error)
  }
}

async function removeSkin(id: string) {
  await bridge.removeSkinHistory(id)
  await loadSkins()
}

async function loadCapes() {
  try {
    capes.value = await bridge.skinCapes()
  } catch (error) {
    message(error)
  }
}

async function setCape(capeId: string) {
  try {
    await bridge.setCape(capeId)
    await loadCapes()
  } catch (error) {
    message(error)
  }
}

async function searchMods() {
  if (!bridge.tauri || !modQuery.value.trim()) return
  modBusy.value = true
  store.error = null
  modProject.value = null
  modFiles.value = []
  try {
    modResults.value = await bridge.searchMods(modQuery.value.trim(), {
      source: modSource.value,
      projectType: modKind.value,
      gameVersion: store.currentVersion?.id ?? '',
      limit: 20,
    })
  } catch (error) {
    message(error)
  } finally {
    modBusy.value = false
  }
}

async function openProject(project: ModProject) {
  modProject.value = project
  modFiles.value = []
  try {
    modFiles.value = await bridge.modVersions(
      project.source,
      project.id,
      store.currentVersion?.id ?? '',
    )
  } catch (error) {
    message(error)
  }
}

async function installFile(file: ModFile) {
  try {
    await bridge.installMod(file, modKind.value, store.selectedVersion)
    await loadInstalled()
  } catch (error) {
    message(error)
  }
}

async function loadInstalled() {
  try {
    installed.value = await bridge.installedMods(modKind.value, store.selectedVersion)
  } catch (error) {
    message(error)
  }
}

async function openModsDir() {
  try {
    await bridge.openModsDir(modKind.value, store.selectedVersion)
  } catch (error) {
    message(error)
  }
}

async function searchMusic() {
  if (!bridge.tauri || !musicKeyword.value.trim()) return
  try {
    musicList.value = await bridge.musicSearch(
      musicKeyword.value.trim(),
      1,
      musicSource.value,
    )
  } catch (error) {
    message(error)
  }
}

async function play(track: MusicTrack) {
  try {
    const resolved = await bridge.musicResolve(track.id, track.source)
    current.value = resolved
    audio.value?.pause()
    const element = new Audio(resolved.url)
    element.addEventListener('ended', () => {
      playing.value = false
    })
    audio.value = element
    await element.play()
    playing.value = true
  } catch (error) {
    message(error)
  }
}

function togglePlay() {
  const element = audio.value
  if (!element) return
  if (playing.value) {
    element.pause()
    playing.value = false
  } else {
    void element.play()
    playing.value = true
  }
}

async function sendAi() {
  const text = aiInput.value.trim()
  if (!text || aiBusy.value) return
  aiMessages.value.push({ role: 'user', content: text })
  aiInput.value = ''
  aiBusy.value = true
  try {
    const result = await bridge.aiChat({
      messages: aiMessages.value,
      provider: (store.settings?.aiProvider as string) || 'minimax',
      apiKey: (store.settings?.aiApiKey as string) || '',
    })
    aiMessages.value.push({ role: 'assistant', content: result.reply })
  } catch (error) {
    message(error)
  } finally {
    aiBusy.value = false
  }
}

async function diagnose() {
  crashBusy.value = true
  crashAnswer.value = ''
  try {
    crashReport.value = await bridge.diagnoseCrash()
  } catch (error) {
    message(error)
  } finally {
    crashBusy.value = false
  }
}

async function askAi() {
  if (crashBusy.value) return
  crashBusy.value = true
  try {
    const result = await bridge.aiCrash({ exitCode: crashReport.value?.exitCode ?? null })
    crashReport.value = result.report
    crashAnswer.value = result.answer?.reply ?? ''
  } catch (error) {
    message(error)
  } finally {
    crashBusy.value = false
  }
}
</script>

<template>
  <section class="pcl-page">
    <PHint v-if="store.error" severity="error">{{ store.error }}</PHint>

    <PCard title="账号" default-fold-status="unfold">
      <div class="pcl-card-body">
        <div v-for="account in store.accounts" :key="account.id" class="account-row">
          <span class="account-name" :class="{ active: account.id === store.activeAccountId }">
            {{ account.name }}
          </span>
          <span class="account-type">{{ account.type === 'microsoft' ? '正版' : '离线' }}</span>
          <span class="account-actions">
            <PButton compact :disabled="account.id === store.activeAccountId" @click="store.selectAccount(account.id)">
              选用
            </PButton>
            <PButton
              v-if="account.type === 'microsoft'"
              compact
              @click="store.refreshAccount(account.id)"
            >
              刷新
            </PButton>
            <PButton compact @click="store.removeAccount(account.id)">删除</PButton>
          </span>
        </div>
        <p v-if="!store.accounts.length" class="muted">还没有账号，先添加一个离线账号就能开始游戏。</p>

        <div class="settings-grid">
          <SetupItem label="离线账号">
            <div class="row">
              <PTextBox v-model="offlineName" placeholder="玩家名（字母数字下划线）" />
              <PButton compact :disabled="!offlineName.trim()" @click="addOffline">添加</PButton>
            </div>
          </SetupItem>
          <SetupItem label="微软正版">
            <div class="row">
              <PButton compact :disabled="msBusy" @click="startMsLogin">
                {{ msBusy ? '正在获取设备码…' : '开始登录' }}
              </PButton>
              <span v-if="msFlow" class="muted">设备码：{{ msFlow.userCode }}</span>
            </div>
          </SetupItem>
        </div>
        <p class="muted">当前玩家：{{ activeName || '未选择' }}。正版登录会打开浏览器，输入设备码后回来即可。</p>
      </div>
    </PCard>

    <PCard title="皮肤与披风" default-fold-status="fold">
      <div class="pcl-card-body">
        <div class="pcl-button-row">
          <PButton compact @click="uploadSkin('classic')">上传经典皮肤</PButton>
          <PButton compact @click="uploadSkin('slim')">上传纤细皮肤</PButton>
          <PButton compact @click="resetSkin">恢复默认</PButton>
          <PButton compact @click="loadCapes">读取披风</PButton>
        </div>
        <div v-for="cape in capes" :key="cape.id" class="hint-row">
          <span>{{ cape.alias || cape.id }}</span>
          <PButton compact :disabled="cape.active" @click="setCape(cape.id)">
            {{ cape.active ? '使用中' : '启用' }}
          </PButton>
        </div>
        <div v-for="skin in skins" :key="skin.id" class="hint-row">
          <span>{{ skin.name }} · {{ skin.variant === 'slim' ? '纤细' : '经典' }}</span>
          <span class="hint-actions">
            <PButton compact @click="applySkin(skin.id)">应用</PButton>
            <PButton compact @click="removeSkin(skin.id)">删除</PButton>
          </span>
        </div>
        <p v-if="!skins.length" class="muted">还没有皮肤记录，上传后会自动保留历史。</p>
      </div>
    </PCard>

    <PCard title="模组与资源" default-fold-status="fold">
      <div class="pcl-card-body">
        <div class="row">
          <PTextBox v-model="modQuery" placeholder="搜索模组 / 整合包 / 资源包" />
          <div class="dropdown-wrapper">
            <select v-model="modSource">
              <option value="modrinth">Modrinth</option>
              <option value="curseforge">CurseForge</option>
            </select>
          </div>
          <div class="dropdown-wrapper">
            <select v-model="modKind" @change="loadInstalled">
              <option value="mod">模组</option>
              <option value="modpack">整合包</option>
              <option value="resourcepack">资源包</option>
              <option value="shader">光影</option>
              <option value="datapack">数据包</option>
            </select>
          </div>
          <PButton compact :disabled="modBusy" @click="searchMods">
            {{ modBusy ? '搜索中…' : '搜索' }}
          </PButton>
        </div>

        <div class="mod-list">
          <button
            v-for="project in modResults"
            :key="project.id"
            type="button"
            class="mod-item"
            @click="openProject(project)"
          >
            <span class="mod-title">{{ project.title }}</span>
            <span class="mod-desc">{{ project.description }}</span>
            <span class="mod-meta">{{ project.author }} · {{ project.downloads }} 次下载</span>
          </button>
        </div>

        <div v-if="modProject" class="mod-detail">
          <p class="mod-detail-title">{{ modProject.title }} 的可用文件</p>
          <div v-for="file in modFiles.slice(0, 12)" :key="file.id" class="hint-row">
            <span class="file-name" :title="file.fileName">{{ file.name || file.fileName }}</span>
            <PButton compact @click="installFile(file)">安装</PButton>
          </div>
          <p v-if="!modFiles.length" class="muted">这个项目没有适配当前游戏版本的文件。</p>
        </div>

        <div class="pcl-button-row">
          <PButton compact @click="loadInstalled">刷新已安装</PButton>
          <PButton compact @click="openModsDir">打开目录</PButton>
        </div>
        <div v-for="item in installed" :key="item.name" class="hint-row">
          <span class="file-name" :title="item.name">{{ item.name }}</span>
          <span class="muted">{{ Math.round(item.size / 1024) }} KB</span>
        </div>
      </div>
    </PCard>

    <PCard title="音乐播放器" default-fold-status="fold">
      <div class="pcl-card-body">
        <div class="row">
          <PTextBox v-model="musicKeyword" placeholder="搜索歌名 / 视频标题" />
          <div class="dropdown-wrapper">
            <select v-model="musicSource">
              <option value="bilibili">B 站</option>
              <option value="netease">网易云</option>
            </select>
          </div>
          <PButton compact @click="searchMusic">搜索</PButton>
          <PButton compact :disabled="!current" @click="togglePlay">
            {{ playing ? '暂停' : '继续' }}
          </PButton>
        </div>
        <p v-if="current" class="muted">正在播放：{{ current.title }} · {{ current.author }}</p>
        <div v-for="track in musicList.slice(0, 15)" :key="track.id" class="hint-row">
          <span class="file-name" :title="track.title">{{ track.title }}</span>
          <span class="muted">{{ track.author }} · {{ track.duration }}</span>
          <PButton compact @click="play(track)">播放</PButton>
        </div>
      </div>
    </PCard>

    <PCard title="AI 助手" default-fold-status="fold">
      <div class="pcl-card-body">
        <div v-for="(item, index) in aiMessages" :key="index" class="chat-row" :class="item.role">
          <span class="chat-role">{{ item.role === 'user' ? '我' : 'AI' }}</span>
          <span class="chat-text">{{ item.content }}</span>
        </div>
        <div class="row">
          <PTextBox v-model="aiInput" placeholder="描述你遇到的问题，例如「装了模组后启动就崩」" />
          <PButton compact :disabled="aiBusy" @click="sendAi">
            {{ aiBusy ? '思考中…' : '发送' }}
          </PButton>
        </div>
      </div>
    </PCard>

    <PCard title="崩溃分析与修复" default-fold-status="fold">
      <div class="pcl-card-body">
        <div class="pcl-button-row">
          <PButton compact :disabled="crashBusy" @click="diagnose">诊断崩溃</PButton>
          <PButton compact :disabled="crashBusy" @click="askAi">让 AI 分析</PButton>
        </div>
        <div v-if="crashReport" class="report">
          <p>{{ crashReport.summary }}</p>
          <p v-if="crashReport.reportPath" class="muted">
            崩溃报告：{{ crashReport.reportPath }}
          </p>
        </div>
        <p v-if="crashAnswer" class="report-answer">{{ crashAnswer }}</p>
      </div>
    </PCard>

    <PCard title="工具" default-fold-status="fold">
      <div class="pcl-card-body">
        <div class="pcl-button-row">
          <PButton compact @click="bridge.cleanJunk().then((r) => (store.log(`已清理 ${r.removed} 个文件，释放 ${r.freed} 字节`)))">
            清理垃圾
          </PButton>
          <PButton compact @click="bridge.createShortcut()">创建桌面快捷方式</PButton>
          <PButton compact @click="store.openWebsite()">查看官网</PButton>
        </div>
        <p class="muted">启动器累计启动 {{ store.launchCount }} 次。</p>
      </div>
    </PCard>
  </section>
</template>

<style scoped>
.row {
  display: flex;
  gap: 10px;
  align-items: center;
  min-width: 0;
}

.account-row,
.hint-row {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
}

.account-name {
  min-width: 120px;
  color: var(--color-text-black);
}

.account-name.active {
  color: var(--color-tint);
}

.account-type {
  flex: 1;
  color: var(--color-text-grey);
  font-size: 12px;
}

.account-actions,
.hint-actions {
  display: flex;
  gap: 6px;
}

.mod-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  max-height: 240px;
  overflow-y: auto;
}

.mod-item {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 8px 10px;
  border: 1px solid var(--color-line);
  border-radius: 6px;
  background: var(--color-card);
  text-align: left;
  cursor: pointer;
}

.mod-item:hover {
  background: var(--color-tint-lighter);
}

.mod-title {
  color: var(--color-text-black);
}

.mod-desc,
.mod-meta {
  font-size: 12px;
  color: var(--color-text-grey);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.file-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.chat-row {
  display: flex;
  gap: 8px;
  align-items: flex-start;
}

.chat-role {
  min-width: 28px;
  color: var(--color-tint);
}

.chat-text {
  flex: 1;
  white-space: pre-wrap;
}

.report {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.report-answer {
  white-space: pre-wrap;
  color: var(--color-text-grey);
}

.muted {
  color: var(--color-text-grey);
}
</style>
