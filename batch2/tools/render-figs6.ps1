# 渲染实验6 图6-1 ~ 图6-4 → PNG（.NET GDI+，不依赖浏览器/联网；与实验4/5 同一套做法）
# 数据来源：docs/report/figures6/fig-data.json（由 lab6/build-fig6-data.mjs 从真实运行日志整理）
# 用法（Windows PowerShell 5.1）：
#   powershell -NoProfile -ExecutionPolicy Bypass -File .\render-figs6.ps1
#   powershell -NoProfile -ExecutionPolicy Bypass -File .\render-figs6.ps1 -Trace
# 注意：本文件必须保存为 UTF-8 with BOM（5.1 读无 BOM 的 .ps1 会按 ANSI 解码，中文全变乱码）。
#
# 排版约定：坐标为「逻辑像素」，$S=2 放大到真实像素；文字一律先 MeasureString 测宽再算坐标，
# 换行用 WrapLines；画布高度按内容动态测量；画完统计文字夹取次数与最右/最下墨迹。
param(
    [string]$DataFile = '',
    [string]$OutDir = '',
    [switch]$Trace
)

Add-Type -AssemblyName System.Drawing

$S = 2.0
$FAM = 'Microsoft YaHei'

$Here = $PSScriptRoot
if ($OutDir -eq '') { $OutDir = Join-Path $Here '..\docs\report\figures6' }
$OutDir = [System.IO.Path]::GetFullPath($OutDir)
if ($DataFile -eq '') { $DataFile = Join-Path $OutDir 'fig-data.json' }
if (-not (Test-Path -LiteralPath $DataFile)) { throw "缺少数据文件 $DataFile（先运行 node lab6/build-fig6-data.mjs）" }
if (-not (Test-Path -LiteralPath $OutDir)) { New-Item -ItemType Directory -Path $OutDir -Force | Out-Null }
$script:TRACE_ON = $Trace.IsPresent
$script:TRACEFILE = Join-Path $OutDir 'fig6.trace.txt'
if ($script:TRACE_ON) { Set-Content -LiteralPath $script:TRACEFILE -Value '# fig6 render trace' -Encoding UTF8 }

# ============================================================ 配色（沿用实验4/5）
$C_BG = '#FBFAF7'
$C_CARD = '#FFFFFF'
$C_LINE = '#EDEAE5'
$C_INK = '#14110F'
$C_INK2 = '#8A8580'
$C_BRAND = '#FF5A36'
$C_GREEN = '#1F9D63'
$C_GREEN_BG = '#E8F5EE'
$C_RED = '#D9534F'
$C_RED_BG = '#FDECEC'
$C_WARN = '#FFF8E6'
$C_WARN_LINE = '#F0DFBA'
$C_WARN_INK = '#8A6A22'
$C_ARROW = '#B8B2AA'
$C_BLUE = '#2F6FB3'
$C_BLUE_BG = '#EAF2FB'

# ============================================================ 基础工具（改写自 实验5 render-figs5.ps1）
$script:DRAW = $true
$script:CANVAS_W = 0
$script:CLAMP = 0
$script:RIGHT = 0
$script:BOTTOM = 0
$script:TEXTS = @()

function Col([string]$hex) { [System.Drawing.ColorTranslator]::FromHtml($hex) }
function F([double]$px, [string]$style = 'Regular') {
    New-Object System.Drawing.Font($FAM, ($px * $S), [System.Drawing.FontStyle]::$style, [System.Drawing.GraphicsUnit]::Pixel)
}
function Lh([double]$px) { [Math]::Round($px * 1.58) }
function Fill([string]$hex) { New-Object System.Drawing.SolidBrush((Col $hex)) }
function Strk([string]$hex, [double]$lw = 1) {
    $p = New-Object System.Drawing.Pen((Col $hex), ([float]($lw * $S)))
    $p.Alignment = [System.Drawing.Drawing2D.PenAlignment]::Inset
    return $p
}
function DashStrk([string]$hex, [double]$lw = 1) {
    $p = Strk $hex $lw
    $p.DashStyle = [System.Drawing.Drawing2D.DashStyle]::Dash
    return $p
}
function RoundPath($x, $y, $w, $h, $r) {
    $path = New-Object System.Drawing.Drawing2D.GraphicsPath
    $x = $x * $S; $y = $y * $S; $w = $w * $S; $h = $h * $S
    $r = [Math]::Min($r * $S, [Math]::Min($w, $h) / 2)
    $d = $r * 2
    $path.AddArc($x, $y, $d, $d, 180, 90)
    $path.AddArc(($x + $w - $d), $y, $d, $d, 270, 90)
    $path.AddArc(($x + $w - $d), ($y + $h - $d), $d, $d, 0, 90)
    $path.AddArc($x, ($y + $h - $d), $d, $d, 90, 90)
    $path.CloseFigure()
    return $path
}
function Box($g, $bx, $by, $bw, $bh, [string]$fillHex, [string]$strokeHex = '', $br = 12, [double]$bsw = 1, [bool]$dash = $false) {
    if (-not $script:DRAW) { return }
    if ($script:CANVAS_W -gt 0) {
        if ($bx -lt 4) { $bw = $bw - (4 - $bx); $bx = 4 }
        if (($bx + $bw) -gt ($script:CANVAS_W + 4)) { $bw = $script:CANVAS_W + 4 - $bx }
        if ($bw -lt 1) { $bw = 1 }
    }
    $p = RoundPath $bx $by $bw $bh $br
    if ($fillHex -ne '') { $g.FillPath((Fill $fillHex), $p) }
    if ($strokeHex -ne '') {
        if ($dash) { $g.DrawPath((DashStrk $strokeHex $bsw), $p) } else { $g.DrawPath((Strk $strokeHex $bsw), $p) }
    }
    $p.Dispose()
}
function MW($g, [string]$text, $font) {
    if ($text -eq '' -or $null -eq $text) { return [double]0 }
    return [double](($g.MeasureString($text, $font).Width / $S) - (($font.Size / $S) / 3))
}
function Txt($g, [string]$text, $x, $y, $font, [string]$hex, [string]$align = 'Near', [double]$boxW = 0) {
    if (-not $script:DRAW) { return }
    if ($text -eq '' -or $null -eq $text) { return }
    $tw = MW $g $text $font
    $dx = $x
    if ($align -eq 'Center') { $dx = $x - $tw / 2 }
    elseif ($align -eq 'Far') { $dx = $x + $boxW - $tw }
    if ($script:CANVAS_W -gt 0) {
        if ($dx -lt 4) { $dx = 4; $script:CLAMP++; Write-Host ("  [clamp] left: $text") }
        if (($dx + $tw) -gt ($script:CANVAS_W - 4)) { $dx = $script:CANVAS_W - 4 - $tw; $script:CLAMP++; Write-Host ("  [clamp] right: $text") }
        if ($dx -lt 4) { $dx = 4; $script:CLAMP++; Write-Host ("  [clamp] left2: $text") }
    }
    if (($dx + $tw) -gt $script:RIGHT) { $script:RIGHT = $dx + $tw }
    if (($y + $font.Size / $S) -gt $script:BOTTOM) { $script:BOTTOM = $y + $font.Size / $S }
    if ($script:TRACE_ON) { $script:TEXTS += ,@{ t = $text; x = [double]$dx; y = [double]$y; w = $tw; h = [double]($font.Size / $S) } }
    $b = Fill $hex
    $g.DrawString($text, $font, $b, [float]($dx * $S), [float]($y * $S))
    $b.Dispose()
}
function WrapLines($g, [string]$text, $font, [double]$maxW) {
    $out = @(); $cur = ''
    if ($null -eq $text) { $text = '' }
    # 还原换行：GDI+ 的 DrawString 会把 \n 当软换行自己折行，导致高度算不准；
    # 这里先把换行压成空格，由本函数统一按 maxW 折行（模型回答里的 \n\n 也照样处理）。
    $text = ($text -replace "`r`n", ' ' -replace "`n", ' ' -replace "`r", ' ').Trim()
    foreach ($ch in $text.ToCharArray()) {
        $t = $cur + $ch
        if ((MW $g $t $font) -gt $maxW -and $cur -ne '') { $out += $cur; $cur = [string]$ch }
        else { $cur = $t }
    }
    if ($cur -ne '') { $out += $cur }
    if ($out.Count -eq 0) { $out += '' }
    return $out
}
function Chip($g, [string]$text, $x, $y, $font, [string]$fillHex, [string]$textHex, [string]$strokeHex = '') {
    $w = [Math]::Round((MW $g $text $font) + 18)
    Box $g $x $y $w 20 $fillHex $strokeHex 10
    Txt $g $text ($x + 9) ($y + 4) $font $textHex
    return $w
}
function HLine($g, $x1, $x2, $y, [string]$hex = $C_LINE, [double]$lw = 1) {
    if (-not $script:DRAW) { return }
    $g.DrawLine((Strk $hex $lw), [float]($x1 * $S), [float]($y * $S), [float]($x2 * $S), [float]($y * $S))
}
function ArrowDown($g, $x, $y1, $y2, [string]$hex = '#B8B2AA') {
    if (-not $script:DRAW) { return }
    $pen = New-Object System.Drawing.Pen((Col $hex), ([float](1.4 * $S)))
    $g.DrawLine($pen, [float]($x * $S), [float]($y1 * $S), [float]($x * $S), [float](($y2 - 5) * $S))
    $g.FillPolygon((Fill $hex), @(
            (New-Object System.Drawing.PointF([float]($x * $S), [float]($y2 * $S))),
            (New-Object System.Drawing.PointF([float](($x - 4.5) * $S), [float](($y2 - 6) * $S))),
            (New-Object System.Drawing.PointF([float](($x + 4.5) * $S), [float](($y2 - 6) * $S)))))
    $pen.Dispose()
}
function ArrowRight($g, $x1, $x2, $y, [string]$hex = '#C98A1B') {
    if (-not $script:DRAW) { return }
    $pen = New-Object System.Drawing.Pen((Col $hex), ([float](1.4 * $S)))
    $g.DrawLine($pen, [float]($x1 * $S), [float]($y * $S), [float](($x2 - 5) * $S), [float]($y * $S))
    $g.FillPolygon((Fill $hex), @(
            (New-Object System.Drawing.PointF([float]($x2 * $S), [float]($y * $S))),
            (New-Object System.Drawing.PointF([float](($x2 - 5) * $S), [float](($y - 4.5) * $S))),
            (New-Object System.Drawing.PointF([float](($x2 - 5) * $S), [float](($y + 4.5) * $S)))))
    $pen.Dispose()
}
function CenterTitle($g, [string]$text, [double]$canvasW, [double]$y, $font, [double]$lh = 23) {
    $maxW = $canvasW - 32
    $i = 0
    foreach ($ln in (WrapLines $g $text $font $maxW)) {
        Txt $g $ln ($canvasW / 2) ($y + $i * $lh) $font $C_INK 'Center' $maxW
        $i++
    }
    return $i * $lh
}
function Fmt([double]$v, [string]$fmt) {
    if ($null -eq $v) { return '' }
    return $v.ToString($fmt, [System.Globalization.CultureInfo]::InvariantCulture)
}
function NewCanvas([double]$W, [double]$H, [string]$bg = $C_BG) {
    $bmp = New-Object System.Drawing.Bitmap([int]($W * $S), [int]($H * $S))
    $bmp.SetResolution(288, 288)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $g.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAlias
    $g.Clear((Col $bg))
    $script:CANVAS_W = $W - 4
    $rect = New-Object System.Drawing.RectangleF([float](4 * $S), 0, [float](($W - 8) * $S), [float]($H * $S))
    $g.SetClip($rect)
    return @{ bmp = $bmp; g = $g }
}
function SavePng($bmp, [string]$path) {
    $bmp.Save($path, [System.Drawing.Imaging.ImageFormat]::Png)
    $bmp.Dispose()
    $img = [System.Drawing.Image]::FromFile($path)
    $w = $img.Width; $h = $img.Height
    $img.Dispose()
    Write-Output ("  → {0}   {1} x {2} px   {3} KB" -f (Split-Path -Leaf $path), $w, $h, [math]::Round((Get-Item -LiteralPath $path).Length / 1KB, 1))
}
function DumpTrace([string]$figName) {
    if (-not $script:TRACE_ON) { return }
    $sb = New-Object System.Text.StringBuilder
    [void]$sb.AppendLine("### $figName  ($($script:TEXTS.Count) text runs)")
    foreach ($e in $script:TEXTS) {
        [void]$sb.AppendLine(("{0,7:N1} {1,7:N1} w={2,6:N1}  |{3}" -f $e.y, $e.x, $e.w, $e.t))
    }
    $bad = 0
    for ($i = 0; $i -lt $script:TEXTS.Count; $i++) {
        for ($j = $i + 1; $j -lt $script:TEXTS.Count; $j++) {
            $a = $script:TEXTS[$i]; $b = $script:TEXTS[$j]
            $ox = [Math]::Min($a.x + $a.w, $b.x + $b.w) - [Math]::Max($a.x, $b.x)
            $oy = [Math]::Min($a.y + $a.h * 0.8, $b.y + $b.h * 0.8) - [Math]::Max($a.y, $b.y)
            if ($ox -gt 2 -and $oy -gt 2) {
                $bad++
                [void]$sb.AppendLine(("  OVERLAP: [{0}] vs [{1}] ({2:N1} x {3:N1})" -f $a.t, $b.t, $ox, $oy))
            }
        }
    }
    [void]$sb.AppendLine("overlapping pairs: $bad")
    Add-Content -LiteralPath $script:TRACEFILE -Value $sb.ToString() -Encoding UTF8
    Write-Output ("  trace: $figName -> $($script:TEXTS.Count) text runs, $bad overlapping pairs")
    $script:TEXTS = @()
}
function Need($obj, [string]$name, [string]$where) {
    if ($null -eq $obj) { throw "$where 不存在，无法读取 $name" }
    $prop = $obj.PSObject.Properties[$name]
    if ($null -eq $prop) { throw "$where.$name 缺失（请重新运行 node lab6/build-fig6-data.mjs）" }
    if ($null -eq $prop.Value) { throw "$where.$name 为空" }
    return $prop.Value
}
function SummText($s) {
    if ($null -eq $s) { return '' }
    $parts = @()
    if ($null -ne $s.dishCount) { $parts += "dishCount $($s.dishCount)" }
    if ($null -ne $s.failedLines) { $parts += "未识别 $($s.failedLines) 行" }
    if ($null -ne $s.total) { $parts += "total $($s.total)" }
    if ($null -ne $s.matched) { $parts += "matched $($s.matched)" }
    if ($null -ne $s.excludedCount) { $parts += "排除 $($s.excludedCount) 道" }
    if ($null -ne $s.unknownInfo) { $parts += "信息缺失 $($s.unknownInfo) 道" }
    if ($null -ne $s.prices) { $parts += "均价 $($s.prices.avg) 元 · $($s.prices.min)—$($s.prices.max) 元" }
    if ($null -ne $s.top3) { $parts += "top3 " + (@($s.top3) -join '、') }
    if ($null -ne $s.created) { $parts += "created $($s.created)" }
    if ($null -ne $s.recordId) { $parts += "recordId $($s.recordId)" }
    return ($parts -join ' · ')
}

# ============================================================ 读数据
$D = Get-Content -LiteralPath $DataFile -Raw -Encoding UTF8 | ConvertFrom-Json
if ($null -eq $D) { throw "$DataFile 解析失败" }
$menu = Need $D 'menu' 'fig-data'
$normal = Need $D 'normal' 'fig-data'
$limits = Need $D 'limits' 'fig-data'
$confirmData = Need $D 'confirm' 'fig-data'
$failures = Need $D 'failures' 'fig-data'
$toolCount = @(Need $D 'tools' 'fig-data').Count

$probeBmp = New-Object System.Drawing.Bitmap(1600, 200)
$pg = [System.Drawing.Graphics]::FromImage($probeBmp)
$pg.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
$pg.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAlias

# ============================================================ 行模型（面板内部行）
$F_ROW = F 13; $F_SUB = F 12; $F_CHIP = F 12 'Bold'; $F_TITLE = F 14 'Bold'; $F_META = F 12; $F_FINAL = F 13

function RowsFromTask($g, $task, [double]$innerW, [switch]$Compact) {
    $rows = @()
    $events = @(Need $task 'events' 'task')
    foreach ($e in $events) {
        switch ($e.event) {
            'model.call' {
                $tools = @($e.toolCalls)
                $head = if ($tools.Count -gt 0) { "模型返回 $($e.latencyMs) ms · tool_calls：" + ($tools -join '、') } else { "模型返回 $($e.latencyMs) ms · 最终回答" }
                $rows += @{ kind = 'model'; step = $e.step; lines = @(WrapLines $g $head $F_ROW ($innerW - 78)); sub = @() }
            }
            'tool.result' {
                $st = [string]$e.status
                $code = if ($e.code) { "($($e.code))" } else { '' }
                $sum = SummText $e.resultSummary
                $msg = if ($e.message) { [string]$e.message } else { '' }
                $subTxt = (@($sum, $msg) | Where-Object { $_ -ne '' }) -join '  '
                $sub = @(WrapLines $g $subTxt $F_SUB ($innerW - 40))
                if ($subTxt -eq '') { $sub = @() }
                $rows += @{ kind = 'tool'; name = [string]$e.tool; status = $st; code = $code; latency = $e.latencyMs; lines = $sub }
            }
            'confirm' {
                $disp = [string]$e.displayText
                $maxLines = if ($Compact) { 2 } else { 5 }
                $lines = @(WrapLines $g $disp $F_SUB ($innerW - 40))
                if ($lines.Count -gt $maxLines) { $lines = @($lines[0..($maxLines - 1)]); $lines[$lines.Count - 1] = $lines[$lines.Count - 1] + ' …' }
                $rows += @{ kind = 'confirm'; decision = [string]$e.decision; waited = $e.waitedMs; lines = $lines }
            }
            'check' {
                $checks = @($e.checks)
                $pass = @($checks | Where-Object { $_.ok }).Count
                $fail = $checks | Where-Object { -not $_.ok }
                $sub = @()
                foreach ($c in $fail) { $sub += @(WrapLines $g ($c.name + '：' + $c.detail) $F_SUB ($innerW - 40)) }
                $rows += @{ kind = 'check'; ok = [bool]$e.ok; pass = $pass; total = $checks.Count; lines = $sub }
            }
            'stop' {
                $rows += @{ kind = 'stop'; reason = [string]$e.reason; lines = @(WrapLines $g ([string]$e.note) $F_SUB ($innerW - 40)) }
            }
            'model.error' {
                $rows += @{ kind = 'stop'; reason = [string]$e.code; lines = @(WrapLines $g ([string]$e.message) $F_SUB ($innerW - 40)) }
            }
        }
    }
    if (-not $Compact -and $task.finalText) {
        $rows += @{ kind = 'final'; lines = @(WrapLines $g ([string]$task.finalText) $F_FINAL $innerW) }
    }
    return $rows
}

function RowH($row, [double]$innerW) {
    switch ($row.kind) {
        'model' { return 26 + (@($row.lines) | Measure-Object).Count * 17 + 6 }
        'tool' { return 22 + (@($row.lines) | Measure-Object).Count * 17 + 8 }
        'confirm' { return 24 + (@($row.lines) | Measure-Object).Count * 16 + 6 }
        'check' { return 24 + (@($row.lines) | Measure-Object).Count * 16 + 6 }
        'stop' { return 24 + (@($row.lines) | Measure-Object).Count * 17 + 6 }
        'final' { return 22 + (@($row.lines) | Measure-Object).Count * 20 }
        'text' { return 4 + (@($row.lines) | Measure-Object).Count * 17 }
        default { return 20 }
    }
}

function HeadH($g, [string]$title, [string]$meta, [string]$subtitle, [double]$innerW) {
    $h = 26
    if ($meta -ne '' -and ((MW $g $title $F_TITLE) + (MW $g $meta $F_META) + 36) -gt $innerW) { $h += 16 }
    if ($subtitle -ne '') { $h += 16 }
    return $h
}

function DrawPanel($g, $x, $y, [double]$W, [string]$title, [string]$meta, [string]$subtitle, $rows) {
    $innerW = $W - 32
    $headH = HeadH $g $title $meta $subtitle $innerW
    $h = 14 + $headH
    foreach ($r in $rows) { $h += (RowH $r $innerW) }
    $h += 10
    Box $g $x $y $W $h $C_CARD $C_LINE 12
    $tx = $x + 16
    Box $g $tx ($y + 15) 10 10 $C_BRAND '' 3
    Txt $g $title ($tx + 16) ($y + 12) $F_TITLE $C_INK
    $metaInLine = $true
    if ($meta -ne '' -and ((MW $g $title $F_TITLE) + (MW $g $meta $F_META) + 36) -gt $innerW) { $metaInLine = $false }
    if ($meta -ne '' -and $metaInLine) { Txt $g $meta $tx ($y + 14) $F_META $C_INK2 'Far' $innerW }
    $yy = $y + 12 + 26
    if ($meta -ne '' -and -not $metaInLine) {
        Txt $g $meta $tx $yy $F_META $C_INK2
        $yy += 16
    }
    if ($subtitle -ne '') {
        Txt $g $subtitle $tx $yy $F_SUB $C_INK2
        $yy += 16
    }
    $yy += 2
    foreach ($r in $rows) {
        switch ($r.kind) {
            'model' {
                $chipTxt = "步 $($r.step)"
                $cw = Chip $g $chipTxt $tx $yy $F_CHIP $C_BRAND '#FFFFFF'
                $ty = $yy + 3
                foreach ($ln in @($r.lines)) { Txt $g $ln ($tx + $cw + 8) $ty $F_ROW $C_INK; $ty += 17 }
            }
            'tool' {
                $dotCol = $C_GREEN
                if ($r.status -ne 'OK') { $dotCol = $C_RED }
                $g.FillEllipse((Fill $dotCol), [float](($tx + 4) * $S), [float](($yy + 7) * $S), [float](6 * $S), [float](6 * $S))
                $nw = MW $g $r.name $F_ROW
                Txt $g $r.name ($tx + 18) $yy $F_ROW $C_INK
                $stCol = if ($r.status -eq 'OK') { $C_GREEN } elseif ($r.status -eq 'DENIED') { $C_WARN_INK } else { $C_RED }
                $stTxt = "$($r.status)$($r.code)"
                Txt $g $stTxt ($tx + 18 + $nw + 10) $yy $F_SUB $stCol
                if ($r.latency -ne $null) { Txt $g "$($r.latency) ms" ($tx + $innerW) $yy $F_META $C_INK2 'Far' 0 }
                $sy = $yy + 20
                foreach ($ln in @($r.lines)) { Txt $g $ln ($tx + 18) $sy $F_SUB $C_INK2; $sy += 17 }
            }
            'confirm' {
                $cw = Chip $g '人工确认' $tx $yy $F_CHIP $C_WARN $C_WARN_INK $C_WARN_LINE
                $decTxt = "决定：$($r.decision) · 等待 $($r.waited) ms"
                Txt $g $decTxt ($tx + $cw + 8) ($yy + 3) $F_ROW $C_WARN_INK
                $sy = $yy + 22
                foreach ($ln in @($r.lines)) { Txt $g $ln ($tx + 18) $sy $F_SUB $C_INK2; $sy += 16 }
            }
            'check' {
                $fill = if ($r.ok) { $C_GREEN_BG } else { $C_RED_BG }
                $ink = if ($r.ok) { $C_GREEN } else { $C_RED }
                $cw = Chip $g $(if ($r.ok) { '检查通过' } else { '检查未通过' }) $tx $yy $F_CHIP $fill $ink
                Txt $g ("$($r.pass)/$($r.total) 项通过") ($tx + $cw + 8) ($yy + 3) $F_ROW $C_INK
                $sy = $yy + 22
                foreach ($ln in @($r.lines)) { Txt $g $ln ($tx + 18) $sy $F_SUB $C_RED; $sy += 16 }
            }
            'stop' {
                $cw = Chip $g 'STOP' $tx $yy $F_CHIP $C_RED_BG $C_RED
                Txt $g $r.reason ($tx + $cw + 8) ($yy + 3) $F_ROW $C_RED
                $sy = $yy + 20
                foreach ($ln in @($r.lines)) { Txt $g $ln ($tx + 18) $sy $F_SUB $C_INK2; $sy += 17 }
            }
            'final' {
                HLine $g $tx ($tx + $innerW) $yy $C_LINE
                Txt $g '最终回答' $tx ($yy + 6) $F_SUB $C_INK2
                $fy = $yy + 24
                foreach ($ln in @($r.lines)) { Txt $g $ln $tx $fy $F_FINAL $C_INK; $fy += 20 }
            }
            'text' {
                $ty = $yy + 2
                foreach ($ln in @($r.lines)) { Txt $g $ln $tx $ty $F_SUB $C_INK2; $ty += 17 }
            }
        }
        $yy += (RowH $r $innerW)
    }
    return $h
}

function PanelH($g, [double]$W, [string]$title, [string]$meta, [string]$subtitle, $rows) {
    $innerW = $W - 32
    $h = 14 + (HeadH $g $title $meta $subtitle $innerW)
    foreach ($r in $rows) { $h += (RowH $r $innerW) }
    return ($h + 10)
}

# ============================================================ 图6-1 Agent 循环（竖向流程图 + 侧支路）
function DrawFlow6($g) {
    $ML = 32
    $BW = 470
    $SX = 552
    $SW = 264
    $CW = 848
    $GAP = 24
    $fT = F 14 'Bold'; $fB = F 13; $fS = F 12
    $lhT = 20; $lhB = Lh 13; $lhS = Lh 12
    $padT = 12; $padB = 10
    $bodyX = 54
    $bodyW = $BW - $bodyX - 14
    $maxSteps = [int](Need $limits 'maxSteps' 'limits')
    $maxMs = [int](Need $limits 'totalDeadlineMs' 'limits')
    $confirmSec = [int](Need $limits 'confirmTimeoutMs' 'limits') / 1000

    $steps = @(
        @{ n = '1'; t = '任务输入'; lines = @('目标 + 已知条件：预算 12 元、避开辛辣与花生/虾蟹、今天日期', '由程序组装 system 与 user 消息'); side = $null },
        @{ n = '2'; t = '模型提出调用请求'; lines = @("返回 tool_calls：工具名 + JSON 参数（$toolCount 个工具任选）", '模型只决定"调什么、传什么"，不直接执行');
            side = @{ lines = @('未登记 / 禁止工具', '→ 拒绝并回传原因'); tag = '拒绝' } },
        @{ n = '3'; t = '程序检查（执行前）'; lines = @('允许列表 → Schema 校验 → 目录边界 → 写操作人工确认', '每一步先查最大步数与总时限');
            side = @{ lines = @('参数错误 ARGS_INVALID', '→ 不执行，错误回传模型'); tag = '拦截' } },
        @{ n = '4'; t = '执行工具'; lines = @('只读工具 ≤ 0.8 s、写工具 ≤ 1.2 s', '超时只停止等待，不保证后台已停');
            side = @{ lines = @('工具异常 TOOL_EXCEPTION', '→ 错误回传模型'); tag = '异常' } },
        @{ n = '5'; t = '结果写回上下文'; lines = @('assistant(tool_calls) + role=tool 消息（接口契约）', '模型下一轮据此继续，不是只打印'); side = $null },
        @{ n = '6'; t = '模型继续或给最终回答'; lines = @('有 tool_calls 回到第 2 步；没有则进入结果检查', "写操作确认窗口 $confirmSec 秒");
            side = @{ lines = @('拒绝 / 超时 → 不执行', '任务终止（CONFIRM_DENIED）'); tag = '确认' } },
        @{ n = '7'; t = '成功标准检查'; lines = @('菜名均在菜单内、预算内、无辛辣/致敏、统计数字与工具一致', '检查规则写在程序里，不看模型怎么说');
            side = @{ lines = @('未通过 → 反馈修正 1 次', '仍不通过 → CHECK_FAILED'); tag = '复核' } },
        @{ n = '8'; t = '输出结果与日志'; lines = @('OK / CONFIRM_DENIED / STEP_LIMIT / TIME_LIMIT / MODEL_FAILED', '每次运行落盘：步数、时延、token、工具结果、状态'); side = $null }
    )

    $TITLE = '图6-1  Agent 循环与三道检查点（参数校验 / 人工确认 / 停止检查）'

    $script:DRAW = $false; $script:CANVAS_W = 0
    $titleH = CenterTitle $g $TITLE $CW 8 (F 15 'Bold')
    $y = 8 + $titleH + 14
    $geo = @()
    foreach ($st in $steps) {
        $ls = @()
        foreach ($ln in $st.lines) { $ls += (WrapLines $g $ln $fB $bodyW) }
        $h = $padT + $lhT + 4 + ($ls.Count * $lhB) + $padB
        $sideH = 0; $sideLines = @()
        if ($null -ne $st.side) {
            foreach ($ln in $st.side.lines) { $sideLines += (WrapLines $g $ln $fS ($SW - 22)) }
            $sideH = 10 + ($sideLines.Count * $lhS) + 10
        }
        $geo += @{ y = $y; h = $h; lines = $ls; sideH = $sideH; sideLines = $sideLines }
        $y += $h + $GAP
    }
    $noteY = $y - $GAP + 12
    $canvasH = $noteY + 22

    $script:DRAW = $true
    $script:CLAMP = 0; $script:RIGHT = 0; $script:BOTTOM = 0
    $c = NewCanvas $CW $canvasH $C_BG
    $g2 = $c.g
    [void](CenterTitle $g2 $TITLE $CW 8 (F 15 'Bold'))

    for ($i = 0; $i -lt $steps.Count; $i++) {
        $st = $steps[$i]; $gy = $geo[$i]
        $bx = $ML; $by = $gy.y; $bh = $gy.h
        Box $g2 $bx $by $BW $bh $C_CARD '#DAD5CE' 12
        Box $g2 ($bx + 12) ($by + 13) 30 30 $C_BRAND '' 15
        Txt $g2 $st.n ($bx + 12 + 15) ($by + 18) (F 14 'Bold') '#FFFFFF' 'Center'
        Txt $g2 $st.t ($bx + $bodyX) ($by + 11) $fT $C_INK
        $ty = $by + $padT + $lhT + 4
        foreach ($ln in $gy.lines) { Txt $g2 $ln ($bx + $bodyX) $ty $fB $C_INK2; $ty += $lhB }
        if ($i -lt $steps.Count - 1) { ArrowDown $g2 ($bx + $BW / 2) ($by + $bh) ($by + $bh + $GAP) $C_ARROW }
        if ($null -ne $st.side) {
            $sy = $by + ($bh - $gy.sideH) / 2
            Box $g2 $SX $sy $SW $gy.sideH $C_WARN $C_WARN_LINE 12 1 $true
            $ly = $sy + 9
            foreach ($ln in $gy.sideLines) { Txt $g2 $ln ($SX + 10) $ly $fS $C_WARN_INK; $ly += $lhS }
            $cy = $by + $bh / 2
            ArrowRight $g2 ($bx + $BW) $SX $cy $C_WARN_LINE
            $tagW = MW $g2 $st.side.tag $fS
            Box $g2 ($bx + $BW + 4) ($cy - 20) ($tagW + 10) 17 $C_BG '' 3
            Txt $g2 $st.side.tag ($bx + $BW + 9) ($cy - 18) (F 11) $C_WARN_INK
        }
    }
    $note = "本轮真实运行：$($normal.steps) 步 · $($normal.elapsedMs) ms · $($normal.usage.totalTokens) token · 模型 $($normal.model) · maxSteps=$maxSteps / 总时限 $([int]($maxMs / 1000)) s"
    Txt $g2 $note $ML $noteY (F 12) $C_INK2
    Write-Output ("  自检：文字夹取 $script:CLAMP 次；最右墨迹 $([Math]::Round($script:RIGHT)) / 画布 $CW；最下墨迹 $([Math]::Round($script:BOTTOM)) / 画布高 $canvasH")
    DumpTrace 'fig6-1-FLOW'
    SavePng $c.bmp (Join-Path $OutDir 'fig6-1-Agent循环与检查点.png')
}

# ============================================================ 图6-2 正常运行的逐步记录
function DrawNormalRun($g) {
    $W = 848
    $innerW = $W - 64
    $title = '图6-2  正常运行记录（真实模型 + 真实工具）'
    $script:DRAW = $false; $script:CANVAS_W = 0
    $titleH = CenterTitle $g $title $W 8 (F 15 'Bold')
    $rows = RowsFromTask $g $normal $innerW
    $meta = "$($normal.taskId) · $($normal.model) · $($normal.mode)"
    $subtitle = "node lab6/run-normal.mjs 的真实输出（日志 data/logs/lab6/normal/）"
    $panelH = PanelH $g ($W - 32) '运行记录' $meta $subtitle $rows
    $canvasH = 8 + $titleH + 10 + $panelH + 16

    $script:DRAW = $true
    $script:CLAMP = 0; $script:RIGHT = 0; $script:BOTTOM = 0
    $c = NewCanvas $W $canvasH $C_BG
    $g2 = $c.g
    [void](CenterTitle $g2 $title $W 8 (F 15 'Bold'))
    $y = 8 + $titleH + 10
    [void](DrawPanel $g2 16 $y ($W - 32) '运行记录' $meta $subtitle $rows)
    Write-Output ("  自检：文字夹取 $script:CLAMP 次；最右墨迹 $([Math]::Round($script:RIGHT)) / 画布 $W；最下墨迹 $([Math]::Round($script:BOTTOM)) / 画布高 $canvasH")
    DumpTrace 'fig6-2-NORMAL-RUN'
    SavePng $c.bmp (Join-Path $OutDir 'fig6-2-正常运行记录.png')
}

# ============================================================ 图6-3 人工确认三态
function DrawConfirm($g) {
    $W = 848
    $innerW = $W - 64
    $title = '图6-3  写操作的人工确认（同意 / 拒绝 / 超时）'
    $script:DRAW = $false; $script:CANVAS_W = 0
    $titleH = CenterTitle $g $title $W 8 (F 15 'Bold')

    $panels = @()
    $specs = @(
        @{ key = 'approve'; label = '① 用户同意（approve）'; ok = $true; note = '执行 write_meal_record，记录文件 +1 行' },
        @{ key = 'reject'; label = '② 用户拒绝（reject）'; ok = $false; note = '不执行，记录文件不变，任务终止' },
        @{ key = 'timeout'; label = '③ 等待超时（timeout）'; ok = $false; note = '不执行，记录文件不变，任务终止' }
    )
    $summaryMap = @{}
    foreach ($d in @($confirmData.summary.decisions)) { $summaryMap[$d.decision] = $d }

    $y = 8 + $titleH + 10
    foreach ($sp in $specs) {
        $task = $confirmData.($sp.key)
        $rows = @()
        $conf = @($task.confirmations)[0]
        $disp = ''
        if ($conf -ne $null) { $disp = [string]$conf.displayText }
        $rows += @{ kind = 'confirm'; decision = [string]$conf.decision; waited = $conf.waitedMs; lines = @(WrapLines $g $disp $F_SUB ($innerW - 40)) }
        foreach ($e in @($task.events)) {
            if ($e.event -eq 'tool.result' -and $e.tool -eq 'write_meal_record') {
                $sum = SummText $e.resultSummary
                $sub = @()
                if ($e.message) { $sub += @(WrapLines $g ([string]$e.message) $F_SUB ($innerW - 40)) }
                if ($sum -ne '') { $sub += @(WrapLines $g $sum $F_SUB ($innerW - 40)) }
                $rows += @{ kind = 'tool'; name = [string]$e.tool; status = [string]$e.status; code = if ($e.code) { "($($e.code))" } else { '' }; latency = $e.latencyMs; lines = $sub }
            }
        }
        $rec = $summaryMap[$sp.key]
        $recTxt = if ($rec -ne $null) { "记录文件行数：$($rec.records) 行（运行前清空）· $($sp.note)" } else { $sp.note }
        $statusTxt = "任务状态：$($task.status)"
        $rows += @{ kind = 'text'; lines = @(WrapLines $g $recTxt $F_SUB ($innerW - 40)) }
        $rows += @{ kind = 'text'; lines = @(WrapLines $g $statusTxt $F_SUB ($innerW - 40)) }
        $panelH = PanelH $g ($W - 32) $sp.label $task.taskId '' $rows
        $panels += @{ rows = $rows; h = $panelH; label = $sp.label; taskId = $task.taskId; note = $sp.note }
    }
    $canvasH = 8 + $titleH + 10 + (($panels | ForEach-Object { $_.h } | Measure-Object -Sum).Sum) + 16 * 3
    $script:DRAW = $true
    $script:CLAMP = 0; $script:RIGHT = 0; $script:BOTTOM = 0
    $c = NewCanvas $W $canvasH $C_BG
    $g2 = $c.g
    [void](CenterTitle $g2 $title $W 8 (F 15 'Bold'))
    $y = 8 + $titleH + 10
    foreach ($p in $panels) {
        [void](DrawPanel $g2 16 $y ($W - 32) $p.label $p.taskId '' $p.rows)
        $y += $p.h + 16
    }
    Write-Output ("  自检：文字夹取 $script:CLAMP 次；最右墨迹 $([Math]::Round($script:RIGHT)) / 画布 $W；最下墨迹 $([Math]::Round($script:BOTTOM)) / 画布高 $canvasH")
    DumpTrace 'fig6-3-CONFIRM'
    SavePng $c.bmp (Join-Path $OutDir 'fig6-3-人工确认三态.png')
}

# ============================================================ 图6-4 四类失败与限制
function DrawFailures($g) {
    $W = 888
    $PW = 400
    $title = '图6-4  四类失败与限制：程序返回明确状态'
    $script:DRAW = $false; $script:CANVAS_W = 0
    $titleH = CenterTitle $g $title $W 8 (F 15 'Bold')

    $specs = @(
        @{ key = 'paramError'; label = '① 参数错误（ARGS_INVALID）'; task = $failures.paramError },
        @{ key = 'toolError'; label = '② 工具异常（TOOL_EXCEPTION）'; task = $failures.toolError },
        @{ key = 'stepLimit'; label = '③ 步数上限（STEP_LIMIT）'; task = $failures.stepLimit },
        @{ key = 'timeLimit'; label = '④ 总时限（TIME_LIMIT）'; task = $failures.timeLimit }
    )
    $panels = @()
    foreach ($sp in $specs) {
        $rows = RowsFromTask $g $sp.task ($PW - 32) -Compact
        $rows += @{ kind = 'text'; lines = @(WrapLines $g "任务状态：$($sp.task.status)" $F_SUB ($PW - 32 - 40)) }
        $ph = PanelH $g ($PW - 32) $sp.label $sp.task.taskId '' $rows
        $panels += @{ rows = $rows; h = $ph; label = $sp.label; taskId = $sp.task.taskId }
    }
    $row1H = [Math]::Max($panels[0].h, $panels[1].h)
    $row2H = [Math]::Max($panels[2].h, $panels[3].h)
    $y0 = 8 + $titleH + 10
    $canvasH = $y0 + $row1H + 16 + $row2H + 16
    $script:DRAW = $true
    $script:CLAMP = 0; $script:RIGHT = 0; $script:BOTTOM = 0
    $c = NewCanvas $W $canvasH $C_BG
    $g2 = $c.g
    [void](CenterTitle $g2 $title $W 8 (F 15 'Bold'))
    $x1 = 24; $x2 = 24 + $PW + 40
    [void](DrawPanel $g2 $x1 $y0 $PW $panels[0].label $panels[0].taskId '' $panels[0].rows)
    [void](DrawPanel $g2 $x2 $y0 $PW $panels[1].label $panels[1].taskId '' $panels[1].rows)
    $y2 = $y0 + $row1H + 16
    [void](DrawPanel $g2 $x1 $y2 $PW $panels[2].label $panels[2].taskId '' $panels[2].rows)
    [void](DrawPanel $g2 $x2 $y2 $PW $panels[3].label $panels[3].taskId '' $panels[3].rows)
    Write-Output ("  自检：文字夹取 $script:CLAMP 次；最右墨迹 $([Math]::Round($script:RIGHT)) / 画布 $W；最下墨迹 $([Math]::Round($script:BOTTOM)) / 画布高 $canvasH")
    DumpTrace 'fig6-4-FAILURES'
    SavePng $c.bmp (Join-Path $OutDir 'fig6-4-四类失败与限制.png')
}

# ============================================================ 执行
DrawFlow6 $pg
DrawNormalRun $pg
DrawConfirm $pg
DrawFailures $pg
$pg.Dispose(); $probeBmp.Dispose()
Write-Output "完成：$OutDir"
