// Windows development entry (0048, replaced 2026-11-13). Runs inside the project's
// own electron.exe: a GUI program, so no console window appears, and no Windows
// Script Host file is needed (security programs can wrongly block those; 0078).
// It starts `electron-vite dev --watch` hidden, writes a log per attempt and shows a
// native error box if the preview fails. It keeps shortcuts in the project folder
// and on the desktop that start the preview without a console window (2026-11-16).
'use strict'

const { spawn, spawnSync } = require('node:child_process')
const {
  appendFileSync,
  unlinkSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  closeSync
} = require('node:fs')
const { randomUUID } = require('node:crypto')
const path = require('node:path')
const electron = require('electron')

const root = path.resolve(__dirname, '..')
const title = 'Lingo Craft Live Preview'
const shortcutName = 'Lingo Craft Preview.lnk'
// The preview's shortcut had this name before; now it is the installed program's (0137).
const oldShortcutName = 'Lingo Craft.lnk'
const shortcutsOnly = process.argv.includes('--shortcuts-only')

function cleanEnvironment() {
  const env = { ...process.env, FORCE_COLOR: '0' }
  delete env.ELECTRON_RUN_AS_NODE
  delete env.ELECTRON_RENDERER_URL
  return env
}

// An inherited ELECTRON_RUN_AS_NODE turns electron.exe into plain Node, without
// the dialog API. Restart once as a real Electron app with the variable removed.
function restartAsElectron() {
  const child = spawn(
    process.execPath,
    shortcutsOnly ? [__filename, '--shortcuts-only'] : [__filename],
    {
      env: cleanEnvironment(),
      stdio: 'ignore',
      windowsHide: true
    }
  )
  child.once('exit', (code) => process.exit(code ?? 1))
  child.once('error', () => process.exit(1))
}

function launch() {
  const { app, dialog, shell } = electron
  app.setPath('userData', path.join(root, '.test-output', 'preview-launcher'))
  app.disableHardwareAcceleration()
  let logPath = ''

  const icon = path.join(root, 'resources', 'icon.ico')
  // What a launcher writes for the source tree in this folder.
  const linkFor = (folder) => ({
    target: path.join(folder, path.relative(root, process.execPath)),
    args: '"' + path.join(folder, path.relative(root, __filename)) + '"',
    cwd: folder
  })
  const wanted = {
    ...linkFor(root),
    description: 'Lingo Craft 开发预览',
    icon: existsSync(icon) ? icon : process.execPath,
    iconIndex: 0
  }
  function shortcutAt(file) {
    try {
      return shell.readShortcutLink(file)
    } catch {
      return null // missing, or no shortcut
    }
  }

  // Same program and same arguments, whole: a part of them may belong to a link of the user.
  function leadsAs(link, other) {
    const same = (one, two) => one.toLowerCase() === two.toLowerCase()
    return same(link.target, other.target) && same(link.args ?? '', other.args)
  }

  // Shortcuts that run this launcher directly (no console window). Written when missing or
  // leading to a launcher elsewhere (the folder moved). Anything else of that name is not ours.
  function writeShortcut(file) {
    const current = shortcutAt(file)
    const ours =
      current?.description === wanted.description &&
      !!current.cwd &&
      leadsAs(current, linkFor(current.cwd))
    if (lstatSync(file, { throwIfNoEntry: false }) && !ours)
      throw new Error('something else has the name ' + shortcutName)
    if (
      current?.target === wanted.target &&
      current.args === wanted.args &&
      current.cwd === wanted.cwd &&
      current.icon === wanted.icon
    )
      return
    if (!shell.writeShortcutLink(file, 'create', wanted)) throw new Error('not written')
    appendLog('Shortcut ready: ' + file)
  }
  // Only the one that leads to this launcher: the installed program leaves a foreign one alone
  // and would get none of its own.
  function removeOldShortcut(file) {
    const old = shortcutAt(file)
    if (!old || !leadsAs(old, wanted)) return
    unlinkSync(file)
    appendLog('Old shortcut removed: ' + file)
  }
  function keepShortcut(folder) {
    try {
      writeShortcut(path.join(folder, shortcutName))
      removeOldShortcut(path.join(folder, oldShortcutName))
      return true
    } catch (error) {
      appendLog(
        'Shortcut not set: ' +
          folder +
          ' (' +
          (error instanceof Error ? error.message : String(error)) +
          ')'
      )
      return false
    }
  }

  // Electron crashes (0xC0000005) in about one of six starts that end in the same turn of the
  // event loop in which it became ready; none of 160 did one turn later (measured 2026-12-31).
  function end(code) {
    setImmediate(() => app.exit(code))
  }
  function appendLog(message) {
    appendFileSync(logPath, message + '\r\n', 'utf8')
  }
  function notify(message) {
    dialog.showErrorBox(title, message)
  }
  function fail(reason) {
    appendLog('Launcher error: ' + reason)
    notify(
      '开发预览启动失败或意外退出。\n\n' +
        reason +
        '\n\n如果 localhost:5173 已被占用，请关闭已有预览或检查占用者。\n日志：\n' +
        logPath
    )
    end(1)
  }

  app.whenReady().then(() => {
    try {
      const logDirectory = path.join(root, '.test-output', 'preview-logs')
      mkdirSync(logDirectory, { recursive: true })
      const name = `preview-${Date.now()}-${randomUUID().slice(0, 8)}.log`
      logPath = path.join(logDirectory, name)
      appendLog('Lingo Craft live preview - ' + new Date().toUTCString())
      if (process.platform === 'win32') {
        const projectShortcut = keepShortcut(root)
        const desktopShortcut = keepShortcut(app.getPath('desktop'))
        if (shortcutsOnly) return end(projectShortcut && desktopShortcut ? 0 : 1)
      }
      if (shortcutsOnly) return end(1)

      const env = cleanEnvironment()
      const where = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'where.exe')
      if (spawnSync(where, ['/q', 'node.exe'], { env, windowsHide: true }).status !== 0)
        return fail('Node.js is missing. Install the version listed in README.md.')
      const cli = path.join(root, 'node_modules', 'electron-vite', 'bin', 'electron-vite.js')
      if (!existsSync(cli))
        return fail('Dependencies are missing. Run npm.cmd ci in this project folder first.')

      // Same dev --watch mode as `npm run dev`, invoked directly without npm.
      function startPreview() {
        const request = path.join(logDirectory, randomUUID() + '.restart')
        env.LINGO_CRAFT_PREVIEW_RESTART = request
        const log = openSync(logPath, 'a')
        const child = spawn('node.exe', [cli, 'dev', '--watch'], {
          cwd: root,
          env,
          stdio: ['ignore', log, log],
          windowsHide: true
        })
        closeSync(log)
        child.once('error', (error) => fail('Could not start Node.js: ' + error.message))
        child.once('exit', (code, signal) => {
          const result = code ?? 1
          appendLog(
            'Preview exited with code ' + result + (signal ? ' (' + signal + ')' : '') + '.'
          )
          try {
            unlinkSync(request)
            return startPreview()
          } catch (error) {
            if (error.code !== 'ENOENT') return fail(error.message)
          }
          if (result !== 0) return fail('Development process exit code: ' + result + '.')
          end(0)
        })
      }
      startPreview()
    } catch (error) {
      notify(
        '无法启动开发预览。\n\n' +
          (error instanceof Error ? error.message : String(error)) +
          (logPath ? '\n\n日志：\n' + logPath : '\n\n项目目录：\n' + root)
      )
      end(1)
    }
  })
}

if (typeof electron === 'string' || !electron.app) restartAsElectron()
else launch()
