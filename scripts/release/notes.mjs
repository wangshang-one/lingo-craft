export function notes(version) {
  const setup = `Lingo-Craft-Setup-${version}.exe`
  return [
    '### First installation',
    '',
    'Close Lingo Craft and Lingo Craft Preview before installing, repairing or uninstalling.',
    `Download ${setup} and open PowerShell in the folder that contains it. Paste the whole block below. Windows may warn that the setup is not signed.`,
    '',
    '\x60\x60\x60powershell',
    '& {',
    '  try {',
    "    if ($env:LOCALAPPDATA -notmatch '^(?:[A-Za-z]:[\\/\\\\]|\\\\\\\\)') { throw 'LOCALAPPDATA must name an absolute folder.' }",
    '    foreach ($entry in [IO.Directory]::GetFileSystemEntries($env:LOCALAPPDATA)) {',
    "      if ([IO.Path]::GetFileName($entry) -eq 'LingoCraftProgram') { throw 'LingoCraftProgram already exists in LOCALAPPDATA. Setup was stopped.' }",
    '    }',
    `    & '.\\${setup}'`,
    '  } catch { Write-Host $_ }',
    '}',
    '\x60\x60\x60',
    '',
    `If setup stopped because Lingo Craft is installed or was installed here before, see [Repairing or reinstalling the installed app](https://github.com/wangshang-one/lingo-craft/blob/v${version}/README.md#repairing-or-reinstalling-the-installed-app).`,
    '',
    '### Updating',
    '',
    'Lingo Craft downloads updates automatically. When it says the new version is ready, close and reopen the app. You can also look for updates in Settings → About.',
    '',
    `Source code for this release is at tag v${version} in this repository, under AGPL-3.0-or-later.`
  ].join('\n')
}
