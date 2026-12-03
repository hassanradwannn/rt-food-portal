# RT Food Portal Windows restart helper.
# Run at sign-in or manually; it will not create a second Node listener.
$ErrorActionPreference = 'Stop'
$app = Split-Path -Parent $MyInvocation.MyCommand.Path
$node = 'C:\Program Files\nodejs\node.exe'
$alreadyListening = Get-NetTCPConnection -LocalAddress '127.0.0.1' -LocalPort 8765 -State Listen -ErrorAction SilentlyContinue
if ($alreadyListening) { exit 0 }
Start-Process -FilePath $node -ArgumentList ('"' + (Join-Path $app 'server.js') + '"') -WorkingDirectory $app -WindowStyle Hidden
