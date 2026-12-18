; my-chat NSIS hook: clean the previous install's resources\ before extracting new files,
; so runtimes removed from the bundle (old llama CLI / sdcpp / whisper leftovers) do not linger.
; NOTE: Tauri inserts NSIS_HOOK_PREINSTALL before its own CheckIfAppIsRunning; check/kill the
; running app first so a cancelled prompt never leaves resources\ deleted.
!macro NSIS_HOOK_PREINSTALL
  !insertmacro CheckIfAppIsRunning "${MAINBINARYNAME}.exe" "${PRODUCTNAME}"
  RMDir /r "$INSTDIR\resources"
  Delete "$INSTDIR\chat_errors.log"
!macroend
