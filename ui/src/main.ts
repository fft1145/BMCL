/**
 * BMCL 前端入口。
 * 界面基于 Vue 3 + TypeScript 自行实现，业务流程全部走 BMCL 的 Rust 命令。
 */
import './assets/main.css'

import { createApp } from 'vue'
import { createPinia } from 'pinia'
import { isTauri } from '@tauri-apps/api/core'

import App from './App.vue'
import router from '@/router'
import { initializePclLocale } from '@/api/pclLocale'
import { installExternalLinkHandler } from '@/util/externalLink'

document.documentElement.classList.add('theme-blue')

const externalLinks = installExternalLinkHandler()
if (import.meta.hot) import.meta.hot.dispose(externalLinks)

void initializePclLocale().then(() => {
  createApp(App).use(createPinia()).use(router).mount('#app')
  if (!isTauri()) document.documentElement.classList.add('website')
})
