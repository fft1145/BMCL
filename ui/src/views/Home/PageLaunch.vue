<script setup lang="ts">
import { computed, onMounted } from 'vue'
import useSideNavState from '@/stores/windowState'
import { useAppStore } from '@/stores/app'
import PageLaunchRight from './PageLaunchRight.vue'
import PSvgIcon from '@/components/widget/PSvgIcon.vue'

const store = useAppStore()
const sideNavState = useSideNavState()

onMounted(() => {
  sideNavState.setWidthOfPageDefault('home')
  if (!store.ready) void store.initialize()
})

const versions = computed(() => store.versions)
</script>

<template>
  <div class="view-content">
    <aside>
      <div class="side-group">
        <p class="side-group-title">版本列表</p>
        <div class="version-list">
          <div
            v-for="version in versions"
            :key="version.id"
            class="version-item"
            :class="{ active: version.id === (store.currentVersion?.id || '') }"
            @click="store.selectVersion(version.id)"
          >
            <i class="version-icon"><PSvgIcon name="lucide/box" :size="16" /></i>
            <div class="version-text">
              <p>{{ version.name || version.id }}</p>
              <p class="version-subtitle">
                {{ version.type }}<template v-if="version.loader"> · {{ version.loader }}</template>
              </p>
            </div>
          </div>
        </div>
        <div v-if="!versions.length" class="side-empty">还没有安装版本</div>
      </div>
      <div class="side-actions">
        <button class="pcl-icon-button" type="button" title="刷新版本列表" @click="store.refreshVersions()">
          <PSvgIcon name="lucide/refresh-cw" :size="16" />
        </button>
        <button class="pcl-icon-button" type="button" title="打开游戏目录" @click="store.pickGameDir()">
          <PSvgIcon name="lucide/folder-open" :size="16" />
        </button>
      </div>
    </aside>
    <article class="subview launch-right">
      <PageLaunchRight />
    </article>
  </div>
</template>

<style scoped>
aside {
  padding: 12px 0 0;
  width: max-content;
  min-width: 190px;
  max-width: 260px;
  white-space: nowrap;
  overflow: hidden;
  height: 100%;
  flex: 0 0 auto;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
}

.side-group-title {
  margin: 6px 5px 4px 13px;
  font-size: 12px;
  color: var(--color-text-grey);
}

.version-list {
  display: flex;
  flex-direction: column;
  overflow-y: auto;
}

.version-item {
  display: flex;
  gap: 11px;
  align-items: center;
  height: 40px;
  padding-inline: 15px 40px;
  font-size: 13px;
  color: var(--color-text-black);
  background: var(--color-tint-rest);
  cursor: pointer;
  transition: background-color 400ms;
}

.version-item:hover {
  background-color: var(--color-tint-lighter);
}

.version-item.active {
  color: var(--color-tint);
}

.version-icon {
  width: 20px;
  height: 20px;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--color-tint-light);
}

.version-text {
  min-width: 0;
}

.version-text > p:first-child {
  overflow: hidden;
  text-overflow: ellipsis;
}

.version-subtitle {
  max-width: 155px;
  overflow: hidden;
  text-overflow: ellipsis;
  font-size: 11px;
  color: var(--color-text-grey);
}

.side-empty {
  padding: 10px 15px;
  font-size: 12px;
  color: var(--color-text-grey);
}

.side-actions {
  display: flex;
  gap: 6px;
  padding: 0 15px 15px;
}

.launch-right {
  flex: 1;
  min-width: 0;
  overflow-y: auto;
  padding: 0;
  display: block;
}
</style>
