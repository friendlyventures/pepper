!macro customInstall
  WriteRegStr HKCU "Software\Classes\pepper" "" "URL:Pepper"
  WriteRegStr HKCU "Software\Classes\pepper" "URL Protocol" ""
  WriteRegStr HKCU "Software\Classes\pepper\DefaultIcon" "" '"$INSTDIR\Pepper.exe",0'
  WriteRegStr HKCU "Software\Classes\pepper\shell\open\command" "" '"$INSTDIR\Pepper.exe" -- "%1"'
!macroend

!macro customUnInstall
  ReadRegStr $0 HKCU "Software\Classes\pepper\shell\open\command" ""
  ${If} $0 == '"$INSTDIR\Pepper.exe" -- "%1"'
    DeleteRegKey HKCU "Software\Classes\pepper"
  ${EndIf}
!macroend
