<script setup lang="ts">
import { useRoute } from 'vue-router'
import { useTemplateRef } from 'vue'
import useSideNavState from '@/stores/windowState'
import WindowHeader from '@/components/WindowHeader.vue'
import Modal from '@/components/Modal.vue'
import SideTip from '@/components/SideTip.vue'
import { usePageTransition } from '@/composables/usePageTransition'

const route = useRoute()
const sideNavState = useSideNavState()
usePageTransition(useTemplateRef<HTMLElement>('page'))
</script>

<template>
  <div id="main-window">
    <WindowHeader />
    <div id="page" ref="page" :key="route.path">
      <RouterView />
      <div id="side-nav-background" />
    </div>
    <Modal />
    <SideTip />
  </div>
</template>

<style>
#page {
  position: relative;
  height: 100%;
  z-index: 2;
  width: 100%;
  overflow: hidden;
}

#side-nav-background {
  position: absolute;
  left: 0;
  top: 0;
  width: v-bind('sideNavState.sideNavWidthStr');
  height: 100%;
  background: var(--color-background-soft);
  box-shadow: 0px 0px 5px rgba(0, 0, 0, 0.15);
  transition: width 0.4s cubic-bezier(0.4, 1.4, 0.6, 1);
  z-index: -1;
}

#main-window {
  width: 100lvw;
  height: 100lvh;
  background: var(--base-background);
  overflow: hidden;
  display: flex;
  flex-direction: column;
  position: relative;
}

@supports selector(::-webkit-scrollbar) {
  ::-webkit-scrollbar {
    width: 8px;
    height: 8px;
  }

  ::-webkit-scrollbar-track {
    background: transparent;
    margin: 2px;
  }

  ::-webkit-scrollbar-thumb {
    background-color: color-mix(in srgb, var(--ce-color-4) 50%, transparent);
    background-clip: padding-box;
    border: 2px solid transparent;
    border-radius: 999px;
  }

  ::-webkit-scrollbar-thumb:hover {
    background-color: color-mix(in srgb, var(--ce-color-3) 90%, transparent);
  }

  ::-webkit-scrollbar-thumb:active {
    background-color: var(--ce-color-4);
  }
}
</style>
