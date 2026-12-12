<script setup lang="ts">
import { computed } from 'vue'
import PCard from '@/components/widget/PCard.vue'
import PButton from '@/components/widget/PButton.vue'
import PPrimaryAction from '@/components/widget/PPrimaryAction.vue'
import PHint from '@/components/widget/PHint.vue'
import PTextBox from '@/components/widget/PTextBox.vue'
import SetupItem from '@/components/widget/SetupItem.vue'
import PSvgIcon from '@/components/widget/PSvgIcon.vue'
import { useAppStore } from '@/stores/app'

const store = useAppStore()

const playerName = computed({
  get: () => store.settings?.playerName ?? '',
  set: (value: string) => void store.save({ playerName: value }),
})

const memory = computed({
  get: () => store.settings?.memoryMB ?? 2048,
  set: (value: number) => void store.save({ memoryMB: Number(value) }),
})

const javaPath = computed({
  get: () => store.settings?.javaPath ?? '',
  set: (value: string) => {
    void store.save({ javaPath: value })
    if (!value) return
    void store.refreshJava()
  },
})

const memoryText = computed(() => {
  const mb = memory.value
  return mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB · ${mb} MB` : `${mb} MB`
})

function selectVersion(event: Event) {
  store.selectVersion((event.target as HTMLSelectElement).value)
}

function selectJava(event: Event) {
  javaPath.value = (event.target as HTMLSelectElement).value
}
</script>

<template>
  <section class="pcl-page">
    <PCard title="启动游戏" default-fold-status="unfold">
      <div class="pcl-card-body">
        <PHint v-if="!store.gameDirValid" severity="warning">
          还没有找到可用的游戏目录。点击「选择目录」指定 .minecraft 或整合包目录。
        </PHint>
        <PHint v-else-if="!store.versions.length" severity="warning">
          当前目录里没有已安装的版本，请先在「下载」页安装游戏。
        </PHint>

        <div class="settings-grid">
          <SetupItem label="游戏目录">
            <div class="path-row">
              <span class="path-text" :title="store.gameDir">{{ store.gameDir || '未设置' }}</span>
              <PButton compact @click="store.pickGameDir()">选择目录</PButton>
            </div>
          </SetupItem>

          <SetupItem label="当前版本">
            <div class="dropdown-wrapper">
              <select :value="store.currentVersion?.id || ''" @change="selectVersion">
                <option v-for="version in store.versions" :key="version.id" :value="version.id">
                  {{ version.name || version.id }}
                </option>
              </select>
            </div>
          </SetupItem>

          <SetupItem label="玩家名">
            <PTextBox v-model="playerName" placeholder="离线模式使用的玩家名" />
          </SetupItem>

          <SetupItem label="内存分配">
            <div class="memory-row">
              <input v-model.number="memory" type="range" min="512" max="16384" step="256" />
              <span class="memory-text">{{ memoryText }}</span>
            </div>
          </SetupItem>

          <SetupItem label="Java">
            <div class="dropdown-wrapper">
              <select :value="store.settings?.javaPath || ''" @change="selectJava">
                <option value="">自动选择</option>
                <option v-for="item in store.javaList" :key="item.path" :value="item.path">
                  {{ item.version }} · {{ item.path }}
                </option>
              </select>
            </div>
          </SetupItem>
        </div>

        <div class="pcl-button-row pcl-button-row-spaced">
          <PPrimaryAction
            :disabled="!store.currentVersion || store.launching || store.busy"
            @click="store.launch()"
          >
            <PSvgIcon name="lucide/play" :size="16" />
            {{ store.launching ? '游戏运行中' : '启动游戏' }}
          </PPrimaryAction>
          <PButton type="warn" :disabled="!store.launching" @click="store.stop()">停止游戏</PButton>
          <PButton :disabled="!store.gameDir" @click="store.openGameDir?.()">打开目录</PButton>
        </div>
      </div>
    </PCard>

    <PHint v-if="store.error" severity="error">{{ store.error }}</PHint>

    <PCard v-if="store.notices.length" title="公告" default-fold-status="unfold">
      <div class="pcl-card-body notice-list">
        <article v-for="notice in store.notices" :key="notice.id" class="notice-item">
          <div class="notice-head">
            <span class="notice-title">{{ notice.title }}</span>
            <span class="notice-date">{{ notice.date }}</span>
          </div>
          <p v-if="notice.body" class="notice-body">{{ notice.body }}</p>
        </article>
        <div class="pcl-button-row">
          <PButton compact @click="store.refreshNotices()">刷新公告</PButton>
        </div>
      </div>
    </PCard>

    <PCard title="运行日志" default-fold-status="fold" fold-arrow="right">
      <div class="pcl-card-body">
        <pre class="launch-log">{{ store.logs.join('\n') || '暂无日志' }}</pre>
      </div>
    </PCard>

    <PCard title="关于" default-fold-status="fold" fold-arrow="right">
      <div class="pcl-card-body about">
        <p>BMCL {{ store.info?.version || '2.8.0' }} · {{ store.info?.os }} / {{ store.info?.arch }}</p>
        <p>玩家：{{ store.playerLabel }}<template v-if="store.launchCount"> · 已启动 {{ store.launchCount }} 次</template></p>
        <div class="pcl-button-row">
          <PButton inline @click="store.openWebsite?.()">访问官网</PButton>
        </div>
      </div>
    </PCard>
  </section>
</template>

<style scoped>
.pcl-card-body {
  gap: 12px;
}

.path-row {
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

.memory-row {
  display: flex;
  align-items: center;
  gap: 12px;
}

.memory-text {
  min-width: 120px;
  color: var(--color-text-grey);
  font-variant-numeric: tabular-nums;
}

.launch-log {
  max-height: 180px;
  overflow: auto;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  user-select: text;
  font-size: 12px;
  color: var(--color-text-grey);
}

.about {
  gap: 8px;
  color: var(--color-text-grey);
}

.notice-list {
  gap: 10px;
}

.notice-item {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding-bottom: 8px;
  border-bottom: 1px dashed var(--color-line);
}

.notice-head {
  display: flex;
  align-items: baseline;
  gap: 12px;
}

.notice-title {
  flex: 1;
  min-width: 0;
  color: var(--color-text-black);
}

.notice-date {
  font-size: 12px;
  color: var(--color-text-grey);
}

.notice-body {
  color: var(--color-text-grey);
  white-space: pre-wrap;
}
</style>
