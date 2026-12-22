# Run only on the computer using your local FlClash SOCKS5 listener.
# Sends 40 small datagrams through the selected node. No system settings change.
param([ValidateRange(1,65535)][int]$Port=7890)
$ErrorActionPreference="Stop"
$target = [Net.IPAddress]::Parse("__VPN_IPV4__").GetAddressBytes()
$lane=Get-Random -Minimum 16110 -Maximum 16126
$tcp=[Net.Sockets.TcpClient]::new()
$udp=[Net.Sockets.UdpClient]::new(0)
function Read-Bytes([int]$Length){
    $out=[byte[]]::new($Length)
    for($pos=0;$pos -lt $Length;){
        $got=$stream.Read($out,$pos,$Length-$pos)
        if(!$got){throw "SOCKS5 connection closed"}
        $pos+=$got
    }
    return $out
}
try{
    $tcp.Connect('127.0.0.1',$Port)
    $stream=$tcp.GetStream()
    $stream.ReadTimeout=5000
    $stream.Write([byte[]](5,1,0),0,3)
    $hello=Read-Bytes 2
    if($hello[0] -ne 5 -or $hello[1] -ne 0){throw "Need local SOCKS5 without authentication"}
    $stream.Write([byte[]](5,3,0,1,0,0,0,0,0,0),0,10)
    $resp=Read-Bytes 4
    if($resp[1] -ne 0 -or $resp[3] -ne 1){throw "SOCKS5 UDP unavailable"}
    $addr=Read-Bytes 6
    $udp.Connect('127.0.0.1',([int]$addr[4]*256+$addr[5]))
    $nonce=[byte[]]::new(8)
    $rng=[Security.Cryptography.RandomNumberGenerator]::Create()
    $rng.GetBytes($nonce)
    $rng.Dispose()
    $buf=[byte[]](@(0,0,0,1)+$target+@(($lane -shr 8),($lane -band 255),81,90,85,49)+$nonce+@(0,0,0,0,0))
    $sent=@{}
    $ack=@{}
    $timer=[Diagnostics.Stopwatch]::StartNew()
    $peer=[Net.IPEndPoint]::new([Net.IPAddress]::Any,0)
    Write-Output "UDP echo through SOCKS5 on port $Port, lane $lane"
    while($timer.ElapsedMilliseconds -lt 9500){
        $n=$sent.Count
        if($n -lt 40 -and $timer.ElapsedMilliseconds -ge $n*150){
            $buf[22]=$n
            $sent[$n]=$timer.ElapsedMilliseconds
            [void]$udp.Send($buf,$buf.Length)
        }
        if($udp.Available -gt 0){
            $b=$udp.Receive([ref]$peer)
            if($b.Length -ne 27 -or [Convert]::ToBase64String($b,10,12) -ne [Convert]::ToBase64String($buf,10,12)){continue}
            $idx=[int]$b[22]
            if($sent.ContainsKey($idx) -and !$ack.ContainsKey($idx)){
                $dt=$timer.ElapsedMilliseconds-$sent[$idx]
                if($dt -le 3000){$ack[$idx]=$dt}
            }
            if($ack.Count -eq 40){break}
        }else{Start-Sleep -Milliseconds 5}
    }
    if($ack.Count -eq 0 -or $sent.Count -ne 40){throw "No valid sample. Check UDP support and the selected VPN route."}
    $times=@($ack.Values|Sort-Object)
    $ms=$times[[int][Math]::Floor(($times.Count-1)/2)]
    $buf[22]=255
    $buf[23]=40
    $buf[24]=$ack.Count
    $buf[25]=$ms -shr 8
    $buf[26]=$ms -band 255
    foreach($attempt in 1..3){[void]$udp.Send($buf,$buf.Length);Start-Sleep -Milliseconds 100}
    Write-Output ("P50 {0} ms, lost {1}/40 ({2}%). See the VPN page." -f $ms,(40-$ack.Count),((40-$ack.Count)*2.5))
    Start-Sleep -Seconds 8
}finally{
    $udp.Close()
    $tcp.Close()
}
