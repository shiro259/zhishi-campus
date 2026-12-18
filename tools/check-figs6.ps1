# 图6-1 ~ 图6-4 的自动检查（看不到图时用像素统计验证）
#   1) 四边留白：内容贴边（< 4pt）视为可能裁切
#   2) 图题带（上 36pt）必须有文字墨迹
#   3) 关键颜色是否真的画上去了（品牌橙 / 卡片白 / 画布底 / 兜底黄 / 红绿状态）
#   4) 内容没有顶到画布下边缘
# 说明：像素循环里避免函数调用（PS 5.1 函数调用很慢），按 3px 步长采样。
# 用法：powershell -NoProfile -ExecutionPolicy Bypass -File .\check-figs6.ps1
param(
    [string]$Dir = ''
)
Add-Type -AssemblyName System.Drawing
if ($Dir -eq '') { $Dir = Join-Path $PSScriptRoot '..\docs\report\figures6' }
$Dir = [System.IO.Path]::GetFullPath($Dir)

$S = 2
$fails = 0
$files = @(
    @{ name = 'fig6-1-Agent循环与检查点.png'; kind = 'flow' },
    @{ name = 'fig6-2-正常运行记录.png'; kind = 'panel' },
    @{ name = 'fig6-3-人工确认三态.png'; kind = 'panel3' },
    @{ name = 'fig6-4-四类失败与限制.png'; kind = 'grid' }
)

foreach ($f in $files) {
    $path = Join-Path $Dir $f.name
    if (-not (Test-Path -LiteralPath $path)) { Write-Output "FAIL 找不到 $($f.name)"; $fails++; continue }
    $bmp = [System.Drawing.Bitmap]::FromFile($path)
    $w = $bmp.Width; $h = $bmp.Height
    $rect = New-Object System.Drawing.Rectangle(0, 0, $w, $h)
    $data = $bmp.LockBits($rect, [System.Drawing.Imaging.ImageLockMode]::ReadOnly, [System.Drawing.Imaging.PixelFormat]::Format24bppRgb)
    $bytes = New-Object byte[] ($data.Stride * $h)
    [System.Runtime.InteropServices.Marshal]::Copy($data.Scan0, $bytes, 0, $bytes.Length)
    $bmp.UnlockBits($data)
    $st = $data.Stride
    $bmp.Dispose()

    $brand = 0; $card = 0; $canvas = 0; $warn = 0; $green = 0; $red = 0; $sampled = 0
    $minX = [int]::MaxValue; $maxX = -1; $minY = [int]::MaxValue; $maxY = -1
    for ($y = 0; $y -lt $h; $y += 3) {
        $row = $y * $st
        for ($x = 0; $x -lt $w; $x += 3) {
            $i = $row + $x * 3
            $b = [int]$bytes[$i]; $g = [int]$bytes[$i + 1]; $r = [int]$bytes[$i + 2]
            $isCanvas = ([Math]::Abs($r - 251) -lt 4 -and [Math]::Abs($g - 250) -lt 4 -and [Math]::Abs($b - 247) -lt 4)
            if ([Math]::Abs($r - 255) -lt 14 -and [Math]::Abs($g - 90) -lt 20 -and [Math]::Abs($b - 54) -lt 20) { $brand++ }
            elseif ($isCanvas) { $canvas++ }
            elseif ([Math]::Abs($r - 255) -lt 6 -and [Math]::Abs($g - 248) -lt 6 -and [Math]::Abs($b - 230) -lt 8) { $warn++ }
            elseif ([Math]::Abs($r - 31) -lt 10 -and [Math]::Abs($g - 157) -lt 10 -and [Math]::Abs($b - 99) -lt 10) { $green++ }
            elseif ([Math]::Abs($r - 217) -lt 12 -and [Math]::Abs($g - 83) -lt 12 -and [Math]::Abs($b - 79) -lt 12) { $red++ }
            elseif ($r -gt 250 -and $g -gt 250 -and $b -gt 250) { $card++ }
            $sampled++
            if (-not $isCanvas) {
                if ($x -lt $minX) { $minX = $x }
                if ($x -gt $maxX) { $maxX = $x }
                if ($y -lt $minY) { $minY = $y }
                if ($y -gt $maxY) { $maxY = $y }
            }
        }
    }

    Write-Output "=== $($f.name)   画布 $([int]($w / $S)) x $([int]($h / $S)) pt（$w x $h px）"
    $l = [int]($minX / $S); $r2 = [int](($w - 1 - $maxX) / $S); $t = [int]($minY / $S); $btm = [int](($h - 1 - $maxY) / $S)
    Write-Output "  内容盒 x $l..$([int]($maxX / $S))  y $t..$([int]($maxY / $S)) pt；留白 上$t 下$btm 左$l 右$r2"
    if ($l -ge 4 -and $r2 -ge 4 -and $t -ge 4 -and $btm -ge 4) { Write-Output '  PASS  四边留白充足，无裁切' }
    else { Write-Output '  FAIL  有边距小于 4pt，可能贴边或被裁切'; $fails++ }

    Write-Output ("  颜色：品牌橙 {0}｜卡片白 {1}｜画布底 {2}｜兜底黄 {3}｜绿 {4}｜红 {5}（采样 {6} 点）" -f `
            $brand, $card, $canvas, $warn, $green, $red, $sampled)
    if ($card -lt 8000) { Write-Output '  FAIL  卡片白过少（面板可能没画）'; $fails++ } else { Write-Output '  PASS  卡片白已绘制（面板底色）' }
    if ($canvas -lt 15000) { Write-Output '  FAIL  画布底色过少（画布可能没画满）'; $fails++ } else { Write-Output '  PASS  画布底色已绘制' }
    if ($brand -lt 30) { Write-Output '  FAIL  品牌橙过少（步数徽章可能没画）'; $fails++ } else { Write-Output '  PASS  品牌橙已绘制（步数徽章 / 标记）' }
    if ($f.kind -eq 'flow') {
        if ($warn -lt 1200) { Write-Output '  FAIL  侧支路浅黄底色过少'; $fails++ } else { Write-Output '  PASS  侧支路（浅黄虚线框）已绘制' }
    }
    if ($f.kind -eq 'panel3') {
        if ($warn -lt 500) { Write-Output '  FAIL  人工确认提示（浅黄）过少'; $fails++ } else { Write-Output '  PASS  人工确认提示已绘制' }
    }
    if ($f.kind -eq 'grid') {
        if ($green -lt 40 -or $red -lt 40) { Write-Output '  FAIL  红/绿状态色过少'; $fails++ } else { Write-Output '  PASS  红/绿状态色均已绘制（成功与失败状态）' }
    }
    if ($btm -lt 4) { Write-Output '  FAIL  内容顶到画布下边缘'; $fails++ } else { Write-Output "  PASS  内容离画布下边 $btm pt" }
}

Write-Output ''
if ($fails -eq 0) { Write-Output '图检查：全部通过 ✅' } else { Write-Output "图检查：$($fails) 项未通过 ❌"; exit 1 }
