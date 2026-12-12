<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import PCard from '@/components/widget/PCard.vue'
import PButton from '@/components/widget/PButton.vue'
import PHint from '@/components/widget/PHint.vue'
import PTextBox from '@/components/widget/PTextBox.vue'
import SetupItem from '@/components/widget/SetupItem.vue'
import { useAppStore } from '@/stores/app'
import { bridge } from '@/api/bridge'

const store = useAppStore()
const code = ref('')
const port = ref('25565')
const roomCode = ref('')
const address = ref('')

const running = computed(() => store.online.status === 'running')
const busy = computed(() => store.online.status === 'preparing')

onMounted(() => {
  void store.refreshOnline()
})

async function join() {
  if (!bridge.tauri || !code.value.trim()) return
  store.error = null
  try {
    const result = await bridge.onlineJoin(code.value.trim())
    roomCode.value = result.code
    address.value = result.address
  } catch (error) {
    store.error = String(error)
  } finally {
    await store.refreshOnline()
  }
}

async function host() {
  if (!bridge.tauri) return
  store.error = null
  try {
    const result = await bridge.onlineHost(Number(port.value))
    roomCode.value = result.code
    address.value = result.address
  } catch (error) {
    store.error = String(error)
  } finally {
    await store.refreshOnline()
  }
}

async function stop() {
  await bridge.onlineStop()
  roomCode.value = ''
  address.value = ''
  await store.refreshOnline()
}

async function copy(text: string) {
  try {
    await navigator.clipboard.writeText(text)
  } catch {
    store.error = '复制失败，请手动选中复制'
  }
}
</script>

<template>
  <section class="pcl-page">
    <PHint v-if="store.error" severity="error">{{ store.error }}</PHint>
    <PHint v-if="running" severity="info">
      联机已就绪：{{ store.online.mode === 'host' ? '你是房主' : '已加入房间' }} ·
      在游戏里连接 {{ store.online.address }}
    </PHint>
    <PHint v-else-if="busy" severity="info">正在准备陶瓦联机组件（首次使用需要下载）…</PHint>

    <PCard title="加入房间" default-fold-status="unfold">
      <div class="pcl-card-body">
        <div class="settings-grid">
          <SetupItem label="大厅编号">
            <PTextBox v-model="code" placeholder="XXXXX-XXXXX-XXXXX-XXXXX-XXXXX" />
          </SetupItem>
        </div>
        <div class="pcl-button-row">
          <PButton :disabled="!code.trim() || busy" @click="join">加入</PButton>
          <PButton compact :disabled="!running" @click="stop">断开</PButton>
        </div>
        <p class="muted">加入后，在 Minecraft 的「多人游戏 → 直接连接」里输入本地转发地址即可。</p>
      </div>
    </PCard>

    <PCard title="创建房间" default-fold-status="unfold">
      <div class="pcl-card-body">
        <div class="settings-grid">
          <SetupItem label="局域网端口">
            <PTextBox v-model="port" placeholder="25565" />
          </SetupItem>
        </div>
        <div class="pcl-button-row">
          <PButton :disabled="busy" @click="host">创建</PButton>
        </div>
        <p class="muted">创建前请先在游戏里「对局域网开放」，端口要和这里填的一致。</p>
      </div>
    </PCard>

    <PCard v-if="roomCode" title="当前房间" default-fold-status="unfold">
      <div class="pcl-card-body">
        <div class="info-row">
          <span class="label">大厅编号</span>
          <code class="value">{{ roomCode }}</code>
          <PButton compact @click="copy(roomCode)">复制</PButton>
        </div>
        <div v-if="address" class="info-row">
          <span class="label">游戏内地址</span>
          <code class="value">{{ address }}</code>
          <PButton compact @click="copy(address)">复制</PButton>
        </div>
      </div>
    </PCard>
  </section>
</template>

<style scoped>
.info-row {
  display: flex;
  align-items: center;
  gap: 12px;
}

.label {
  min-width: 90px;
  color: var(--color-text-grey);
}

.value {
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;
  color: var(--color-text-black);
}

.muted {
  color: var(--color-text-grey);
}
</style>
