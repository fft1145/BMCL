import IconLaunch from '@/components/icons/header/IconLaunch.vue'
import IconDownload from '@/components/icons/header/IconDownload.vue'
import IconLink from '@/components/icons/header/IconLink.vue'
import IconSetup from '@/components/icons/header/IconSetup.vue'
import IconMore from '@/components/icons/header/IconWrench.vue'

// BMCL 的顶部导航：与旧版启动器保持一致的分组，使用胶囊按钮样式。
const navItems = [
  { to: '/home', icon: IconLaunch, label: '启动' },
  { to: '/download', icon: IconDownload, label: '下载' },
  { to: '/link', icon: IconLink, label: '联机' },
  { to: '/more', icon: IconMore, label: '增强' },
  { to: '/setup', icon: IconSetup, label: '设置' },
]

export default navItems
