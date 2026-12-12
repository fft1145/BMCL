<script lang="ts" setup>
import { computed, ref, watch } from 'vue'
import { useRoute, useRouter, RouterLink } from 'vue-router'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { getVersion } from '@tauri-apps/api/app'
import { isTauri } from '@tauri-apps/api/core'
import useSideNavState from '@/stores/windowState'
import navItems from '@/layout/navItems'
import { lastSubTabOf } from '@/layout/navMemory'
import currentPlatform from '@/util/platform'
import PSvgIcon from './widget/PSvgIcon.vue'
import logo from '@/assets/logo.png'

const sideNavState = useSideNavState()
const appWindow = isTauri() ? getCurrentWindow() : null

const route = useRoute()
const router = useRouter()
const isSubPage = ref(false)
const fromPage = ref<string>()
const title = ref<string>()
const isFullscreen = ref(false)
const appVersion = ref('')

if (isTauri()) {
  void getVersion().then((version) => (appVersion.value = version))
}

watch(
  () => route.fullPath,
  (newPath, oldPath) => {
    if (route.meta.isSubPage) {
      if (!isSubPage.value) fromPage.value = oldPath
      title.value = route.meta.title as string
      isSubPage.value = true
    } else {
      isSubPage.value = false
      fromPage.value = undefined
    }
    if (route.meta.fullPage) sideNavState.setWidth(0)
  },
  { immediate: true },
)

const showNav = computed(() => !isSubPage.value)

function back() {
  if (fromPage.value) router.push(fromPage.value)
  else router.back()
}

if (appWindow && currentPlatform === 'macos') {
  const updateFullscreen = async () => {
    isFullscreen.value = await appWindow.isFullscreen()
  }
  void updateFullscreen()
  void appWindow.onResized(updateFullscreen)
}
</script>

<template>
  <header
    data-tauri-drag-region
    :class="{
      'windows-drag-region': currentPlatform === 'windows',
      'mac-header': currentPlatform === 'macos' && !isFullscreen,
    }"
  >
    <Transition name="nav">
      <div v-if="!isSubPage" class="left title">
        <img class="app-logo" :src="logo" alt="" />
        <span class="app-name">BMCL</span>
        <span v-if="appVersion" class="title-tag">v{{ appVersion }}</span>
      </div>
      <div v-else class="left">
        <i class="button-animated" @click="back">
          <PSvgIcon name="lucide/arrow-left" :size="18" />
        </i>
        <span v-if="title" class="title-text" data-tauri-drag-region>{{ title }}</span>
      </div>
    </Transition>

    <Transition name="nav">
      <div v-if="showNav" class="center" data-tauri-drag-region>
        <nav id="main-nav">
          <RouterLink v-for="item in navItems" :key="item.to" :to="lastSubTabOf(item.to) ?? item.to">
            <component :is="item.icon" />
            {{ item.label }}
          </RouterLink>
        </nav>
      </div>
    </Transition>

    <!-- 网页预览下 appWindow 为空，按钮仅作展示 -->
    <div v-if="currentPlatform != 'macos'" class="right">
      <i class="button-animated" @click="appWindow?.minimize()">
        <PSvgIcon name="lucide/minus" :size="18" />
      </i>
      <i class="button-animated" @click="appWindow?.close()">
        <PSvgIcon name="lucide/x" :size="18" />
      </i>
    </div>
  </header>
</template>

<style scoped>
.left > .title-text {
  color: white;
}

.nav-enter-active,
.nav-leave-active {
  transition: all 0.5s ease;
}

.nav-enter-from,
.nav-leave-to {
  opacity: 0;
  transform: translateX(10px);
}

header {
  --header-left: 18px;
  width: 100%;
  height: 48px;
  background: var(--color-titlebar);
  display: flex;
  align-items: center;
  padding: 0 18px 0 var(--header-left);
  flex-shrink: 0;
  z-index: 4;
  position: relative;
  color: white;
}

header.mac-header {
  --header-left: 82px;
}

/* WebView2 的原生拖动区域也支持触摸。 */
header.windows-drag-region,
.windows-drag-region .center,
.windows-drag-region .title-text {
  app-region: drag;
}

.windows-drag-region #main-nav,
.windows-drag-region .left i,
.windows-drag-region .right {
  app-region: no-drag;
}

header > .left.title {
  /* 屏蔽标题栏左侧鼠标事件 */
  pointer-events: none;
}

header * {
  user-select: none;
}

header .left {
  display: flex;
  gap: 10px;
  position: absolute;
  left: var(--header-left);
  top: 0;
  height: 100%;
  align-items: center;
}

.app-logo {
  width: 22px;
  height: 22px;
  border-radius: 5px;
  object-fit: contain;
}

.app-name {
  font-size: 15px;
  font-weight: 600;
  letter-spacing: 0.5px;
}

header .center {
  flex: 1;
  display: flex;
  justify-content: center;
  align-items: center;
  height: 100%;
}

header .right {
  display: flex;
  gap: 4px;
  position: absolute;
  right: 18px;
  top: 0;
  height: 100%;
  align-items: center;
}

/* 窗口控制按钮外面的圆形 */
.right i,
.left i {
  width: 26px;
  height: 26px;
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  background-color: transparent;
  transition: background-color 0.4s;
  cursor: default;
}

.right i:hover,
.left i:hover {
  background-color: rgba(255, 255, 255, 0.25);
}

/* 导航栏 */
header #main-nav {
  display: inline-flex;
  gap: 5px;
}

/* 导航栏元素 */
header #main-nav a {
  min-width: 72px;
  height: 25px;
  padding-inline: 8px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 13px;
  border-radius: 13px;
  color: white;
  gap: 7px;
  transition: 0.4s;
}

#main-nav a:hover {
  background-color: rgba(255, 255, 255, 0.25);
}

#main-nav a:active {
  background-color: rgba(255, 255, 255, 0.5);
}

#main-nav a.router-link-active {
  background-color: white;
  color: var(--color-titlebar);
}

.title-tag {
  height: 20px;
  border-radius: 5px;
  font-size: 13px;
  font-weight: 400;
  letter-spacing: 0px;
  text-align: center;
  padding-inline: 5px;
  background: rgba(255, 255, 255, 1);
  color: var(--color-titlebar);
  cursor: default;
  line-height: 20px;
}
</style>
