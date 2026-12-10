; Windows installer additions (electron-builder's nsis.include).
;
; An update runs the old version's uninstaller first. When that crashed (#126: 0xC0000374, heap corruption, in the old
; uninstaller itself), electron-builder's installer stopped with "Failed to uninstall old application files" and the
; person had to download the installer by hand. Every file this version needs is written over the old ones next, and
; the app data is never touched (deleteAppDataOnUninstall is off), so a failed old uninstaller is noted and the install
; carries on. Both macros: a per-machine and a per-user install are checked separately.
!include LogicLib.nsh
!include FileFunc.nsh

!macro customInstall
  ; Remove legacy Yogurt shortcuts and refresh stale Windows Search AppIconCache for com.cakapp.app.
  SetShellVarContext current
  Delete "$SMPROGRAMS\Yogurt.lnk"
  Delete "$DESKTOP\Yogurt.lnk"
  SetShellVarContext all
  Delete "$SMPROGRAMS\Yogurt.lnk"
  Delete "$DESKTOP\Yogurt.lnk"
  ; If an older per-machine Cakapp shortcut exists in ProgramData, keep its icon bound to the newly installed exe.
  ${If} ${FileExists} "$SMPROGRAMS\Cakapp.lnk"
    CreateShortCut "$SMPROGRAMS\Cakapp.lnk" "$INSTDIR\Cakapp.exe" "" "$INSTDIR\Cakapp.exe" 0
  ${EndIf}
  SetShellVarContext current
  ${If} ${FileExists} "$SMPROGRAMS\Cakapp.lnk"
    CreateShortCut "$SMPROGRAMS\Cakapp.lnk" "$INSTDIR\Cakapp.exe" "" "$INSTDIR\Cakapp.exe" 0
  ${EndIf}

  FindFirst $0 $1 "$LOCALAPPDATA\Packages\Microsoft.Windows.Search_cw5n1h2txyewy\LocalState\AppIconCache\*"
  _cakapp_icon_loop:
    StrCmp $1 "" _cakapp_icon_done
    StrCmp $1 "." _cakapp_icon_next
    StrCmp $1 ".." _cakapp_icon_next
    Delete "$LOCALAPPDATA\Packages\Microsoft.Windows.Search_cw5n1h2txyewy\LocalState\AppIconCache\$1\com_cakapp_app*"
    Delete "$LOCALAPPDATA\Packages\Microsoft.Windows.Search_cw5n1h2txyewy\LocalState\AppIconCache\$1\*cakapp*"
  _cakapp_icon_next:
    FindNext $0 $1
    Goto _cakapp_icon_loop
  _cakapp_icon_done:
  FindClose $0

  ; Ask Windows Explorer and Windows Search to re-read icons immediately (SHCNE_ASSOCCHANGED).
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0x0000, p 0, p 0)'

  ; Verify the local models directory can be written by the user before first launch.
  StrCpy $R9 "$LOCALAPPDATA\Cakapp\models"
  CreateDirectory "$R9"
  ClearErrors
  FileOpen $R8 "$R9\.cakapp-write-test" w
  ${If} ${Errors}
    ${IfNot} ${Silent}
      MessageBox MB_OK|MB_ICONEXCLAMATION "Folder penyimpanan model AI ($R9) tidak dapat ditulisi. Anda dapat memilih folder model lain di Settings → AI model storage setelah aplikasi dibuka."
    ${EndIf}
  ${Else}
    FileClose $R8
    Delete "$R9\.cakapp-write-test"
  ${EndIf}

  ; Ensure Visual C++ 2015-2022 Redistributable (x64) is present for local notes (node-llama-cpp).
  ${IfNot} ${FileExists} "$SYSDIR\vcruntime140_1.dll"
  ${OrIfNot} ${FileExists} "$SYSDIR\msvcp140.dll"
    ${If} ${FileExists} "$INSTDIR\resources\vc\vc_redist.x64.exe"
      DetailPrint "Installing Microsoft Visual C++ Redistributable (x64)..."
      ExecWait '"$INSTDIR\resources\vc\vc_redist.x64.exe" /install /quiet /norestart'
    ${ElseIf} ${FileExists} "$INSTDIR\resources\vc_redist.x64.exe"
      DetailPrint "Installing Microsoft Visual C++ Redistributable (x64)..."
      ExecWait '"$INSTDIR\resources\vc_redist.x64.exe" /install /quiet /norestart'
    ${ElseIfNot} ${Silent}
      MessageBox MB_YESNO|MB_ICONEXCLAMATION "Cakapp membutuhkan Microsoft Visual C++ Redistributable (x64) agar catatan rapat lokal dapat dibuat.$\r$\n$\r$\nUnduh dan pasang sekarang?" IDNO _cakapp_skip_vcredist
      ExecShell "open" "https://aka.ms/vs/17/release/vc_redist.x64.exe"
      _cakapp_skip_vcredist:
    ${EndIf}
  ${EndIf}
!macroend

!macro customUnInstallCheck
  ${If} ${Errors}
    DetailPrint `The old version's uninstaller did not start; installing over it.`
  ${ElseIf} $R0 != 0
    DetailPrint `The old version's uninstaller failed (code $R0); installing over it.`
  ${EndIf}
  ClearErrors
!macroend

!macro customUnInstallCheckCurrentUser
  ${If} ${Errors}
    DetailPrint `The old version's uninstaller did not start; installing over it.`
  ${ElseIf} $R0 != 0
    DetailPrint `The old version's uninstaller failed (code $R0); installing over it.`
  ${EndIf}
  ClearErrors
!macroend

; Manual uninstall offers Full Purge (delete meetings, recordings & local models) vs Keep Data.
; Silent auto-updates (/S without /PURGEDATA) always keep local data untouched.
!macro customUnInstall
  ${GetParameters} $R1
  ClearErrors
  ${GetOptions} $R1 "/PURGEDATA" $R2
  ${IfNot} ${Errors}
    StrCpy $R3 "purge"
  ${ElseIfNot} ${Silent}
    MessageBox MB_YESNO|MB_ICONQUESTION "Ingin menghapus semua data lokal Cakapp (rekaman rapat, notulen, pengaturan, dan model AI offline)?$\r$\n$\r$\n• Yes = Uninstall Penuh (hapus aplikasi beserta semua data).$\r$\n• No = Uninstall Aplikasi Saja (data rapat tetap disimpan)." IDNO _cakapp_keep_data
    StrCpy $R3 "purge"
    Goto _cakapp_after_choice
  _cakapp_keep_data:
    StrCpy $R3 "keep"
  _cakapp_after_choice:
  ${Else}
    StrCpy $R3 "keep"
  ${EndIf}

  ${If} $R3 == "purge"
    SetShellVarContext current
    RMDir /r "$APPDATA\Cakapp"
    RMDir /r "$APPDATA\Yogurt"
    RMDir /r "$LOCALAPPDATA\cakapp-updater"
  ${EndIf}
!macroend
