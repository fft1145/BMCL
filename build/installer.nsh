; BMCL NSIS 附加项：开始菜单放一个隐私条款入口，卸载时一并清理。
!macro customInstall
  CreateShortCut "$SMPROGRAMS\BMCL 隐私条款.lnk" "$INSTDIR\privacy.html"
!macroend

!macro customUnInstall
  Delete "$SMPROGRAMS\BMCL 隐私条款.lnk"
!macroend
