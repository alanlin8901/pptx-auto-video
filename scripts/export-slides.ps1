param(
    [Parameter(Mandatory=$true)][string]$PptxPath,
    [Parameter(Mandatory=$true)][string]$OutputDir,
    [int]$Width = 1920,
    [int]$Height = 1080
)

$ErrorActionPreference = "Stop"

$resolvedPptx = (Resolve-Path -LiteralPath $PptxPath).Path
if (-not (Test-Path -LiteralPath $OutputDir)) {
    New-Item -ItemType Directory -Path $OutputDir -Force | Out-Null
}
$resolvedOut = (Resolve-Path -LiteralPath $OutputDir).Path

$pp = $null
$pres = $null
$createdNewInstance = $false

try {
    try {
        $pp = [Runtime.InteropServices.Marshal]::GetActiveObject("PowerPoint.Application")
    } catch {
        $pp = New-Object -ComObject PowerPoint.Application
        $createdNewInstance = $true
    }

    # Open(FileName, ReadOnly=msoTrue(-1), Untitled=msoFalse(0), WithWindow=msoFalse(0))
    $pres = $pp.Presentations.Open($resolvedPptx, -1, 0, 0)
    $count = $pres.Slides.Count
    Write-Output "SLIDE_COUNT=$count"

    for ($i = 1; $i -le $count; $i++) {
        $slide = $pres.Slides.Item($i)
        $fileName = ("slide-{0:D3}.png" -f $i)
        $targetFile = Join-Path $resolvedOut $fileName
        $slide.Export($targetFile, "PNG", $Width, $Height)
        Write-Output "EXPORTED=$i/$count"
    }
} finally {
    if ($pres -ne $null) {
        try { $pres.Close() } catch {}
        try { [void][Runtime.InteropServices.Marshal]::ReleaseComObject($pres) } catch {}
    }
    if ($pp -ne $null) {
        if ($createdNewInstance) {
            try { $pp.Quit() } catch {}
        }
        try { [void][Runtime.InteropServices.Marshal]::ReleaseComObject($pp) } catch {}
    }
    [GC]::Collect()
    [GC]::WaitForPendingFinalizers()
}
