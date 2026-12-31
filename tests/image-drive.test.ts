import { observeDrive, blockDrive } from './image-drive'
import { scan } from './image-drive-program'
import assert from 'node:assert/strict'
import fs, { readdir } from 'node:fs'
import {
  mkdtemp,
  mkdir,
  writeFile,
  rm,
  open,
  opendir,
  readFile,
  stat,
  readdir as list
} from 'node:fs/promises'
import { test } from 'node:test'
import { finished } from 'node:stream/promises'
import { pathToFileURL } from 'node:url'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { withPipe } from './folder-app-support'

async function fixture(
  run: (root: string, marker: string, image: string, local: string) => Promise<void>
) {
  await mkdir('.test-output', { recursive: true })
  const temp = await mkdtemp(path.resolve('.test-output/drive-'))
  try {
    const root = path.join(temp, 'Chosen')
    const marker = path.join(root, 'marker')
    const image = path.join(root, 'images', 'a.png')
    const local = root + '-local'
    await mkdir(path.dirname(image), { recursive: true })
    await writeFile(marker, 'yes')
    await writeFile(image, 'bytes')
    await writeFile(local, 'local')
    await run(root, marker, image, local)
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
}

test('module-level file functions beside serial image reads', () =>
  fixture(async (root, marker, image) => {
    for (const parallel of [true, false]) {
      const drive = observeDrive(root)
      try {
        await scan(root, image, parallel)
        assert.equal(drive.calls, 14)
        assert.equal(drive.peak, parallel ? 6 : 1)
        if (parallel) assert.throws(drive.check, /promises.readdir.* overlaps .*fs.readdir/)
        else drive.check()
      } finally {
        drive.restore()
      }
    }
  }))

const six = <T>(task: (index: number) => Promise<T>) =>
  Promise.all(Array.from({ length: 6 }, (_, index) => task(index)))
function callbackList(root: string) {
  return new Promise<void>((resolve, reject) =>
    readdir(root, (error) => (error ? reject(error) : resolve()))
  )
}
function stream(image: string) {
  return finished(fs.createReadStream(image).resume())
}

for (const [label, work] of Object.entries({
  root: (root: string) => list(root),
  marker: (_: string, marker: string) => stat(Buffer.from(marker)),
  open: (_: string, marker: string) => open(pathToFileURL(marker)),
  callback: (root: string) => callbackList(root),
  stream: (_: string, marker: string) => stream(marker)
})) {
  test('six concurrent ' + label, () =>
    fixture(async (root, marker) => {
      const drive = observeDrive(root)
      try {
        const results = await six(async () => work(root, marker))
        assert.equal(drive.peak, 6)
        assert.throws(drive.check, /#1 .* overlaps #2 /)
        for (const result of results) if (result && 'fd' in result) await result.close()
      } finally {
        drive.restore()
      }
    })
  )
}

test('six handle reads and six closes after serial opens', () =>
  fixture(async (root, marker, image) => {
    for (const close of [false, true]) {
      const drive = observeDrive(root)
      try {
        const handles = []
        for (let index = 0; index < 6; index++) handles.push(await open(image))
        drive.check()
        try {
          await Promise.all(handles.map((handle) => (close ? handle.close() : handle.readFile())))
          assert.equal(drive.peak, 6)
          assert.throws(
            drive.check,
            close ? /close.* overlaps .*close/ : /readFile.* overlaps .*readFile/
          )
        } finally {
          if (!close) for (const handle of handles) await handle.close()
        }
      } finally {
        drive.restore()
      }
    }
  }))

test('mixed paths, including the second argument and Windows aliases', () =>
  fixture(async (root, marker, image, local) => {
    const drive = observeDrive(root)
    try {
      await Promise.all([
        stat(marker),
        readFile(image),
        fs.promises.copyFile(
          local,
          path.toNamespacedPath(root.toUpperCase()).replaceAll('\\', '/') + '/copy'
        )
      ])
      assert.equal(drive.peak, 3)
      assert.throws(drive.check, /stat.*marker.* overlaps .*readFile.*a.png/)
    } finally {
      drive.restore()
    }
  }))

test('a synchronous call alone fails', () =>
  fixture(async (root) => {
    const drive = observeDrive(root)
    try {
      fs.readdirSync(root)
      assert.throws(drive.check, /synchronous.*readdirSync/)
    } finally {
      drive.restore()
    }
  }))

test('serial folder work beside local work, including descriptors and directories', () =>
  fixture(async (root, marker, image, local) => {
    const drive = observeDrive(root)
    try {
      const locals = Promise.all(Array.from({ length: 40 }, () => readFile(local)))
      await list(root)
      await stat(marker)
      await callbackList(root)
      const handle = await open(image)
      await handle.readFile()
      await handle.close()
      const dir = await opendir(root)
      await dir.read()
      await dir.close()
      const fd = await new Promise<number>((resolve, reject) =>
        fs.open(image, 'r', (error, value) => (error ? reject(error) : resolve(value)))
      )
      await new Promise<void>((resolve, reject) =>
        fs.fstat(fd, (error) => (error ? reject(error) : resolve()))
      )
      await new Promise<void>((resolve, reject) =>
        fs.close(fd, (error) => (error ? reject(error) : resolve()))
      )
      await stream(image)
      await locals
      drive.check()
      assert.equal(drive.calls, 13)
      assert.equal(drive.active, 0)
    } finally {
      drive.restore()
    }
  }))

test(
  'a second submission after timeout still overlaps the parked read',
  { skip: process.platform !== 'win32' },
  (t) =>
    fixture(async (root, marker, image, local) => {
      await withPipe(async (pipe) => {
        const { drive, finish } = blockDrive(root, pipe.name, 2)
        const handle = await open(image)
        const reading = handle.readFile()
        let second: Promise<unknown> | undefined
        try {
          await pipe.reached()
          t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() })
          const answer = Promise.race([
            reading,
            new Promise((resolve) => setTimeout(resolve, 10000, 'timeout'))
          ])
          t.mock.timers.tick(10001)
          assert.equal(await answer, 'timeout')
          t.mock.timers.reset()
          await delay(5)
          second = stat(marker)
          await six(() => readFile(local))
          assert.equal(pipe.count(), 1)
          assert.equal(drive.active, 2)
          assert.throws(drive.check, /readFile.* overlaps .*stat/)
        } finally {
          t.mock.timers.reset()
          pipe.end()
          await assert.rejects(finish(), /readFile.* overlaps .*stat/)
          await Promise.all([reading, second])
          await handle.close()
          assert.equal(drive.active, 0)
        }
      })
    })
)

test(
  'hold every phase of a serial program, including a stream and a close',
  { skip: process.platform !== 'win32' },
  () =>
    fixture(async (root, marker, image) => {
      const program = async () => {
        await list(root)
        await callbackList(root)
        const handle = await open(image)
        await handle.readFile()
        await handle.close()
        const dir = await opendir(root)
        await dir.read()
        await dir.close()
        await stream(image)
      }
      const healthy = observeDrive(root)
      try {
        await program()
        healthy.check()
        assert.equal(healthy.calls, 9)
      } finally {
        healthy.restore()
      }
      for (let at = 1; at <= healthy.calls; at++)
        await withPipe(async (pipe) => {
          const { drive, finish } = blockDrive(root, pipe.name, at)
          const running = program()
          try {
            await pipe.reached()
            assert.equal(drive.calls, at)
            assert.equal(drive.active, 1)
          } finally {
            pipe.end()
            await finish()
            await running
          }
          assert.equal(drive.active, 0)
        })
    })
)

test('directory iteration and a handle stream stay serial', () =>
  fixture(async (root, marker, image) => {
    const drive = observeDrive(root)
    try {
      const directory = await opendir(root)
      for await (const entry of directory) assert.ok(entry.name)
      const file = await open(image)
      await finished(file.createReadStream().resume())
      drive.check()
      assert.equal(drive.calls, 6)
    } finally {
      drive.restore()
    }
  }))

test('a stream listener can itself submit folder work', () =>
  fixture(async (root, marker, image) => {
    const drive = observeDrive(root)
    try {
      const input = fs.createReadStream(image)
      const reading = finished(input)
      const lookup = new Promise<void>((resolve, reject) =>
        input.once('data', () => stat(marker).then(() => resolve(), reject))
      )
      await Promise.all([reading, lookup])
      assert.throws(drive.check, /Stream.* overlaps .*stat/)
    } finally {
      drive.restore()
    }
  }))

test('six directory reads and closes through callback descriptors', () =>
  fixture(async (root, marker, image) => {
    const drive = observeDrive(root)
    try {
      const dirs = []
      const numbers: number[] = []
      for (let i = 0; i < 6; i++) {
        dirs.push(await opendir(root))
        numbers.push(
          await new Promise<number>((resolve, reject) =>
            fs.open(image, 'r', (error, fd) => (error ? reject(error) : resolve(fd)))
          )
        )
      }
      drive.check()
      try {
        await Promise.all(dirs.map((dir) => dir.read()))
        assert.throws(drive.check, /read.* overlaps .*read/)
        assert.equal(drive.peak, 6)
        await Promise.all(
          numbers.map(
            (fd) =>
              new Promise<void>((resolve, reject) =>
                fs.close(fd, (error) => (error ? reject(error) : resolve()))
              )
          )
        )
        assert.equal(drive.calls, 24)
      } finally {
        for (const dir of dirs) await dir.close()
      }
    } finally {
      drive.restore()
    }
  }))

test('a lazy byte stream submits on pull, line input lasts to close', () =>
  fixture(async (root, marker, image) => {
    const drive = observeDrive(root)
    try {
      const file = await open(image)
      const reader = file.readableWebStream().getReader()
      const result = reader.read()
      const lookup = stat(marker)
      await Promise.all([result, lookup])
      await reader.cancel()
      await file.close()
      assert.throws(drive.check, /read.* overlaps .*stat|stat.* overlaps .*read/)
    } finally {
      drive.restore()
    }
    const serial = observeDrive(root)
    try {
      const handle = await open(image)
      const lines = handle.readLines()
      const closed = new Promise<void>((resolve) =>
        Reflect.get(lines, 'input').once('close', resolve)
      )
      for await (const line of lines) assert.equal(line, 'bytes')
      await closed
      serial.check()
      assert.equal(serial.calls, 2)
    } finally {
      serial.restore()
    }
  }))
