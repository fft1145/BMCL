; BMCL NSIS 附加项：开始菜单放一个隐私条款入口，卸载时一并清理。
!macro customInstall
  CreateShortCut "$SMPROGRAMS\BMCL 隐私条款.lnk" "$INSTDIR\privacy.html"
!macroend

!macro customUnInstall
  Delete "$SMPROGRAMS\BMCL 隐私条款.lnk"

  ; 卸载时询问是否删除启动器数据（账号、设置、音乐收藏等）
  IfFileExists "$INSTDIR\BMCLData\*.*" 0 checkRoaming
  MessageBox MB_YESNO|MB_ICONQUESTION "是否同时删除启动器数据？$\r$\n$\r$\n包括账号登录、设置、音乐收藏、皮肤历史、自定义背景、联机组件与下载的 Java 运行时。$\r$\n选择「否」会保留这些数据，以后重装可以接着用。" IDYES deleteLocal
  Goto checkRoaming
  deleteLocal:
    RMDir /r "$INSTDIR\BMCLData"

  checkRoaming:
  IfFileExists "$APPDATA\Better MC Launcher\*.*" 0 done
  MessageBox MB_YESNO|MB_ICONQUESTION "在系统用户目录里也检测到一份启动器数据：$\r$\n$APPDATA\Better MC Launcher$\r$\n$\r$\n是否一并删除？" IDYES deleteRoaming
  Goto done
  deleteRoaming:
    RMDir /r "$APPDATA\Better MC Launcher"

  done:
!macroend
