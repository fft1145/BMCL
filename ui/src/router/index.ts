import { createRouter, createWebHashHistory } from 'vue-router'

const router = createRouter({
  history: createWebHashHistory(),
  routes: [
    { path: '/', redirect: '/home' },
    { path: '/home', name: 'home', component: () => import('@/views/Home/PageLaunch.vue') },
    {
      path: '/download',
      name: 'download',
      component: () => import('@/views/Download/PageDownload.vue'),
    },
    { path: '/link', name: 'link', component: () => import('@/views/Link/PageLink.vue') },
    { path: '/more', name: 'more', component: () => import('@/views/More/PageMore.vue') },
    { path: '/setup', name: 'setup', component: () => import('@/views/Setup/PageSetup.vue') },
    { path: '/:pathMatch(.*)*', redirect: '/home' },
  ],
})

export default router
