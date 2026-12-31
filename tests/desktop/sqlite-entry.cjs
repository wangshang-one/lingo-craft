// Isolated driver experiment, never imported by the production application.
const { app } = require('electron')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { spawn } = require('node:child_process')
const { Worker } = require('node:worker_threads')
const net = require('node:net')
const { createHash } = require('node:crypto')
const { pathToFileURL } = require('node:url')
const target = process.env.LINGO_CRAFT_SQLITE_TEST_DATA
if (!target) throw new Error('An isolated test directory is required')
app.setPath('userData', target)
app.disableHardwareAcceleration()
const report = {
  versions: process.versions,
  checks: [],
  packagedSource: __filename.includes('.asar'),
  runtime: {
    packaged: app.isPackaged,
    executable: process.execPath,
    resources: process.resourcesPath,
    application: app.getAppPath(),
    cwd: process.cwd(),
    userData: app.getPath('userData')
  }
}

// Windows-only candidate, confined to this probe. No production lock protocol yet.
function ownershipKeys(databasePath) {
  const canonical = fs.realpathSync.native(databasePath)
  const identity = (file) => {
    const stat = fs.statSync(file, { bigint: true })
    assert.notEqual(stat.ino, 0n, 'filesystem must expose physical identity')
    return `${stat.dev}:${stat.ino}`
  }
  // Root ownership survives database replacement; file ownership catches hard links.
  return [identity(path.dirname(canonical)), identity(canonical)]
    .map((id) => `\\\\.\\pipe\\lingo-craft-probe-${createHash('sha256').update(id).digest('hex')}`)
    .sort()
}

async function acquireOwnership(databasePath) {
  const servers = []
  const release = async () => {
    for (const server of servers.reverse()) {
      await new Promise((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve()))
      )
    }
  }
  try {
    for (const key of ownershipKeys(databasePath)) {
      const server = net.createServer((socket) => socket.destroy())
      await new Promise((resolve, reject) => {
        server.once('error', reject)
        server.listen(key, resolve)
      })
      servers.push(server)
    }
    return release
  } catch (error) {
    await release()
    throw error
  }
}

async function ownershipChild() {
  const file = process.env.LINGO_CRAFT_SQLITE_SHARED
  let release
  try {
    release = await acquireOwnership(file)
  } catch (error) {
    if (!['EADDRINUSE', 'EACCES'].includes(error.code)) throw error
    process.stdout.write('OWNERSHIP:rejected\n')
    return
  }
  const { DatabaseSync } = require('node:sqlite')
  let db
  try {
    db = new DatabaseSync(file)
    db.prepare('INSERT INTO notes VALUES (?, ?, 1)').run(
      process.env.LINGO_CRAFT_SQLITE_OWNER_ID,
      'owner acquired'
    )
    // No transaction held: ownership must last between writes as well.
    process.stdout.write('OWNERSHIP:acquired\n')
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        clearInterval(poll)
        reject(new Error('Owner lifetime exceeded test budget'))
      }, 15_000)
      const poll = setInterval(() => {
        if (fs.existsSync(path.join(target, 'close-request'))) {
          clearInterval(poll)
          clearTimeout(timer)
          resolve()
        }
      }, 20)
    })
  } finally {
    db?.close()
    await release()
  }
}

async function probeOwnership(file) {
  assert.equal(process.platform, 'win32', 'ownership candidate currently targets Windows only')
  const children = []
  let sequence = 0
  const start = (candidate) => {
    const id = `owner-${++sequence}`
    const data = path.join(target, id)
    fs.mkdirSync(data)
    const env = {
      ...process.env,
      LINGO_CRAFT_SQLITE_ROLE: 'ownership',
      LINGO_CRAFT_SQLITE_OWNER_ID: id,
      LINGO_CRAFT_SQLITE_SHARED: candidate,
      LINGO_CRAFT_SQLITE_TEST_DATA: data
    }
    delete env.ELECTRON_RUN_AS_NODE
    const child = spawn(process.execPath, [app.getAppPath()], {
      env,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe']
    })
    let output = ''
    const state = { child, data, closed: false }
    children.push(state)
    state.exit = new Promise((resolve) =>
      child.once('close', (code) => {
        state.closed = true
        fs.writeFileSync(path.join(data, 'process.log'), output)
        resolve(code)
      })
    )
    state.ready = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`Ownership child timeout: ${output}`)), 8000)
      const finish = (error, status) => {
        clearTimeout(timer)
        error ? reject(error) : resolve(status)
      }
      child.once('error', finish)
      child.once('close', () => finish(new Error(`Ownership child exited: ${output}`)))
      child.stdout.on('data', (chunk) => {
        output += chunk
        const match = output.match(/OWNERSHIP:(acquired|rejected)/)
        if (match) finish(null, match[1])
      })
      child.stderr.on('data', (chunk) => {
        output += chunk
      })
    })
    return state
  }
  const stop = async (state, crash = false) => {
    if (!state.closed) {
      if (crash) state.child.kill('SIGKILL')
      else fs.writeFileSync(path.join(state.data, 'close-request'), '')
    }
    const code = await state.exit
    if (!crash) assert.equal(code, 0)
  }
  const rejected = async (candidate) => {
    const state = start(candidate)
    assert.equal(await state.ready, 'rejected')
    await stop(state)
  }
  try {
    const owner = start(file)
    assert.equal(await owner.ready, 'acquired')
    await rejected(file)
    await rejected(path.relative(process.cwd(), file))
    await rejected(file.toUpperCase())
    const alias = path.join(target, 'directory-alias')
    fs.symlinkSync(target, alias, 'junction')
    try {
      await rejected(path.join(alias, path.basename(file)))
    } finally {
      fs.unlinkSync(alias)
    }
    const hardLinkDir = path.join(target, 'hard-link')
    fs.mkdirSync(hardLinkDir)
    const hardLink = path.join(hardLinkDir, 'alias.sqlite')
    fs.linkSync(file, hardLink)
    try {
      await rejected(hardLink)
    } finally {
      fs.unlinkSync(hardLink)
    }
    report.checks.push('ownership-rejects-same-relative-case-junction-and-hardlink-paths')
    // Reuse the contender's root to prove partially acquired leases were released.
    // Copy a closed backup, never copy the active WAL database.
    const clone = path.join(hardLinkDir, 'independent.sqlite')
    fs.copyFileSync(path.join(target, 'before-migration.sqlite'), clone)
    const independent = start(clone)
    assert.equal(await independent.ready, 'acquired')
    await stop(independent)
    report.checks.push('independent-copy-opens-and-failed-acquisition-releases-partial-locks')
    await stop(owner)
    const restarted = start(file)
    assert.equal(await restarted.ready, 'acquired')
    await stop(restarted, true)
    const recovered = start(file)
    assert.equal(await recovered.ready, 'acquired')
    await stop(recovered)
    report.checks.push('ownership-released-after-normal-exit-and-process-kill')

    const racers = [start(file), start(file)]
    const outcomes = await Promise.all(racers.map((state) => state.ready))
    assert.deepEqual([...outcomes].sort(), ['acquired', 'rejected'])
    // Winner stays alive until both contenders have reported.
    await Promise.all(racers.map((state) => stop(state)))
    report.checks.push('ownership-simultaneous-open-has-exactly-one-winner')
    const { DatabaseSync } = require('node:sqlite')
    const observer = new DatabaseSync(file)
    try {
      assert.equal(
        observer.prepare("SELECT count(*) AS n FROM notes WHERE body='owner acquired'").get().n,
        4
      )
      assert.equal(observer.prepare('PRAGMA integrity_check').get().integrity_check, 'ok')
    } finally {
      observer.close()
    }
    report.checks.push('rejected-instance-never-opens-or-writes-database')
  } finally {
    for (const state of children) if (!state.closed) state.child.kill('SIGKILL')
    await Promise.all(children.map((state) => state.exit))
  }
}

async function probeOpenRevalidation() {
  const { DatabaseSync } = require('node:sqlite')
  // Synthetic format only, not the application's final schema or identity format.
  const applicationId = 0x41565450
  const expectedId = 'probe-library'
  const validate = (db) => {
    if (db.prepare('PRAGMA application_id').get().application_id !== applicationId)
      throw new Error('unrecognized-application')
    const version = db.prepare('PRAGMA user_version').get().user_version
    if (version !== 1) throw new Error('unsupported-format')
    const metadata = db.prepare('SELECT id FROM library_identity').all()
    if (metadata.length !== 1 || metadata[0].id !== expectedId)
      throw new Error('library-identity-changed')
    const columns = db.prepare('PRAGMA table_info(payload)').all()
    if (columns.length !== 1 || columns[0].name !== 'value' || columns[0].type !== 'TEXT')
      throw new Error('unexpected-schema')
  }
  const openAndWrite = async (file, inject) => {
    const canonical = fs.realpathSync.native(file)
    const identity = ownershipKeys(canonical)
    const release = await acquireOwnership(canonical)
    let reader
    let writer
    let transaction = false
    const recheck = () => {
      if (
        fs.realpathSync.native(file) !== canonical ||
        JSON.stringify(ownershipKeys(canonical)) !== JSON.stringify(identity)
      )
        throw new Error('physical-identity-changed')
    }
    try {
      inject('owned')
      recheck()
      reader = new DatabaseSync(canonical, { readOnly: true })
      reader.exec('BEGIN')
      validate(reader)
      reader.exec('COMMIT')
      reader.close()
      reader = undefined
      inject('preflight')
      recheck()
      inject('before-writer')
      const uri = pathToFileURL(canonical)
      uri.searchParams.set('mode', 'rw')
      writer = new DatabaseSync(uri.href)
      writer.exec('BEGIN IMMEDIATE')
      transaction = true
      // Validate on the actual write connection, under its transaction lock.
      recheck()
      validate(writer)
      writer.prepare('INSERT INTO payload VALUES (?)').run('accepted-write')
      writer.exec('COMMIT')
      transaction = false
    } finally {
      try {
        if (transaction) writer.exec('ROLLBACK')
      } finally {
        writer?.close()
        reader?.close()
        await release()
      }
    }
  }
  const cases = [
    ['valid', null, null],
    ['replace-after-ownership', 'owned', 'replace'],
    ['replace-after-preflight', 'preflight', 'replace'],
    ['upgrade-after-preflight', 'preflight', 'version'],
    ['identity-after-preflight', 'preflight', 'identity'],
    ['schema-after-preflight', 'preflight', 'schema'],
    ['missing-after-preflight', 'preflight', 'missing'],
    ['replace-before-writer', 'before-writer', 'replace'],
    ['missing-before-writer', 'before-writer', 'missing']
  ]
  for (const [name, phase, mutation] of cases) {
    const directory = path.join(target, `open-${name}`)
    fs.mkdirSync(directory)
    const file = path.join(
      directory,
      name === 'valid' ? '资料 #50% & copy.sqlite' : 'library.sqlite'
    )
    const fixture = new DatabaseSync(file)
    fixture.exec(`PRAGMA application_id=${applicationId}; PRAGMA user_version=1;
      CREATE TABLE library_identity(id TEXT PRIMARY KEY);
      CREATE TABLE payload(value TEXT);`)
    fixture.prepare('INSERT INTO library_identity VALUES (?)').run(expectedId)
    fixture.close()
    let injected = false
    let protectedBytes
    const inject = (boundary) => {
      if (boundary !== phase) return
      injected = true
      if (mutation === 'replace' || mutation === 'missing') {
        fs.renameSync(file, path.join(directory, 'original.sqlite'))
        if (mutation === 'replace') {
          // Identical logical ID/schema/content, different physical file.
          fs.copyFileSync(path.join(directory, 'original.sqlite'), file)
        }
      } else {
        const external = new DatabaseSync(file)
        try {
          if (mutation === 'version') external.exec('PRAGMA user_version=999')
          if (mutation === 'identity')
            external.exec("UPDATE library_identity SET id='other-library'")
          if (mutation === 'schema')
            external.exec('ALTER TABLE payload RENAME COLUMN value TO other')
        } finally {
          external.close()
        }
      }
      if (fs.existsSync(file)) protectedBytes = fs.readFileSync(file)
    }
    if (name === 'valid') {
      await openAndWrite(file, inject)
      const db = new DatabaseSync(file, { readOnly: true })
      try {
        assert.equal(db.prepare('SELECT value FROM payload').get().value, 'accepted-write')
      } finally {
        db.close()
      }
    } else {
      const error =
        mutation === 'replace'
          ? /physical-identity-changed/
          : mutation === 'missing'
            ? phase === 'before-writer'
              ? /unable to open database|cannot open/i
              : /ENOENT/
            : mutation === 'version'
              ? /unsupported-format/
              : mutation === 'identity'
                ? /library-identity-changed/
                : /unexpected-schema/
      await assert.rejects(() => openAndWrite(file, inject), error)
      assert.equal(injected, true)
      if (mutation === 'missing') assert.equal(fs.existsSync(file), false)
      else assert.deepEqual(fs.readFileSync(file), protectedBytes)
      // A rejected open must release ownership, including the old file identity.
      const retained =
        mutation === 'replace' || mutation === 'missing'
          ? path.join(directory, 'original.sqlite')
          : file
      const release = await acquireOwnership(retained)
      await release()
    }
    report.checks.push(`guarded-open-${name}`)
  }
}

async function probePathOpeningBoundary() {
  const { DatabaseSync } = require('node:sqlite')
  const root = path.join(target, 'path-opening')
  fs.mkdirSync(root)
  const existingUri = (file) => {
    const uri = pathToFileURL(file)
    uri.searchParams.set('mode', 'rw')
    return uri.href
  }
  const fixture = (directory, origin) => {
    fs.mkdirSync(directory)
    const file = path.join(directory, '资料 #50% & copy.sqlite')
    const db = new DatabaseSync(file)
    db.exec('CREATE TABLE identity(id TEXT); CREATE TABLE payload(origin TEXT)')
    db.prepare('INSERT INTO identity VALUES (?)').run('same-logical-library')
    db.prepare('INSERT INTO payload VALUES (?)').run(origin)
    db.close()
    return file
  }
  const sameDirectoryMove = (from, to) => {
    assert.equal(path.dirname(path.resolve(from)), path.dirname(path.resolve(to)))
    assert.ok(path.relative(root, path.resolve(from)).split(path.sep)[0] !== '..')
    fs.renameSync(from, to)
  }
  report.pathOpening = {}
  const missing = path.join(root, 'missing.sqlite')
  const before = fs.readdirSync(root)
  assert.throws(
    () => new DatabaseSync(existingUri(missing)),
    /unable to open database|cannot open/i
  )
  assert.equal(fs.existsSync(missing), false)
  assert.deepEqual(fs.readdirSync(root), before, 'existing-only open must not leave sidecars')
  const ordinary = path.join(root, 'default-create.sqlite')
  const created = new DatabaseSync(ordinary)
  created.close()
  assert.equal(fs.existsSync(ordinary), true)
  assert.equal(fs.statSync(ordinary).size, 0)
  report.checks.push('existing-only-uri-rejects-missing-without-creating-files')

  const handleFile = fixture(path.join(root, 'node-handle'), 'node-handle')
  const originalBytes = fs.readFileSync(handleFile)
  const movedFile = path.join(path.dirname(handleFile), 'moved.sqlite')
  const handle = fs.openSync(handleFile, 'r')
  try {
    sameDirectoryMove(handleFile, movedFile)
    assert.equal(fs.existsSync(handleFile), false)
    assert.equal(
      fs.fstatSync(handle, { bigint: true }).ino,
      fs.statSync(movedFile, { bigint: true }).ino
    )
    assert.deepEqual(fs.readFileSync(handle), originalBytes)
    report.pathOpening.nodeReadHandlePreventsRename = false
  } finally {
    fs.closeSync(handle)
    if (fs.existsSync(movedFile)) sameDirectoryMove(movedFile, handleFile)
  }
  report.checks.push('ordinary-node-read-handle-does-not-pin-windows-path')

  // Record actual OS sharing behavior. Do not turn an observed blocked rename
  // into a universal guarantee about every ancestor/reparse point/filesystem.
  for (const kind of ['file', 'parent']) {
    const directory = path.join(root, `sqlite-handle-${kind}`)
    const file = fixture(directory, kind)
    const from = kind === 'file' ? file : directory
    const to = kind === 'file' ? path.join(directory, 'moved.sqlite') : `${directory}-moved`
    const db = new DatabaseSync(existingUri(file))
    let moved = false
    let denied
    try {
      assert.equal(fs.realpathSync.native(db.location()), fs.realpathSync.native(file))
      try {
        sameDirectoryMove(from, to)
        moved = true
      } catch (error) {
        if (!['EPERM', 'EACCES', 'EBUSY'].includes(error.code)) throw error
        denied = error.code
      }
      assert.equal(db.prepare('SELECT origin FROM payload').get().origin, kind)
      report.pathOpening[`${kind}RenameWhileSqliteOpen`] = { allowed: moved, denied }
    } finally {
      db.close()
      if (moved) sameDirectoryMove(to, from)
    }
    const reopened = new DatabaseSync(existingUri(file))
    try {
      assert.equal(reopened.prepare('PRAGMA integrity_check').get().integrity_check, 'ok')
    } finally {
      reopened.close()
    }
  }
  report.checks.push('sqlite-handle-file-and-parent-rename-behavior-observed')

  const a = fixture(path.join(root, 'selected-a'), 'A')
  const b = fixture(path.join(root, 'other-b'), 'B')
  const alias = path.join(root, 'selected-alias')
  const retarget = (directory) => {
    assert.equal(path.dirname(path.resolve(alias)), path.resolve(root))
    if (fs.existsSync(alias)) {
      assert.equal(fs.lstatSync(alias).isSymbolicLink(), true)
      fs.rmdirSync(alias) // Remove only the test-owned junction, never recurse into its target.
    }
    fs.symlinkSync(directory, alias, 'junction')
  }
  retarget(path.dirname(a))
  const requested = path.join(alias, path.basename(a))
  const selected = fs.realpathSync.native(requested)
  const identity = ownershipKeys(requested)
  const aBytes = fs.readFileSync(a)
  const bBytes = fs.readFileSync(b)
  retarget(path.dirname(b))
  const redirected = new DatabaseSync(existingUri(requested))
  try {
    // Restore the requested path after open: stat sees A again, connection holds B.
    retarget(path.dirname(a))
    assert.deepEqual(ownershipKeys(requested), identity)
    assert.equal(redirected.prepare('SELECT id FROM identity').get().id, 'same-logical-library')
    assert.equal(redirected.prepare('SELECT origin FROM payload').get().origin, 'B')
    report.pathOpening.aliasAbaDefeatsPathRecheck = true
  } finally {
    redirected.close()
  }
  assert.deepEqual(fs.readFileSync(a), aBytes)
  assert.deepEqual(fs.readFileSync(b), bBytes)
  report.checks.push('junction-aba-path-recheck-does-not-identify-open-connection')

  retarget(path.dirname(b))
  const pinnedPath = new DatabaseSync(existingUri(selected))
  try {
    retarget(path.dirname(a))
    assert.deepEqual(ownershipKeys(requested), identity)
    assert.equal(pinnedPath.prepare('SELECT origin FROM payload').get().origin, 'A')
    assert.equal(fs.realpathSync.native(pinnedPath.location()), selected)
    pinnedPath.exec('BEGIN IMMEDIATE')
    pinnedPath.prepare('INSERT INTO payload VALUES (?)').run('accepted-on-A')
    pinnedPath.exec('COMMIT')
  } finally {
    pinnedPath.close()
  }
  assert.deepEqual(fs.readFileSync(b), bBytes)
  const verify = new DatabaseSync(existingUri(a))
  try {
    assert.deepEqual(
      verify
        .prepare('SELECT origin FROM payload')
        .all()
        .map((row) => row.origin),
      ['A', 'accepted-on-A']
    )
  } finally {
    verify.close()
  }
  report.pathOpening.canonicalOpenAvoidsAliasRedirection = true
  report.checks.push('canonical-existing-only-open-keeps-selected-library-through-junction-aba')
}

async function probeExecutorLifecycle(file) {
  const { DatabaseSync } = require('node:sqlite')
  const source = `
    const { parentPort, workerData } = require('node:worker_threads');
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(workerData.file);
    db.exec('PRAGMA foreign_keys=ON');
    const cancel = new Int32Array(workerData.cancel);
    let active = false;
    let id;
    let batch = 0;
    function step() {
      if (Atomics.load(cancel, 0)) {
        db.exec('ROLLBACK'); active = false;
        parentPort.postMessage('cancelled'); return;
      }
      for (let i=0; i<100; i++) {
        const key = id + '-' + (batch * 100 + i);
        db.prepare('INSERT INTO notes VALUES (?, ?, 1)').run(key, id);
        db.prepare('INSERT INTO outbox VALUES (?, ?)').run(key, key);
      }
      batch++;
      if (batch === 1) parentPort.postMessage('writing');
      if (batch < 1000) setImmediate(step);
      else { db.exec('COMMIT'); active=false; parentPort.postMessage('committed'); }
    }
    parentPort.on('message', (message) => {
      if (message.kind === 'close') {
        if (active) db.exec('ROLLBACK');
        db.close(); parentPort.close(); return;
      }
      if (message.kind === 'commit') {
        db.exec('BEGIN IMMEDIATE');
        db.prepare('INSERT INTO notes VALUES (?, ?, 1)').run(message.id, message.id);
        db.prepare('INSERT INTO outbox VALUES (?, ?)').run(message.id, message.id);
        db.exec('COMMIT'); parentPort.postMessage('committed'); return;
      }
      id = message.id;
      db.exec('BEGIN IMMEDIATE'); active=true;
      if (message.kind === 'hold') {
        db.prepare('INSERT INTO notes VALUES (?, ?, 1)').run(id, id);
        db.prepare('INSERT INTO outbox VALUES (?, ?)').run(id, id);
        parentPort.postMessage('held');
      } else step();
    });
    parentPort.postMessage('ready');
  `
  const launch = () => {
    const cancel = new SharedArrayBuffer(4)
    const worker = new Worker(source, { eval: true, workerData: { file, cancel } })
    const messages = []
    let failure
    let exited = false
    worker.on('message', (message) => messages.push(message))
    worker.on('error', (error) => {
      failure = error
    })
    const exit = new Promise((resolve) =>
      worker.once('exit', (code) => {
        exited = true
        resolve(code)
      })
    )
    const wait = async (expected) => {
      const deadline = Date.now() + 5000
      while (!messages.includes(expected)) {
        if (failure) throw failure
        if (exited) throw new Error('Executor exited before ' + expected)
        if (Date.now() > deadline) throw new Error('Executor timed out: ' + expected)
        await new Promise((resolve) => setTimeout(resolve, 5))
      }
    }
    return { worker, cancel: new Int32Array(cancel), wait, exit }
  }
  const verify = (id, expected) => {
    const db = new DatabaseSync(file)
    try {
      assert.equal(db.prepare('SELECT count(*) AS n FROM notes WHERE body=?').get(id).n, expected)
      assert.equal(
        db.prepare('SELECT count(*) AS n FROM outbox WHERE id=? OR id LIKE ?').get(id, id + '-%').n,
        expected
      )
      assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok')
      db.exec('BEGIN IMMEDIATE; ROLLBACK')
    } finally {
      db.close()
    }
  }
  for (const mode of ['cancel', 'terminate', 'close', 'commit']) {
    // The host keeps its lease until the database Worker has actually exited.
    const release = await acquireOwnership(file)
    const executor = launch()
    const id = `executor-${mode}`
    try {
      await executor.wait('ready')
      executor.worker.postMessage({
        kind: mode === 'cancel' ? 'chunks' : mode === 'commit' ? 'commit' : 'hold',
        id
      })
      await executor.wait(mode === 'cancel' ? 'writing' : mode === 'commit' ? 'committed' : 'held')
      if (mode === 'cancel' || mode === 'commit') Atomics.store(executor.cancel, 0, 1)
      if (mode === 'cancel') await executor.wait('cancelled')
      if (mode === 'terminate') await executor.worker.terminate()
      else {
        executor.worker.postMessage({ kind: 'close' })
        const code = await Promise.race([
          executor.exit,
          new Promise((_, reject) => {
            const timer = setTimeout(() => reject(new Error('Executor close timeout')), 5000)
            executor.exit.finally(() => clearTimeout(timer))
          })
        ])
        assert.equal(code, 0)
      }
    } finally {
      await executor.worker.terminate()
      await release()
    }
    verify(id, mode === 'commit' ? 1 : 0)
    // A fresh Worker (not just a main-thread connection) must reopen and close.
    const restarted = launch()
    try {
      await restarted.wait('ready')
      restarted.worker.postMessage({ kind: 'close' })
      await restarted.exit
    } finally {
      await restarted.worker.terminate()
    }
    report.checks.push(`executor-${mode}-recovery-and-worker-restart`)
  }
}

async function probeBackupLifecycle() {
  const { DatabaseSync, backup } = require('node:sqlite')
  const directory = path.join(target, 'backup-lifecycle')
  fs.mkdirSync(directory)
  const file = path.join(directory, 'live.sqlite')
  const db = new DatabaseSync(file)
  db.exec(`PRAGMA journal_mode=WAL;
    CREATE TABLE revisions(value INTEGER);
    INSERT INTO revisions VALUES(0);
    CREATE TABLE padding(data BLOB);
    INSERT INTO padding VALUES(zeroblob(2097152));`)
  // Deterministic pressure: another thread commits between every backup step.
  const shared = new SharedArrayBuffer(12)
  const control = new Int32Array(shared)
  const writer = new Worker(
    `
    const { parentPort, workerData } = require('node:worker_threads');
    const { DatabaseSync } = require('node:sqlite');
    const state = new Int32Array(workerData.shared);
    const db = new DatabaseSync(workerData.file);
    parentPort.postMessage('ready');
    while (true) {
      const request = Atomics.load(state, 0);
      if (request === -1) break;
      if (request === Atomics.load(state, 1)) { Atomics.wait(state, 0, request, 100); continue; }
      db.prepare('UPDATE revisions SET value=?').run(request);
      Atomics.store(state, 1, request); Atomics.notify(state, 1);
    }
    db.close();
  `,
    { eval: true, workerData: { file, shared } }
  )
  let workerFailure
  writer.on('error', (error) => {
    workerFailure = error
  })
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Backup writer ready timeout')), 5000)
      writer.once('message', () => {
        clearTimeout(timer)
        resolve()
      })
      writer.once('error', (error) => {
        clearTimeout(timer)
        reject(error)
      })
    })
    for (const mode of ['cancel', 'timeout']) {
      const temporary = path.join(directory, `${mode}.partial.sqlite`)
      const controller = new AbortController()
      const started = performance.now()
      let steps = 0
      const expected = new Error(`backup-${mode}`)
      await assert.rejects(
        () =>
          backup(db, temporary, {
            rate: 1,
            progress: ({ remainingPages }) => {
              assert.ok(remainingPages > 0, 'pressure should prevent completion')
              if (workerFailure) throw workerFailure
              const request = Atomics.add(control, 0, 1) + 1
              Atomics.notify(control, 0)
              const deadline = Date.now() + 2000
              while (Atomics.load(control, 1) !== request) {
                if (Date.now() > deadline) throw new Error('Backup writer commit timeout')
                Atomics.wait(control, 1, Atomics.load(control, 1), 50)
              }
              steps++
              if (mode === 'cancel' && steps === 5) controller.abort()
              if (
                controller.signal.aborted ||
                (mode === 'timeout' && performance.now() - started >= 50)
              )
                throw expected
            }
          }),
        (error) => error === expected
      )
      assert.ok(steps >= 2)
      // Await rejection before moving partial output; never present it as a backup.
      fs.renameSync(temporary, path.join(directory, `${mode}.rejected.sqlite`))
      const retry = path.join(directory, `${mode}.retry.sqlite`)
      await backup(db, retry)
      const restored = new DatabaseSync(retry, { readOnly: true })
      try {
        assert.equal(restored.prepare('PRAGMA integrity_check').get().integrity_check, 'ok')
        assert.equal(
          restored.prepare('SELECT value FROM revisions').get().value,
          Atomics.load(control, 1)
        )
      } finally {
        restored.close()
      }
      report[mode + 'Backup'] = { steps, elapsedMs: performance.now() - started }
      report.checks.push(`backup-${mode}-under-worker-writes-and-retry`)
    }
  } finally {
    Atomics.store(control, 0, -1)
    Atomics.notify(control, 0)
    await writer.terminate()
    db.close()
  }

  const assets = path.join(directory, 'assets')
  fs.mkdirSync(assets)
  const hash = (bytes) => createHash('sha256').update(bytes).digest('hex')
  const oldBytes = Buffer.from('合成附件：旧版本')
  const newBytes = Buffer.from('合成附件：新版本')
  const oldName = hash(oldBytes)
  const newName = hash(newBytes)
  fs.writeFileSync(path.join(assets, oldName), oldBytes)
  const source = new DatabaseSync(path.join(directory, 'assets.sqlite'))
  const snapshot = path.join(directory, 'asset-snapshot.sqlite')
  try {
    source.exec('CREATE TABLE assets(id TEXT PRIMARY KEY, revision INTEGER, digest TEXT)')
    source.prepare('INSERT INTO assets VALUES (?, ?, ?)').run('asset-1', 1, oldName)
    await backup(source, snapshot)
    // Immutable old revision retained while the live library advances.
    fs.writeFileSync(path.join(assets, newName), newBytes)
    source.prepare('UPDATE assets SET revision=2, digest=?').run(newName)
  } finally {
    source.close()
  }
  for (const mode of ['complete', 'missing', 'corrupt']) {
    const stage = path.join(directory, `restore-${mode}`)
    fs.mkdirSync(stage)
    fs.copyFileSync(snapshot, path.join(stage, 'library.sqlite'))
    const restored = new DatabaseSync(path.join(stage, 'library.sqlite'), { readOnly: true })
    try {
      const manifest = restored.prepare('SELECT * FROM assets').all()
      assert.equal(manifest[0].revision, 1)
      assert.equal(manifest[0].digest, oldName)
      for (const asset of manifest) {
        assert.match(asset.digest, /^[a-f0-9]{64}$/)
        fs.copyFileSync(path.join(assets, asset.digest), path.join(stage, asset.digest))
      }
      if (mode === 'missing') fs.unlinkSync(path.join(stage, oldName))
      if (mode === 'corrupt') fs.writeFileSync(path.join(stage, oldName), newBytes)
      const validateAndComplete = () => {
        assert.equal(restored.prepare('PRAGMA integrity_check').get().integrity_check, 'ok')
        for (const asset of manifest) {
          if (hash(fs.readFileSync(path.join(stage, asset.digest))) !== asset.digest)
            throw new Error('attachment-digest-mismatch')
        }
        fs.writeFileSync(
          path.join(stage, 'complete.json'),
          JSON.stringify({ assets: manifest.length })
        )
      }
      if (mode === 'complete') {
        validateAndComplete()
        assert.deepEqual(fs.readFileSync(path.join(stage, oldName)), oldBytes)
        assert.equal(fs.existsSync(path.join(stage, newName)), false)
      } else {
        assert.throws(
          validateAndComplete,
          mode === 'missing' ? /ENOENT/ : /attachment-digest-mismatch/
        )
        assert.equal(fs.existsSync(path.join(stage, 'complete.json')), false)
      }
      report.checks.push(`database-attachment-snapshot-${mode}`)
    } finally {
      restored.close()
    }
  }
}

const digestBytes = (bytes) => createHash('sha256').update(bytes).digest('hex')

function inspectBackup(directory) {
  const { DatabaseSync } = require('node:sqlite')
  const db = new DatabaseSync(path.join(directory, 'library.sqlite'), { readOnly: true })
  try {
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok')
    const rows = db.prepare('SELECT digest FROM assets ORDER BY digest').all()
    assert.equal(rows.length, 1)
    for (const { digest } of rows) {
      assert.match(digest, /^[a-f0-9]{64}$/)
      assert.equal(digestBytes(fs.readFileSync(path.join(directory, digest))), digest)
    }
    return rows.map(({ digest }) => ({ digest }))
  } finally {
    db.close()
  }
}

async function interruptedBackupChild() {
  const { DatabaseSync, backup } = require('node:sqlite')
  const root = process.env.LINGO_CRAFT_SQLITE_SHARED
  const phase = process.env.LINGO_CRAFT_BACKUP_PHASE
  const source = new DatabaseSync(path.join(root, 'live.sqlite'))
  const stage = path.join(root, 'backup.partial')
  fs.mkdirSync(stage)
  // The synthetic host serializes snapshot capture and pin registration.
  source.exec("BEGIN IMMEDIATE; INSERT INTO pins SELECT 'job-1', digest FROM assets; COMMIT")
  await backup(source, path.join(stage, 'library.sqlite'))
  const { digest } = source.prepare('SELECT digest FROM assets').get()
  const bytes = fs.readFileSync(path.join(root, digest))
  fs.writeFileSync(
    path.join(stage, digest),
    phase === 'during-copy' ? bytes.subarray(0, 100) : bytes
  )
  if (phase === 'after-publish') {
    const manifest = inspectBackup(stage)
    fs.writeFileSync(path.join(stage, 'complete.json'), JSON.stringify(manifest))
    await publishBackupStage(root)
  }
  source.close()
  process.stdout.write('BACKUP_CHECKPOINT\n')
  // Parent kills only this test-owned process after the exact checkpoint.
  await new Promise(() => {})
}

async function publishBackupStage(root, rename = fs.promises.rename.bind(fs.promises)) {
  const stage = path.join(root, 'backup.partial')
  const complete = path.join(root, 'backup.complete')
  for (const directory of [stage, complete])
    assert.equal(path.dirname(path.resolve(directory)), path.resolve(root))
  // A denied Windows rename can be transient; do not retry unrelated errors,
  // overwrite a completed directory, or release retention on exhausted retries.
  for (let attempt = 0; ; attempt++) {
    try {
      await rename(stage, complete)
      return
    } catch (error) {
      if (
        !['EPERM', 'EBUSY'].includes(error.code) ||
        attempt === 3 ||
        fs.existsSync(complete) ||
        !fs.existsSync(stage)
      )
        throw error
      await new Promise((resolve) => setTimeout(resolve, 25 * 2 ** attempt))
    }
  }
}

async function recoverInterruptedBackup(root, injectCopyFailure = false, rename) {
  const { DatabaseSync } = require('node:sqlite')
  const stage = path.join(root, 'backup.partial')
  const complete = path.join(root, 'backup.complete')
  const live = new DatabaseSync(path.join(root, 'live.sqlite'))
  try {
    if (!fs.existsSync(complete)) {
      const snapshot = new DatabaseSync(path.join(stage, 'library.sqlite'), { readOnly: true })
      let manifest
      try {
        manifest = snapshot.prepare('SELECT digest FROM assets').all()
      } finally {
        snapshot.close()
      }
      for (const { digest } of manifest) {
        assert.match(digest, /^[a-f0-9]{64}$/)
        assert.equal(
          live
            .prepare('SELECT count(*) AS n FROM pins WHERE job=? AND digest=?')
            .get('job-1', digest).n,
          1
        )
        const source = fs.readFileSync(path.join(root, digest))
        assert.equal(digestBytes(source), digest)
        if (injectCopyFailure) {
          const error = new Error('injected-copy-no-space')
          error.code = 'ENOSPC'
          throw error
        }
        fs.writeFileSync(path.join(stage, digest), source)
      }
      const verified = inspectBackup(stage)
      fs.writeFileSync(path.join(stage, 'complete.json'), JSON.stringify(verified))
      await publishBackupStage(root, rename)
    }
    // A marker alone is never sufficient, including on a recovery retry.
    const verified = inspectBackup(complete)
    assert.deepEqual(
      JSON.parse(fs.readFileSync(path.join(complete, 'complete.json'), 'utf8')),
      verified
    )
    live.prepare('DELETE FROM pins WHERE job=?').run('job-1')
  } finally {
    live.close()
  }
}

async function probeBackupInterruption() {
  const { DatabaseSync } = require('node:sqlite')
  for (const phase of ['during-copy', 'before-publish', 'after-publish']) {
    const root = path.join(target, `backup-crash-${phase}`)
    const childData = path.join(root, 'child')
    fs.mkdirSync(childData, { recursive: true })
    const bytes = Buffer.alloc(1024 * 1024, 42)
    const digest = digestBytes(bytes)
    const newer = digestBytes(Buffer.from('new revision'))
    fs.writeFileSync(path.join(root, digest), bytes)
    fs.writeFileSync(path.join(root, newer), 'new revision')
    const live = new DatabaseSync(path.join(root, 'live.sqlite'))
    live.exec(
      'CREATE TABLE assets(digest TEXT PRIMARY KEY); CREATE TABLE pins(job TEXT, digest TEXT, PRIMARY KEY(job,digest))'
    )
    live.prepare('INSERT INTO assets VALUES (?)').run(digest)
    const env = {
      ...process.env,
      LINGO_CRAFT_SQLITE_ROLE: 'backup-interruption',
      LINGO_CRAFT_SQLITE_SHARED: root,
      LINGO_CRAFT_SQLITE_TEST_DATA: childData,
      LINGO_CRAFT_BACKUP_PHASE: phase
    }
    delete env.ELECTRON_RUN_AS_NODE
    const child = spawn(process.execPath, [app.getAppPath()], {
      env,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    })
    let output = ''
    let closed = false
    const exit = new Promise((resolve) =>
      child.once('close', () => {
        closed = true
        resolve()
      })
    )
    try {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error('Backup checkpoint timeout: ' + output)),
          5000
        )
        const finish = (error) => {
          clearTimeout(timer)
          error ? reject(error) : resolve()
        }
        child.once('error', finish)
        child.once('close', (code) => finish(new Error(`Backup child exited ${code}: ${output}`)))
        child.stdout.on('data', (chunk) => {
          output += chunk
          if (output.includes('BACKUP_CHECKPOINT')) finish()
        })
        child.stderr.on('data', (chunk) => {
          output += chunk
        })
      })
      child.kill('SIGKILL')
      await exit
      // Live data advances; a separate cleanup connection must honor the durable pin.
      live.prepare('UPDATE assets SET digest=?').run(newer)
      const collect = () => {
        const gc = new DatabaseSync(path.join(root, 'live.sqlite'))
        try {
          gc.exec('BEGIN IMMEDIATE')
          const n = gc
            .prepare(
              'SELECT (SELECT count(*) FROM assets WHERE digest=?) + (SELECT count(*) FROM pins WHERE digest=?) AS n'
            )
            .get(digest, digest).n
          if (n === 0) fs.unlinkSync(path.join(root, digest))
          gc.exec('COMMIT')
          return n === 0
        } finally {
          gc.close()
        }
      }
      assert.equal(collect(), false)
      assert.equal(fs.existsSync(path.join(root, digest)), true)
      if (phase === 'during-copy') {
        await assert.rejects(() => recoverInterruptedBackup(root, true), /injected-copy-no-space/)
        assert.equal(fs.existsSync(path.join(root, 'backup.complete')), false)
        assert.equal(collect(), false)
        report.checks.push('backup-injected-copy-failure-retains-pin-and-retries')
      }
      if (phase !== 'after-publish')
        assert.equal(fs.existsSync(path.join(root, 'backup.complete')), false)
      if (phase === 'before-publish') {
        let attempts = 0
        await assert.rejects(
          () =>
            recoverInterruptedBackup(root, false, async () => {
              attempts++
              const error = new Error('injected-publish-denied')
              error.code = 'EPERM'
              throw error
            }),
          /injected-publish-denied/
        )
        assert.equal(attempts, 4)
        assert.equal(fs.existsSync(path.join(root, 'backup.partial')), true)
        assert.equal(fs.existsSync(path.join(root, 'backup.complete')), false)
        assert.equal(live.prepare('SELECT count(*) AS n FROM pins').get().n, 1)
        assert.equal(collect(), false)
        report.checks.push('backup-publish-denied-bounded-retry-retains-pins')
      }
      await recoverInterruptedBackup(root)
      await recoverInterruptedBackup(root)
      assert.equal(live.prepare('SELECT count(*) AS n FROM pins').get().n, 0)
      assert.equal(collect(), true)
      await recoverInterruptedBackup(root)
      const completed = path.join(root, 'backup.complete')
      assert.deepEqual(fs.readFileSync(path.join(completed, digest)), bytes)
      inspectBackup(completed)
      if (phase === 'after-publish') {
        fs.writeFileSync(path.join(completed, digest), 'corrupt')
        await assert.rejects(() => recoverInterruptedBackup(root))
        report.checks.push('published-backup-marker-does-not-bypass-content-validation')
      }
      report.checks.push(`backup-kill-${phase}-pin-aware-recovery`)
    } finally {
      live.close()
      if (!closed) child.kill('SIGKILL')
      await exit
      fs.writeFileSync(path.join(childData, 'process.log'), output)
    }
  }
}

// Candidate pin/GC protocol only: independent connections, controlled interleavings.
async function probePinCleanupAndCancellation() {
  const { DatabaseSync } = require('node:sqlite')
  const root = path.join(target, 'pin-cleanup-cancel')
  fs.mkdirSync(root)
  const file = path.join(root, 'live.sqlite')
  const bytes = Buffer.alloc(256 * 1024, 37)
  const digest = digestBytes(bytes)
  const orphan = digestBytes(Buffer.from('unreferenced candidate'))
  const newer = digestBytes(Buffer.from('active replacement'))
  for (const [name, contents] of [
    [digest, bytes],
    [orphan, Buffer.from('unreferenced candidate')],
    [newer, Buffer.from('active replacement')]
  ])
    fs.writeFileSync(path.join(root, name), contents)
  const db = new DatabaseSync(file)
  db.exec(`
    PRAGMA journal_mode=WAL;
    CREATE TABLE blobs(digest TEXT PRIMARY KEY, state TEXT NOT NULL);
    CREATE TABLE assets(digest TEXT PRIMARY KEY);
    CREATE TABLE jobs(id TEXT PRIMARY KEY, token TEXT NOT NULL, state TEXT NOT NULL);
    CREATE TABLE pins(job TEXT, digest TEXT, PRIMARY KEY(job,digest));
  `)
  for (const name of [digest, orphan, newer])
    db.prepare("INSERT INTO blobs VALUES (?, 'ready')").run(name)
  db.prepare('INSERT INTO assets VALUES (?)').run(digest)

  function participant(data) {
    const worker = new Worker(
      `
      const { parentPort, workerData: data } = require('node:worker_threads');
      const { DatabaseSync } = require('node:sqlite');
      const fs = require('node:fs');
      const path = require('node:path');
      const db = data.mode === 'gc' ? new DatabaseSync(data.file) : null;
      let transaction = false, input, output, position = 0, held;
      const references = (digest) => db.prepare(
        'SELECT (SELECT count(*) FROM assets WHERE digest=?) + (SELECT count(*) FROM pins WHERE digest=?) AS n'
      ).get(digest, digest).n;
      const remove = (digest) => {
        fs.unlinkSync(path.join(data.root, digest));
        db.prepare("DELETE FROM blobs WHERE digest=? AND state='deleting'").run(digest);
      };
      parentPort.on('message', ({ id, action, digest }) => {
        try {
          let result;
          if (action === 'hold' || action === 'collect') {
            db.exec('BEGIN IMMEDIATE'); transaction = true;
            held = { digest, references: references(digest) };
            if (action === 'hold') result = held;
            else {
              if (held.references === 0)
                db.prepare("UPDATE blobs SET state='deleting' WHERE digest=?").run(digest);
              db.exec('COMMIT'); transaction = false;
              if (held.references === 0) remove(digest);
              result = { removed: held.references === 0 };
            }
          } else if (action === 'claim') {
            if (!transaction || held.references !== 0) throw new Error('invalid-cleanup-claim');
            db.prepare("UPDATE blobs SET state='deleting' WHERE digest=?").run(held.digest);
            db.exec('COMMIT'); transaction = false;
          } else if (action === 'finish') {
            remove(held.digest);
          } else if (action === 'step') {
            if (input === undefined) {
              input = fs.openSync(data.source, 'r');
              output = fs.openSync(data.destination, 'wx');
            }
            const buffer = Buffer.alloc(64 * 1024);
            const count = fs.readSync(input, buffer, 0, buffer.length, position);
            let written = 0;
            while (written < count)
              written += fs.writeSync(output, buffer, written, count-written, position+written);
            position += count; result = { copied: position };
          } else if (action === 'close') {
            if (transaction) db.exec('ROLLBACK');
            db?.close();
            if (input !== undefined) fs.closeSync(input);
            if (output !== undefined) fs.closeSync(output);
          } else throw new Error('unknown-test-action');
          parentPort.postMessage({ id, result });
          if (action === 'close') parentPort.close();
        } catch (error) {
          if (transaction) { db.exec('ROLLBACK'); transaction = false; }
          parentPort.postMessage({ id, error: error.stack });
        }
      });
    `,
      { eval: true, workerData: { file, root, ...data } }
    )
    const pending = new Map()
    let sequence = 0
    let stopped = false
    let failed
    const rejectPending = (error) => {
      failed = error
      for (const { reject, timer } of pending.values()) {
        clearTimeout(timer)
        reject(error)
      }
      pending.clear()
    }
    worker.on('error', rejectPending)
    worker.on('message', ({ id, result, error }) => {
      const request = pending.get(id)
      if (!request) return
      pending.delete(id)
      clearTimeout(request.timer)
      error ? request.reject(new Error(error)) : request.resolve(result)
    })
    const exit = new Promise((resolve) =>
      worker.once('exit', (code) => {
        stopped = true
        rejectPending(new Error(`Participant exited: ${code}`))
        resolve(code)
      })
    )
    return {
      get stopped() {
        return stopped
      },
      request(action, digest) {
        if (failed) return Promise.reject(failed)
        return new Promise((resolve, reject) => {
          const id = ++sequence
          const timer = setTimeout(() => {
            pending.delete(id)
            reject(new Error(`Participant timed out: ${action}`))
          }, 5000)
          pending.set(id, { resolve, reject, timer })
          worker.postMessage({ id, action, digest })
        })
      },
      async close() {
        await this.request('close')
        assert.equal(await exit, 0)
      },
      async terminate() {
        await worker.terminate()
        await exit
      }
    }
  }

  // Registration and GC claims share the SQLite write transaction. A stale
  // candidate cannot be re-pinned after deletion has been claimed, even before unlink.
  function register(id, token, candidates) {
    db.exec('BEGIN IMMEDIATE')
    try {
      db.prepare("INSERT INTO jobs VALUES (?, ?, 'active')").run(id, token)
      for (const name of candidates) {
        if (db.prepare('SELECT state FROM blobs WHERE digest=?').get(name)?.state !== 'ready')
          throw new Error('attachment-not-ready')
        assert.equal(digestBytes(fs.readFileSync(path.join(root, name))), name)
        db.prepare('INSERT INTO pins VALUES (?, ?)').run(id, name)
      }
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }
  const pinCount = (id) => db.prepare('SELECT count(*) AS n FROM pins WHERE job=?').get(id).n
  const state = (id) => db.prepare('SELECT state FROM jobs WHERE id=?').get(id).state
  const gc = participant({ mode: 'gc' })
  let copy
  try {
    // GC's candidate list predates registration; it must re-check inside the transaction.
    register('job-a', 'attempt-a', [digest])
    db.prepare('UPDATE assets SET digest=?').run(newer)
    assert.deepEqual(await gc.request('collect', digest), { removed: false })
    assert.equal(digestBytes(fs.readFileSync(path.join(root, digest))), digest)
    // Active references independently prevent cleanup even without a pin.
    assert.deepEqual(await gc.request('collect', newer), { removed: false })
    report.checks.push('pin-before-cleanup-rechecks-pins-and-live-references')

    assert.equal((await gc.request('hold', orphan)).references, 0)
    // Actual separate-connection write contention, not only a mocked ordering.
    assert.throws(() => register('blocked', 'blocked-token', [digest, orphan]), /locked|busy/i)
    await gc.request('claim')
    assert.equal(fs.existsSync(path.join(root, orphan)), true)
    assert.throws(() => register('stale', 'stale-token', [digest, orphan]), /attachment-not-ready/)
    assert.equal(pinCount('stale'), 0)
    assert.equal(
      db.prepare("SELECT count(*) AS n FROM jobs WHERE id IN ('blocked','stale')").get().n,
      0
    )
    await gc.request('finish')
    assert.equal(fs.existsSync(path.join(root, orphan)), false)
    assert.throws(() => register('missing', 'missing-token', [orphan]), /attachment-not-ready/)
    assert.equal(pinCount('missing'), 0)
    assert.equal(pinCount('job-a'), 1)
    report.checks.push('cleanup-before-pin-rejects-deleting-and-missing-assets-atomically')

    // A second backup keeps its own retention independently of job-a cancellation.
    register('job-b', 'attempt-b', [digest])
    const stage = path.join(root, 'job-a.partial')
    fs.mkdirSync(stage)
    copy = participant({
      mode: 'copy',
      source: path.join(root, digest),
      destination: path.join(stage, digest)
    })
    assert.deepEqual(await copy.request('step'), { copied: 64 * 1024 })
    assert.equal(fs.statSync(path.join(stage, digest)).size, 64 * 1024)
    assert.equal(copy.stopped, false)

    const requestCancel = (id, token) => {
      const row = db.prepare('SELECT token, state FROM jobs WHERE id=?').get(id)
      if (!row || row.token !== token) throw new Error('stale-job-attempt')
      if (row.state === 'active')
        db.prepare("UPDATE jobs SET state='cancelling' WHERE id=? AND token=?").run(id, token)
    }
    const finishCancel = (id, token, writerStopped, directory, injectFailure = false) => {
      db.exec('BEGIN IMMEDIATE')
      try {
        const row = db.prepare('SELECT token, state FROM jobs WHERE id=?').get(id)
        if (!row || row.token !== token) throw new Error('stale-job-attempt')
        if (row.state === 'cancelled') {
          db.exec('COMMIT')
          return
        }
        if (row.state !== 'cancelling' || !writerStopped) throw new Error('copy-not-stopped')
        if (injectFailure) throw new Error('injected-staging-cleanup-failure')
        // Only a test-owned, explicitly checked path may be removed recursively.
        assert.equal(path.dirname(path.resolve(directory)), path.resolve(root))
        assert.equal(path.basename(directory), `${id}.partial`)
        fs.rmSync(directory, { recursive: true, force: true })
        db.prepare('DELETE FROM pins WHERE job=?').run(id)
        db.prepare("UPDATE jobs SET state='cancelled' WHERE id=? AND token=?").run(id, token)
        db.exec('COMMIT')
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
    }
    const assertRecoverable = (id, token) => {
      const row = db.prepare('SELECT token, state FROM jobs WHERE id=?').get(id)
      if (!row || row.token !== token || row.state !== 'active')
        throw new Error('job-not-resumable')
    }
    assert.throws(() => requestCancel('job-a', 'stale-attempt'), /stale-job-attempt/)
    assert.equal(state('job-a'), 'active')
    // No wall-clock expiry: an unacknowledged/abandoned writer must retain bytes.
    requestCancel('job-a', 'attempt-a')
    assert.throws(() => finishCancel('job-a', 'attempt-a', copy.stopped, stage), /copy-not-stopped/)
    assert.throws(() => assertRecoverable('job-a', 'attempt-a'), /job-not-resumable/)
    assert.equal(pinCount('job-a'), 1)
    assert.deepEqual(await gc.request('collect', digest), { removed: false })
    await copy.close()
    assert.equal(copy.stopped, true)
    assert.throws(
      () => finishCancel('job-a', 'attempt-a', copy.stopped, stage, true),
      /injected-staging-cleanup-failure/
    )
    assert.equal(state('job-a'), 'cancelling')
    assert.equal(pinCount('job-a'), 1)
    assert.equal(fs.existsSync(stage), true)
    report.checks.push(
      'copy-cancellation-waits-for-worker-exit-and-retains-pins-on-cleanup-failure'
    )

    finishCancel('job-a', 'attempt-a', copy.stopped, stage)
    requestCancel('job-a', 'attempt-a')
    finishCancel('job-a', 'attempt-a', copy.stopped, stage)
    assert.equal(state('job-a'), 'cancelled')
    assert.equal(pinCount('job-a'), 0)
    assert.equal(fs.existsSync(stage), false)
    assert.equal(pinCount('job-b'), 1)
    assert.throws(() => assertRecoverable('job-a', 'attempt-a'), /job-not-resumable/)
    assert.deepEqual(await gc.request('collect', digest), { removed: false })
    report.checks.push('cancel-retry-is-idempotent-and-cannot-release-another-backup-pin')

    // job-b never started a copier. A stale completion cannot release its pins.
    requestCancel('job-b', 'attempt-b')
    assert.throws(
      () => finishCancel('job-b', 'stale-attempt', true, path.join(root, 'job-b.partial')),
      /stale-job-attempt/
    )
    assert.equal(pinCount('job-b'), 1)
    finishCancel('job-b', 'attempt-b', true, path.join(root, 'job-b.partial'))
    assert.deepEqual(await gc.request('collect', digest), { removed: true })
    assert.equal(fs.existsSync(path.join(root, digest)), false)
    assert.equal(digestBytes(fs.readFileSync(path.join(root, newer))), newer)
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok')
    report.checks.push('stale-cancel-attempt-rejected-and-last-pin-release-allows-cleanup')
    await gc.close()
  } finally {
    if (copy && !copy.stopped) await copy.terminate()
    if (!gc.stopped) await gc.terminate()
    db.close()
  }
}

const longSql = `WITH RECURSIVE n(x) AS (
  SELECT entered() UNION ALL SELECT x+1 FROM n WHERE x<8000000
) SELECT sum(x) AS total FROM n`

function queryProcess(root, role) {
  const data = path.join(root, role)
  fs.mkdirSync(data)
  const env = {
    ...process.env,
    LINGO_CRAFT_SQLITE_TEST_DATA: data,
    LINGO_CRAFT_SQLITE_SHARED: root,
    LINGO_CRAFT_SQLITE_ROLE: role
  }
  delete env.ELECTRON_RUN_AS_NODE
  const child = spawn(process.execPath, [app.getAppPath()], {
    env,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe']
  })
  let output = ''
  let closed = false
  let failure
  child.stdout.on('data', (chunk) => {
    output += chunk
  })
  child.stderr.on('data', (chunk) => {
    output += chunk
  })
  child.once('error', (error) => {
    failure = error
  })
  const exit = new Promise((resolve) =>
    child.once('close', (code) => {
      closed = true
      fs.writeFileSync(path.join(data, 'process.log'), output)
      resolve(code)
    })
  )
  return {
    child,
    exit,
    async wait(marker) {
      const deadline = Date.now() + 5000
      while (!output.includes(marker)) {
        if (failure) throw failure
        if (closed || Date.now() > deadline)
          throw new Error(`Query process did not reach ${marker}: ${output}`)
        await new Promise((resolve) => setTimeout(resolve, 5))
      }
      return output
    },
    async stop() {
      if (!closed) child.kill('SIGKILL')
      await exit
    }
  }
}

function lifetimePipe(root) {
  return `\\\\.\\pipe\\lingo-craft-query-lifetime-${digestBytes(Buffer.from(root))}`
}

async function longQueryChild() {
  const { DatabaseSync } = require('node:sqlite')
  const root = process.env.LINGO_CRAFT_SQLITE_SHARED
  // The executor itself holds ownership. Supervisor death must not free the lease
  // while a surviving executor can still write to this database.
  const release = await acquireOwnership(path.join(root, 'live.sqlite'))
  const watchdog = new Worker(
    `
    const { parentPort, workerData } = require('node:worker_threads');
    const net = require('node:net');
    const fs = require('node:fs');
    const path = require('node:path');
    let stopping = false;
    function stop(reason) {
      if (stopping) return;
      stopping = true;
      try { fs.writeFileSync(path.join(workerData.root, 'watchdog-stop.json'), JSON.stringify({reason})); }
      finally { process.kill(process.pid, 'SIGKILL'); }
    }
    // Runs on a separate event loop even while the main thread is inside sqlite3_step.
    const socket = net.createConnection(workerData.pipe);
    socket.once('connect', () => parentPort.postMessage('connected'));
    socket.once('end', () => stop('supervisor-disconnected'));
    socket.once('close', () => stop('supervisor-disconnected'));
    socket.once('error', () => stop('supervisor-unavailable'));
    setTimeout(() => stop('test-lifetime-exceeded'), 10000);
  `,
    { eval: true, workerData: { root, pipe: lifetimePipe(root) } }
  )
  await new Promise((resolve, reject) => {
    watchdog.once('message', resolve)
    watchdog.once('error', reject)
    watchdog.once('exit', () => reject(new Error('Watchdog exited before connecting')))
  })
  const db = new DatabaseSync(path.join(root, 'live.sqlite'))
  try {
    db.function('entered', () => {
      process.stdout.write('LONG_SQL_ENTERED\n')
      return 1
    })
    db.exec('BEGIN IMMEDIATE')
    db.prepare('INSERT INTO notes VALUES (?)').run('uncommitted-query')
    db.prepare('INSERT INTO outbox VALUES (?)').run('uncommitted-query')
    db.prepare(longSql).get()
    process.stdout.write('LONG_SQL_RETURNED\n')
    // Do not commit, including if the supervisor disappeared during the native call.
    await new Promise(() => {})
  } finally {
    if (db.isTransaction) db.exec('ROLLBACK')
    db.close()
    await watchdog.terminate()
    await release()
  }
}

async function longQuerySupervisor() {
  const root = process.env.LINGO_CRAFT_SQLITE_SHARED
  const connections = new Set()
  const server = net.createServer((socket) => {
    connections.add(socket)
    socket.on('close', () => connections.delete(socket))
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(lifetimePipe(root), resolve)
  })
  const executor = queryProcess(root, 'long-query-child')
  let stopRequested = false
  const poll = setInterval(() => {
    if (!stopRequested && fs.existsSync(path.join(root, 'executor-stop-request'))) {
      stopRequested = true
      executor.child.kill('SIGKILL')
    }
    if (!stopRequested && fs.existsSync(path.join(root, 'lifetime-close-request'))) {
      stopRequested = true
      for (const socket of connections) socket.destroy()
    }
  }, 5)
  try {
    await executor.wait('LONG_SQL_ENTERED')
    process.stdout.write(`SUPERVISOR_EXECUTOR_PID:${executor.child.pid}\n`)
    process.stdout.write('SUPERVISOR_QUERY_ENTERED\n')
    await executor.exit
    if (!stopRequested)
      throw new Error('Executor unexpectedly exited before supervisor termination')
    process.stdout.write('EXECUTOR_STOPPED\n')
  } finally {
    clearInterval(poll)
    await executor.stop()
    for (const socket of connections) socket.destroy()
    await new Promise((resolve) => server.close(resolve))
  }
}

async function probeLongQueryStopping() {
  const { DatabaseSync } = require('node:sqlite')
  const root = path.join(target, 'long-query')
  fs.mkdirSync(root)
  const prepare = (directory) => {
    fs.mkdirSync(directory)
    const file = path.join(directory, 'live.sqlite')
    const db = new DatabaseSync(file)
    db.exec('PRAGMA journal_mode=WAL; CREATE TABLE notes(id TEXT); CREATE TABLE outbox(id TEXT)')
    db.close()
    return file
  }
  const verify = (file) => {
    const db = new DatabaseSync(file)
    try {
      assert.equal(db.prepare('SELECT count(*) AS n FROM notes').get().n, 0)
      assert.equal(db.prepare('SELECT count(*) AS n FROM outbox').get().n, 0)
      assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok')
      db.exec('BEGIN IMMEDIATE; ROLLBACK')
    } finally {
      db.close()
    }
  }
  const recoverAfterExit = async (file, check = verify) => {
    const errors = []
    for (let attempt = 0; ; attempt++) {
      try {
        check(file)
        return errors
      } catch (error) {
        // Only retry the observed post-exit SQLite truncation error, by reopening
        // and validating. Never replay business writes or delete WAL/SHM files.
        if (error.errcode !== 1546 || attempt === 3) throw error
        errors.push(error.errcode)
        await new Promise((resolve) => setTimeout(resolve, 25 * 2 ** attempt))
      }
    }
  }
  let deniedAttempts = 0
  await assert.rejects(
    () =>
      recoverAfterExit(null, () => {
        deniedAttempts++
        const error = new Error('injected-persistent-recovery-truncate')
        error.errcode = 1546
        throw error
      }),
    /injected-persistent-recovery-truncate/
  )
  assert.equal(deniedAttempts, 4)
  let unrelatedAttempts = 0
  await assert.rejects(
    () =>
      recoverAfterExit(null, () => {
        unrelatedAttempts++
        const error = new Error('injected-recovery-corruption')
        error.errcode = 11
        throw error
      }),
    /injected-recovery-corruption/
  )
  assert.equal(unrelatedAttempts, 1)
  report.checks.push('post-exit-recovery-retries-only-truncate-with-bounded-failure')
  report.longQuery = {}
  for (const mode of ['flag', 'terminate']) {
    const file = prepare(path.join(root, mode))
    const release = await acquireOwnership(file)
    const shared = new Int32Array(new SharedArrayBuffer(12))
    const worker = new Worker(
      `
      const { parentPort, workerData: data } = require('node:worker_threads');
      const { DatabaseSync } = require('node:sqlite');
      const control = new Int32Array(data.shared);
      const db = new DatabaseSync(data.file);
      db.function('entered', () => { Atomics.store(control, 0, 1); return 1; });
      parentPort.once('message', () => {
        db.exec('BEGIN IMMEDIATE');
        db.prepare('INSERT INTO notes VALUES (?)').run('pending');
        db.prepare('INSERT INTO outbox VALUES (?)').run('pending');
        const started = performance.now();
        const row = db.prepare(data.sql).get();
        Atomics.store(control, 2, 1);
        const cancelled = Atomics.load(control, 1) === 1;
        db.exec('ROLLBACK');
        db.close();
        parentPort.postMessage({ total: row.total, cancelled, elapsedMs: performance.now()-started });
        parentPort.close();
      });
    `,
      { eval: true, workerData: { file, sql: longSql, shared: shared.buffer } }
    )
    let result
    let failure
    let stopped = false
    worker.on('message', (value) => {
      result = value
    })
    worker.on('error', (error) => {
      failure = error
    })
    const exit = new Promise((resolve) =>
      worker.once('exit', (code) => {
        stopped = true
        resolve(code)
      })
    )
    let ticks = 0
    const heartbeat = setInterval(() => ticks++, 10)
    try {
      worker.postMessage('run')
      const deadline = Date.now() + 5000
      while (!Atomics.load(shared, 0)) {
        if (failure) throw failure
        if (stopped || Date.now() > deadline) throw new Error('Long query never entered')
        await new Promise((resolve) => setTimeout(resolve, 5))
      }
      // The entry UDF is called once. Let it return before testing the native loop;
      // no per-row JavaScript callback checks a cancellation flag inside this SQL.
      await new Promise((resolve) => setTimeout(resolve, 20))
      assert.equal(Atomics.load(shared, 2), 0, 'query must still be in flight')
      await assert.rejects(
        () => acquireOwnership(file),
        (error) => ['EADDRINUSE', 'EACCES'].includes(error.code)
      )
      const requested = performance.now()
      if (mode === 'flag') {
        Atomics.store(shared, 1, 1)
        assert.equal(await exit, 0)
        if (failure) throw failure
        assert.equal(result.total, 32000004000000)
        assert.equal(result.cancelled, true)
        assert.equal(Atomics.load(shared, 2), 1)
      } else {
        const termination = worker.terminate()
        await new Promise((resolve) => setTimeout(resolve, 25))
        report.longQuery.terminatePendingAfter25ms = !stopped
        await termination
        await exit
        if (failure) throw failure
        assert.equal(result, undefined)
      }
      report.longQuery[mode] = { stopMs: performance.now() - requested, hostTicks: ticks, result }
      assert.ok(ticks > 0)
    } finally {
      clearInterval(heartbeat)
      await worker.terminate()
      await exit
      await release()
    }
    verify(file)
    const reacquired = await acquireOwnership(file)
    await reacquired()
    report.checks.push(`long-sql-${mode}-waits-for-exit-before-releasing-ownership`)
  }

  for (const mode of ['kill-executor', 'disconnect-supervisor', 'kill-supervisor']) {
    const directory = path.join(root, mode)
    const file = prepare(directory)
    const supervisor = queryProcess(directory, 'long-query-supervisor')
    try {
      const supervisorOutput = await supervisor.wait('SUPERVISOR_QUERY_ENTERED')
      const executorPid = Number(supervisorOutput.match(/SUPERVISOR_EXECUTOR_PID:(\d+)/)?.[1])
      assert.ok(Number.isSafeInteger(executorPid) && executorPid > 0)
      await assert.rejects(
        () => acquireOwnership(file),
        (error) => ['EADDRINUSE', 'EACCES'].includes(error.code)
      )
      const requested = performance.now()
      if (mode !== 'kill-supervisor') {
        fs.writeFileSync(
          path.join(
            directory,
            mode === 'kill-executor' ? 'executor-stop-request' : 'lifetime-close-request'
          ),
          ''
        )
        await supervisor.wait('EXECUTOR_STOPPED')
        assert.equal(await supervisor.exit, 0)
      } else await supervisor.stop()
      // A lifetime/ownership pipe may close before Windows finishes destroying
      // the executor's other resources. Observe process disappearance too, not
      // merely the lease becoming available. PID probing is read-only; never kill
      // by this observed PID. Reuse can only cause a safe timeout in this probe.
      const processDeadline = Date.now() + 5000
      while (true) {
        try {
          process.kill(executorPid, 0)
        } catch (error) {
          if (error.code === 'ESRCH') break
          throw error
        }
        if (Date.now() > processDeadline) throw new Error('Executor process did not disappear')
        await new Promise((resolve) => setTimeout(resolve, 5))
      }
      let reacquired
      const deadline = Date.now() + 5000
      while (!reacquired) {
        try {
          reacquired = await acquireOwnership(file)
        } catch (error) {
          if (!['EADDRINUSE', 'EACCES'].includes(error.code) || Date.now() > deadline) throw error
          await new Promise((resolve) => setTimeout(resolve, 5))
        }
      }
      let recoveryRetries
      try {
        recoveryRetries = await recoverAfterExit(file)
      } finally {
        await reacquired()
      }
      const watchdogFile = path.join(directory, 'watchdog-stop.json')
      if (mode === 'disconnect-supervisor')
        assert.equal(
          JSON.parse(fs.readFileSync(watchdogFile, 'utf8')).reason,
          'supervisor-disconnected'
        )
      else if (mode === 'kill-executor') assert.equal(fs.existsSync(watchdogFile), false)
      report.longQuery[mode] = {
        stopMs: performance.now() - requested,
        watchdogObserved: fs.existsSync(watchdogFile),
        processExitObserved: true,
        recoveryRetries
      }
      report.checks.push(`long-sql-${mode}-exit-and-transaction-recovery`)
    } finally {
      await supervisor.stop()
    }
  }
}

async function main() {
  await app.whenReady()
  const { DatabaseSync, backup } = require('node:sqlite')
  const role = process.env.LINGO_CRAFT_SQLITE_ROLE
  if (role === 'long-query-child') return longQueryChild()
  if (role === 'long-query-supervisor') return longQuerySupervisor()
  if (role === 'backup-interruption') return interruptedBackupChild()
  if (role === 'ownership') return ownershipChild()
  if (role === 'worker-uncommitted') {
    await acquireOwnership(process.env.LINGO_CRAFT_SQLITE_SHARED)
    const worker = new Worker(
      `
      const { parentPort, workerData } = require('node:worker_threads');
      const { DatabaseSync } = require('node:sqlite');
      const db = new DatabaseSync(workerData);
      db.exec('BEGIN IMMEDIATE');
      db.prepare('INSERT INTO notes VALUES (?, ?, 1)').run('worker-uncommitted', 'host kill');
      db.prepare('INSERT INTO outbox VALUES (?, ?)').run('worker-uncommitted', 'worker-uncommitted');
      parentPort.on('message', () => {});
      parentPort.postMessage('held');
    `,
      { eval: true, workerData: process.env.LINGO_CRAFT_SQLITE_SHARED }
    )
    worker.once('error', (error) => {
      throw error
    })
    worker.once('message', () => process.stdout.write('SQLITE_CHILD_READY\n'))
    await new Promise(() => {})
    return
  }
  if (role) {
    const held = new DatabaseSync(process.env.LINGO_CRAFT_SQLITE_SHARED)
    held.exec('PRAGMA busy_timeout=0; BEGIN IMMEDIATE')
    held.prepare('INSERT INTO notes VALUES (?, ?, ?)').run(role, 'child write', 1)
    held.prepare('INSERT INTO outbox VALUES (?, ?)').run(role, role)
    if (role === 'committed') held.exec('COMMIT')
    process.stdout.write('SQLITE_CHILD_READY\n')
    // Parent terminates this test-owned process, without closing the connection.
    await new Promise(() => {})
    return
  }
  const file = path.join(target, '資料 library.sqlite')
  const db = new DatabaseSync(file)
  report.sqlite = db.prepare('SELECT sqlite_version() AS version').get().version
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;
    CREATE TABLE notes(id TEXT PRIMARY KEY, body TEXT NOT NULL, revision INTEGER NOT NULL);
    CREATE TABLE outbox(id TEXT PRIMARY KEY, note_id TEXT REFERENCES notes(id));
    PRAGMA user_version=1;`)
  db.exec('BEGIN IMMEDIATE')
  db.prepare('INSERT INTO notes VALUES (?, ?, ?)').run('note-1', '日本語 中文', 1)
  db.prepare('INSERT INTO outbox VALUES (?, ?)').run('op-1', 'note-1')
  db.exec('COMMIT')
  assert.equal(db.prepare('SELECT body FROM notes').get().body, '日本語 中文')
  report.checks.push('unicode-path-and-transaction')
  db.exec('BEGIN IMMEDIATE')
  try {
    db.prepare('UPDATE notes SET body=? WHERE id=?').run('must rollback', 'note-1')
    db.prepare('INSERT INTO outbox VALUES (?, ?)').run('op-1', 'note-1')
    assert.fail('duplicate operation should fail')
  } catch (error) {
    db.exec('ROLLBACK')
    assert.match(error.message, /UNIQUE/)
  }
  assert.equal(db.prepare('SELECT body FROM notes').get().body, '日本語 中文')
  report.checks.push('business-and-outbox-rollback')
  assert.throws(() => db.prepare('INSERT INTO outbox VALUES (?, ?)').run('bad', 'missing'))
  report.checks.push('foreign-key-enforcement')

  const second = new DatabaseSync(file)
  second.exec('PRAGMA busy_timeout=0')
  db.exec('BEGIN IMMEDIATE')
  assert.throws(() => second.exec('BEGIN IMMEDIATE'), /locked/)
  assert.equal(second.prepare('SELECT COUNT(*) AS n FROM notes').get().n, 1)
  db.exec('ROLLBACK')
  second.exec('BEGIN IMMEDIATE; ROLLBACK')
  second.close()
  report.checks.push('two-connections-writer-lock-reader-access')

  const backupFile = path.join(target, 'before-migration.sqlite')
  await backup(db, backupFile)
  db.exec('BEGIN IMMEDIATE')
  try {
    db.exec(
      'ALTER TABLE notes ADD COLUMN tag TEXT; PRAGMA user_version=2; SELECT * FROM missing_table'
    )
    assert.fail('migration should fail')
  } catch (error) {
    db.exec('ROLLBACK')
    assert.match(error.message, /missing_table/)
  }
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, 1)
  assert.equal(
    db
      .prepare('PRAGMA table_info(notes)')
      .all()
      .some((c) => c.name === 'tag'),
    false
  )
  report.checks.push('schema-and-format-version-rollback')
  db.exec("UPDATE notes SET body='after backup', revision=2")
  db.close()
  const restored = new DatabaseSync(backupFile, { readOnly: true })
  assert.equal(restored.prepare('SELECT body FROM notes').get().body, '日本語 中文')
  assert.equal(restored.prepare('SELECT COUNT(*) AS n FROM outbox').get().n, 1)
  assert.equal(restored.prepare('PRAGMA integrity_check').get().integrity_check, 'ok')
  assert.throws(() => restored.exec('DELETE FROM notes'))
  restored.close()
  report.checks.push('online-backup-independent-readonly-restore')
  const reopened = new DatabaseSync(file)
  assert.equal(reopened.prepare('SELECT revision FROM notes').get().revision, 2)
  reopened.close()
  report.checks.push('close-and-reopen')

  // Force multiple backup steps, then commit through another connection between steps.
  const live = new DatabaseSync(file)
  live.exec('CREATE TABLE padding(data BLOB); INSERT INTO padding VALUES(zeroblob(2097152))')
  const writer = new DatabaseSync(file)
  const concurrentBackup = path.join(target, 'concurrent-backup.sqlite')
  let committedDuringBackup = false
  let progressCalls = 0
  try {
    await backup(live, concurrentBackup, {
      rate: 8,
      progress: ({ remainingPages }) => {
        progressCalls++
        if (!committedDuringBackup && remainingPages > 0) {
          writer.exec('BEGIN IMMEDIATE')
          writer
            .prepare('INSERT INTO notes VALUES (?, ?, ?)')
            .run('during-backup', 'atomic pair', 1)
          writer.prepare('INSERT INTO outbox VALUES (?, ?)').run('during-backup', 'during-backup')
          writer.exec('COMMIT')
          committedDuringBackup = true
        }
      }
    })
    assert.ok(committedDuringBackup, 'write must occur before backup completes')
    assert.ok(progressCalls > 1)
    const snapshot = new DatabaseSync(concurrentBackup, { readOnly: true })
    try {
      const noteCount = snapshot
        .prepare("SELECT COUNT(*) AS n FROM notes WHERE id='during-backup'")
        .get().n
      const operationCount = snapshot
        .prepare("SELECT COUNT(*) AS n FROM outbox WHERE id='during-backup'")
        .get().n
      assert.equal(noteCount, operationCount, 'snapshot cannot contain half a transaction')
      assert.equal(snapshot.prepare('PRAGMA integrity_check').get().integrity_check, 'ok')
      assert.equal(snapshot.prepare('PRAGMA foreign_key_check').all().length, 0)
      report.concurrentBackup = { progressCalls, includedConcurrentCommit: noteCount === 1 }
    } finally {
      snapshot.close()
    }
    report.checks.push('backup-with-interleaved-connection-commit')
  } finally {
    writer.close()
    live.close()
  }

  // Prototype policy only: SQLite itself does not reject unknown application formats.
  function inspectFormat(databasePath, supportedVersion) {
    const candidate = new DatabaseSync(databasePath, { readOnly: true })
    try {
      const version = candidate.prepare('PRAGMA user_version').get().user_version
      if (version > supportedVersion) throw new Error('format-too-new')
      if (version < 1) throw new Error('unrecognized-library')
      return version
    } finally {
      candidate.close()
    }
  }
  const futureFile = path.join(target, 'future-format.sqlite')
  const future = new DatabaseSync(futureFile)
  future.exec(
    "PRAGMA user_version=999; CREATE TABLE sentinel(value TEXT); INSERT INTO sentinel VALUES('preserve')"
  )
  future.close()
  const originalBytes = fs.readFileSync(futureFile)
  assert.throws(() => inspectFormat(futureFile, 1), /format-too-new/)
  assert.deepEqual(fs.readFileSync(futureFile), originalBytes)
  assert.equal(inspectFormat(file, 1), 1)
  report.checks.push('readonly-format-preflight-rejects-newer-without-changing-bytes')
  const absent = path.join(target, 'must-not-create.sqlite')
  assert.throws(() => inspectFormat(absent, 1))
  assert.equal(fs.existsSync(absent), false)
  const unknownFile = path.join(target, 'unknown.sqlite')
  const unknown = new DatabaseSync(unknownFile)
  unknown.exec('CREATE TABLE unrelated(value TEXT)')
  unknown.close()
  assert.throws(() => inspectFormat(unknownFile, 1), /unrecognized-library/)
  report.checks.push('preflight-does-not-create-missing-or-accept-unversioned-database')

  for (const role of ['uncommitted', 'committed', 'worker-uncommitted']) {
    const childData = path.join(target, role)
    fs.mkdirSync(childData)
    const env = {
      ...process.env,
      LINGO_CRAFT_SQLITE_ROLE: role,
      LINGO_CRAFT_SQLITE_SHARED: file,
      LINGO_CRAFT_SQLITE_TEST_DATA: childData
    }
    delete env.ELECTRON_RUN_AS_NODE
    const child = spawn(process.execPath, [app.getAppPath()], {
      env,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    })
    let output = ''
    let closed = false
    const exit = new Promise((resolve) =>
      child.once('close', () => {
        closed = true
        resolve()
      })
    )
    let observer
    try {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error('Child did not acquire transaction')),
          10_000
        )
        const finish = (error) => {
          clearTimeout(timer)
          error ? reject(error) : resolve()
        }
        child.once('error', finish)
        child.once('close', () => finish(new Error(`Child exited before termination: ${output}`)))
        child.stdout.on('data', (chunk) => {
          output += chunk
          if (output.includes('SQLITE_CHILD_READY')) finish()
        })
        child.stderr.on('data', (chunk) => {
          output += chunk
        })
      })
      observer = new DatabaseSync(file)
      observer.exec('PRAGMA busy_timeout=0')
      const visible = observer.prepare('SELECT COUNT(*) AS n FROM notes WHERE id=?').get(role).n
      assert.equal(visible, role === 'committed' ? 1 : 0)
      if (role !== 'committed') assert.throws(() => observer.exec('BEGIN IMMEDIATE'), /locked/)
      observer.close()
      observer = undefined
    } finally {
      observer?.close()
      if (!closed) child.kill('SIGKILL')
      await exit
      fs.writeFileSync(path.join(childData, 'process.log'), output)
    }
    const recovery = new DatabaseSync(file)
    const expected = role === 'committed' ? 1 : 0
    assert.equal(
      recovery.prepare('SELECT COUNT(*) AS n FROM notes WHERE id=?').get(role).n,
      expected
    )
    assert.equal(
      recovery.prepare('SELECT COUNT(*) AS n FROM outbox WHERE id=?').get(role).n,
      expected
    )
    assert.equal(recovery.prepare('PRAGMA integrity_check').get().integrity_check, 'ok')
    recovery.exec('BEGIN IMMEDIATE; ROLLBACK')
    recovery.close()
    if (role === 'worker-uncommitted') {
      const release = await acquireOwnership(file)
      await release()
    }
    report.checks.push(`cross-process-kill-${role}-recovery`)
  }

  const worker = new Worker(
    `
    const { parentPort, workerData } = require('node:worker_threads');
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(workerData);
    parentPort.once('message', () => {
      const started = performance.now();
      const row = db.prepare('WITH RECURSIVE n(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM n WHERE x<2000000) SELECT sum(x) AS total FROM n').get();
      db.close();
      parentPort.postMessage({ total: row.total, elapsedMs: performance.now()-started });
      parentPort.close();
    });
    parentPort.postMessage('ready');
  `,
    { eval: true, workerData: file }
  )
  let ticks = 0
  let heartbeat
  try {
    report.worker = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Worker query timed out')), 10_000)
      worker.once('error', (error) => {
        clearTimeout(timer)
        reject(error)
      })
      worker.once('exit', (code) => {
        if (code !== 0) {
          clearTimeout(timer)
          reject(new Error(`Worker exit ${code}`))
        }
      })
      worker.on('message', (message) => {
        if (message === 'ready') {
          heartbeat = setInterval(() => {
            ticks++
          }, 10)
          worker.postMessage('run')
        } else {
          clearTimeout(timer)
          resolve(message)
        }
      })
    })
    assert.equal(report.worker.total, 2000001000000)
    assert.ok(ticks > 0, 'host must tick during the worker SQL query')
    report.worker.hostTicks = ticks
    report.checks.push('worker-sql-with-host-heartbeat')
  } finally {
    clearInterval(heartbeat)
    await worker.terminate()
  }
  await probeOwnership(file)
  await probeOpenRevalidation()
  await probePathOpeningBoundary()
  await probeExecutorLifecycle(file)
  await probeBackupLifecycle()
  await probeBackupInterruption()
  await probePinCleanupAndCancellation()
  await probeLongQueryStopping()
}

main()
  .then(() => {
    fs.writeFileSync(path.join(target, 'checks.json'), JSON.stringify(report, null, 2))
    app.quit()
  })
  .catch((error) => {
    report.error = error.stack
    report.errorDetails = { code: error.code, errcode: error.errcode, errstr: error.errstr }
    fs.writeFileSync(path.join(target, 'checks.json'), JSON.stringify(report, null, 2))
    app.exit(1)
  })
