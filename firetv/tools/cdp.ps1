# Debug helper: talk to the running app's WebView over adb port-forward (see tools\README in build notes).
#   .\cdp.ps1 -Eval "document.title"          run JavaScript in the page and print the result
#   .\cdp.ps1 -Shot out.png                    screenshot the page (adb screencap shows a black WebView on Fire TV)
#   .\cdp.ps1 -Key ArrowDown -Code 40          send a key to the page like the remote would
param([string]$Eval, [string]$Shot, [string]$Key, [int]$Code = 0, [int]$Port = 9222)
$ErrorActionPreference = "Stop"
$page = (Invoke-RestMethod "http://localhost:$Port/json") | Where-Object { $_.type -eq "page" } | Select-Object -First 1
$ws = New-Object Net.WebSockets.ClientWebSocket
$ws.ConnectAsync([Uri]$page.webSocketDebuggerUrl, [Threading.CancellationToken]::None).Wait()
$script:id = 0
function Call($method, $params = @{}) {
    $script:id++
    $msg = @{ id = $script:id; method = $method; params = $params } | ConvertTo-Json -Depth 8 -Compress
    $bytes = [Text.Encoding]::UTF8.GetBytes($msg)
    $ws.SendAsync([ArraySegment[byte]]$bytes, 'Text', $true, [Threading.CancellationToken]::None).Wait()
    $buf = New-Object byte[] 65536
    while ($true) {
        $sb = New-Object Text.StringBuilder
        do {
            $r = $ws.ReceiveAsync([ArraySegment[byte]]$buf, [Threading.CancellationToken]::None).Result
            [void]$sb.Append([Text.Encoding]::UTF8.GetString($buf, 0, $r.Count))
        } while (-not $r.EndOfMessage)
        $o = $sb.ToString() | ConvertFrom-Json
        if ($o.id -eq $script:id) { return $o }
    }
}
if ($Eval) {
    $o = Call "Runtime.evaluate" @{ expression = $Eval; returnByValue = $true; awaitPromise = $true }
    if ($o.result.exceptionDetails) { $o.result.exceptionDetails | ConvertTo-Json -Depth 5 } else { $o.result.result.value }
}
if ($Shot) {
    $o = Call "Page.captureScreenshot" @{ format = "png" }
    [IO.File]::WriteAllBytes($Shot, [Convert]::FromBase64String($o.result.data))
}
if ($Key) {
    foreach ($t in "keyDown", "keyUp") { [void](Call "Input.dispatchKeyEvent" @{ type = $t; key = $Key; code = $Key; windowsVirtualKeyCode = $Code; nativeVirtualKeyCode = $Code }) }
}
$ws.Dispose()
