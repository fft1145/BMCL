<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import PCard from '@/components/widget/PCard.vue'
import PButton from '@/components/widget/PButton.vue'
import PHint from '@/components/widget/PHint.vue'
import PTextBox from '@/components/widget/PTextBox.vue'
import SetupItem from '@/components/widget/SetupItem.vue'
import { useAppStore } from '@/stores/app'
import { bridge, type RemoteVersion } from '@/api/bridge'

const store = useAppStore()

const remote = ref<RemoteVersion[]>([])
const loading = ref(false)
const query = ref('')
const showSnapshots = ref(false)
const installId = ref('')

const loader = ref<'fabric' | 'forge' | 'neoforge' | 'optifine'>('fabric')
const loaderGame = ref('')
const loaderVersions = ref<{ version: string }[]>([])
const loaderVersion = ref('')
const loaderLoading = ref(false)

const filtered = computed(() => {
  const word = query.value.trim().toLowerCase()
  return remote.value
    .filter((item) => (showSnapshots.value ? true : item.type === 'release'))
    .filter((item) => (word ? item.id.toLowerCase().includes(word) : true))
    .slice(0, 120)
})

const percent = computed(() => {
  const { done, total } = store.install
  if (!total) return 0
  return Math.min(100, Math.round((done / total) * 100))
})

onMounted(async () => {
  loaderGame.value = store.currentVersion?.id ?? ''
  await loadRemote()
})

async function loadRemote() {
  if (!bridge.tauri) return
  loading.value = true
  try {
    const data = await bridge.remoteVersions()
    remote.value = data.versions
  } catch (error) {
    store.error = String(error)
  } finally {
    loading.value = false
  }
}

async function install(versionId: string) {
  if (!bridge.tauri || store.install.running) return
  installId.value = versionId
  store.error = null
  try {
    await bridge.installVersion(versionId)
    await store.refreshVersions()
  } catch (error) {
    store.error = String(error)
  } finally {
    installId.value = ''
  }
}

async function loadLoaderVersions() {
  if (!bridge.tauri || !loaderGame.value) return
  loaderLoading.value = true
  loaderVersions.value = []
  loaderVersion.value = ''
  try {
    if (loader.value === 'fabric') {
      loaderVersions.value = await bridge.fabricLoaders(loaderGame.value)
    } else if (loader.value === 'optifine') {
      loaderVersions.value = await bridge.optifineLoaders(loaderGame.value)
    } else {
      loaderVersions.value = await bridge.forgeLoaders(loaderGame.value, loader.value)
    }
    loaderVersion.value = loaderVersions.value[0]?.version ?? ''
  } catch (error) {
    store.error = String(error)
  } finally {
    loaderLoading.value = false
  }
}

async function installLoader() {
  if (!bridge.tauri || !loaderGame.value || store.install.running) return
  store.error = null
  try {
    if (loader.value === 'fabric') {
      await bridge.installFabric(loaderGame.value, loaderVersion.value)
    } else if (loader.value === 'optifine') {
      await bridge.installOptifine(loaderGame.value, loaderVersion.value)
    } else {
      await bridge.installForge(loaderGame.value, loader.value, loaderVersion.value)
    }
    await store.refreshVersions()
  } catch (error) {
    store.error = String(error)
  }
}

async function remove(versionId: string) {
  if (!window.confirm(`确定删除版本 ${versionId} 吗？只删除版本文件，存档与模组不受影响。`)) return
  await store.deleteVersion(versionId)
}

async function openSaves(versionId: string) {
  try {
    await bridge.openPath((await bridge.listSaves(versionId))[0]?.dir ?? store.gameDir)
  } catch (error) {
    store.error = String(error)
  }
}
</script>

<template>
  <section class="pcl-page">
    <PHint v-if="store.error" severity="error">{{ store.error }}</PHint>
    <PHint v-if="store.install.running" severity="info">
      {{ store.install.stage }} · {{ percent }}%（{{ store.install.done }}/{{ store.install.total }}）
    </PHint>

    <PCard title="安装游戏" default-fold-status="unfold">
      <div class="pcl-card-body">
        <div class="row">
          <PTextBox v-model="query" placeholder="搜索版本号，例如 1.20.1" />
          <PButton compact :type="showSnapshots ? 'tint' : 'default'" @click="showSnapshots = !showSnapshots">
            {{ showSnapshots ? '含快照' : '仅正式版' }}
          </PButton>
          <PButton compact :disabled="loading" @click="loadRemote()">
            {{ loading ? '读取中…' : '刷新列表' }}
          </PButton>
        </div>
        <div class="version-grid">
          <button
            v-for="item in filtered"
            :key="item.id"
            type="button"
            class="version-chip"
            :disabled="store.install.running"
            @click="install(item.id)"
          >
            <span class="chip-id">{{ item.id }}</span>
            <span class="chip-type">{{ item.type === 'release' ? '正式版' : item.type }}</span>
            <span v-if="installId === item.id" class="chip-loading">安装中…</span>
          </button>
        </div>
        <p v-if="!remote.length" class="muted">还没有取到远程版本列表，请检查网络或切换下载源。</p>
      </div>
    </PCard>

    <PCard title="安装模组加载器" default-fold-status="unfold">
      <div class="pcl-card-body">
        <div class="settings-grid">
          <SetupItem label="加载器">
            <div class="dropdown-wrapper">
              <select v-model="loader" @change="loadLoaderVersions">
                <option value="fabric">Fabric</option>
                <option value="forge">Forge</option>
                <option value="neoforge">NeoForge</option>
                <option value="optifine">OptiFine</option>
              </select>
            </div>
          </SetupItem>
          <SetupItem label="游戏版本">
            <div class="dropdown-wrapper">
              <select v-model="loaderGame" @change="loadLoaderVersions">
                <option value="">请选择</option>
                <option v-for="version in store.versions" :key="version.id" :value="version.id">
                  {{ version.id }}
                </option>
              </select>
            </div>
          </SetupItem>
          <SetupItem label="加载器版本">
            <div class="dropdown-wrapper">
              <select v-model="loaderVersion" :disabled="loaderLoading">
                <option value="">自动选择最新</option>
                <option v-for="item in loaderVersions" :key="item.version" :value="item.version">
                  {{ item.version }}
                </option>
              </select>
            </div>
          </SetupItem>
        </div>
        <div class="pcl-button-row">
          <PButton :disabled="!loaderGame || store.install.running" @click="installLoader">
            {{ store.install.running ? '安装中…' : '开始安装' }}
          </PButton>
          <PButton compact :disabled="loaderLoading || !loaderGame" @click="loadLoaderVersions">
            {{ loaderLoading ? '读取中…' : '读取可用版本' }}
          </PButton>
        </div>
        <p class="muted">Forge / NeoForge / OptiFine 会调用官方安装器，需要本机已有可用的 Java。</p>
      </div>
    </PCard>

    <PCard title="已安装版本" default-fold-status="unfold">
      <div class="pcl-card-body">
        <div v-for="version in store.versions" :key="version.id" class="version-row">
          <span class="version-name">{{ version.name || version.id }}</span>
          <span class="version-meta">{{ version.type }}<template v-if="version.loader"> · {{ version.loader }}</template></span>
          <span class="version-actions">
            <PButton compact @click="store.selectVersion(version.id)">选用</PButton>
            <PButton compact @click="openSaves(version.id)">存档</PButton>
            <PButton compact @click="remove(version.id)">删除</PButton>
          </span>
        </div>
        <p v-if="!store.versions.length" class="muted">当前游戏目录里还没有版本。</p>
        <div class="pcl-button-row">
          <PButton @click="store.refreshVersions()">重新扫描</PButton>
          <PButton @click="store.openGameDir()">打开游戏目录</PButton>
        </div>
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

.version-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
  gap: 8px;
  max-height: 260px;
  overflow-y: auto;
  padding: 2px;
}

.version-chip {
  display: flex;
  flex-direction: column;
  gap: 2px;
  align-items: flex-start;
  padding: 8px 10px;
  border: 1px solid var(--color-line);
  border-radius: 6px;
  background: var(--color-card);
  color: var(--color-text-black);
  cursor: pointer;
  text-align: left;
  transition: background-color 200ms;
}

.version-chip:hover {
  background: var(--color-tint-lighter);
}

.version-chip:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.chip-id {
  font-size: 13px;
}

.chip-type,
.chip-loading {
  font-size: 11px;
  color: var(--color-text-grey);
}

.version-row {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
}

.version-name {
  color: var(--color-text-black);
}

.version-meta {
  flex: 1;
  min-width: 0;
  color: var(--color-text-grey);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.version-actions {
  display: flex;
  gap: 6px;
}

.muted {
  color: var(--color-text-grey);
}
</style>
