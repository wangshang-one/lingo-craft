// Runs in the page of the packed program, put there by tools.ps1 through the debugging port.
// It asks the bridges that the pages themselves use. `holds` is the verdict, `said` what was there.
globalThis.trial = (() => {
  const TITLE = 'A note of the trial'
  const WRITTEN = 'What was written before: \u98df\u3079\u305f.'
  const SPOKEN = 'This is a recording of the trial.'
  const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  const find = (selector) => document.querySelector(selector)
  const answer = (holds, said) => ({ holds: holds === true, said: JSON.stringify(said) })
  // In any language, and not as a part of another version: 0.1.0 stands in 10.1.0 too.
  const names = (text, version) => (text.match(/[0-9]+(\.[0-9]+)*/g) ?? []).join() === version

  async function until(what, condition, ms = 20000) {
    for (const end = Date.now() + ms; ; await delay(100)) {
      const found = await condition()
      if (found) return found
      if (Date.now() > end) throw new Error(`Not within ${ms / 1000} s: ${what}`)
    }
  }
  const there = (selector, ms) => until(selector, () => find(selector), ms)
  const press = async (selector) => (await there(`${selector}:not([disabled])`)).click()

  // A second of a quiet tone: 16 kHz, 16 bits, one channel, as the page records.
  function wav() {
    const samples = 16000
    const view = new DataView(new ArrayBuffer(44 + samples * 2))
    function text(at, letters) {
      for (let i = 0; i < letters.length; i++) view.setUint8(at + i, letters.charCodeAt(i))
    }
    text(0, 'RIFF')
    view.setUint32(4, 36 + samples * 2, true)
    text(8, 'WAVEfmt ')
    view.setUint32(16, 16, true)
    view.setUint16(20, 1, true)
    view.setUint16(22, 1, true)
    view.setUint32(24, samples, true)
    view.setUint32(28, samples * 2, true)
    view.setUint16(32, 2, true)
    view.setUint16(34, 16, true)
    text(36, 'data')
    view.setUint32(40, samples * 2, true)
    for (let i = 0; i < samples; i++) {
      const height = Math.sin((2 * Math.PI * 440 * i) / samples)
      view.setInt16(44 + i * 2, Math.round(height * 2000), true)
    }
    return new Uint8Array(view.buffer)
  }

  // The page is up, and the hint of the first start with a folder is closed.
  async function open() {
    await there('[data-settings-about]', 40000)
    const { root, library } = await window.folder.status()
    if (library) {
      await until('the hint about the folder', () => localStorage.getItem('folder-offline-tip'))
      await delay(300)
      find('[data-folder-dismiss]')?.click()
      await until('the end of that hint', () => !find('[data-folder-notice]'))
    }
    return { root, library }
  }

  async function make() {
    const { available, libraryId } = await window.notes.status()
    if (!available) throw new Error('There is no library to write into')
    const paragraph = {
      type: 'paragraph',
      attrs: { blockId: crypto.randomUUID() },
      content: [{ type: 'text', text: WRITTEN }]
    }
    const body = { schemaVersion: 1, document: { type: 'doc', content: [paragraph] } }
    const saved = await window.notes.save({
      contractVersion: 1,
      libraryId,
      requestId: crypto.randomUUID(),
      useCase: 'notes.create',
      useCaseVersion: 1,
      input: { contractVersion: 1, libraryId, title: TITLE, bodyJson: JSON.stringify(body) }
    })
    if (saved.kind !== 'committed')
      throw new Error(`The note was not saved: ${JSON.stringify(saved)}`)
    const recording = crypto.randomUUID()
    const spoken = await window.speech.assess({
      requestId: recording,
      text: SPOKEN,
      language: 'en-US',
      audio: wav()
    })
    if (!spoken.ok || spoken.attempt.recordingState !== 'available')
      throw new Error(`The recording was not kept: ${JSON.stringify(spoken)}`)
    return { note: saved.noteId, recording }
  }

  // The note word for word and the recording byte for byte, in this folder and this library.
  async function whole(made, wanted) {
    const { root, library, state } = await until(
      'the first look at the folder',
      async () => {
        const status = await window.folder.status()
        return (status.state && !status.running) || status.failed ? status : null
      },
      30000
    )
    const { note } = await window.notes.read(made.note)
    const text = note && JSON.parse(note.bodyJson).document.content[0]?.content[0]?.text
    const attempts = await window.speech.attempts(SPOKEN, 'en-US')
    const attempt = attempts.ok && attempts.attempts.find(({ id }) => id === made.recording)
    let same = false
    if (attempt?.recording) {
      const got = new Uint8Array(await (await fetch(attempt.recording)).arrayBuffer())
      const given = wav()
      same = got.length === given.length && got.every((byte, i) => byte === given[i])
    }
    return answer(
      root === wanted.root &&
        library === wanted.library &&
        state === 'ours' &&
        note?.title === TITLE &&
        text === WRITTEN &&
        same,
      { root, library, state, title: note?.title, text, recording: same ? 'the same' : attempt }
    )
  }

  async function japanese() {
    const analysis = await window.dictionary.analyze('\u98df\u3079\u305f')
    return answer(
      analysis.ok && analysis.tokens.some(({ base }) => base === '\u98df\u3079\u308b'),
      analysis
    )
  }
  async function chats() {
    const list = await window.chats.list()
    return answer(list.ok && Array.isArray(list.chats), list)
  }
  async function image() {
    const png =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
    const bytes = Uint8Array.from(atob(png), (c) => c.charCodeAt(0))
    const request = crypto.randomUUID()
    const result = await window.attachments.prepare(request, bytes)
    await window.attachments.cancel(request)
    return answer(result.ok && result.asset.width === 1 && result.asset.height === 1, result)
  }
  // The page checks a picture of a note in a worker of its own before it takes it in.
  async function noteImage() {
    const png =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
    await press('[data-notes-navigation]')
    await press('[data-notes-page] [data-new-note]')
    const editor = await there('.ProseMirror[contenteditable=true]')
    const data = new DataTransfer()
    const bytes = Uint8Array.from(atob(png), (c) => c.charCodeAt(0))
    data.items.add(new File([bytes], 'trial.png', { type: 'image/png' }))
    editor.dispatchEvent(
      new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true })
    )
    const ready = '.ProseMirror [data-image-state=ready]'
    await until(
      'the picture in the note',
      () => find(ready) ?? find('[data-image-import=failed]'),
      40000
    )
    const saved = '[data-note-save-state=saved]'
    if (find(ready)) await there(saved)
    const said = {
      pictures: document.querySelectorAll(ready).length,
      failed: !!find('[data-image-import=failed]'),
      saved: !!find(saved)
    }
    return answer(said.pictures === 1 && !said.failed && said.saved, said)
  }
  async function pack() {
    await window.dictionary.install()
    const { task, pack } = await until(
      'the end of installing the language pack',
      async () => {
        const status = await window.dictionary.status()
        return status.task && status.task.state !== 'running' ? status : null
      },
      60000
    )
    const found = await window.dictionary.lookup('\u98df\u3079\u308b')
    const glosses = found.ok ? found.entries.flatMap(({ senses }) => senses[0].glosses) : found
    return answer(
      task.state === 'succeeded' && pack?.entries === 1 && glosses[0] === 'a word of the trial',
      { task, pack, glosses }
    )
  }

  // The dialog of Windows stands between these two; tools.ps1 answers it.
  let proposal
  function askDictionary() {
    proposal = window.dictionary.proposeImport()
    return true
  }
  async function readDictionary() {
    const proposed = await proposal
    if (!proposed.ok) return answer(false, proposed)
    const imported = await window.dictionary.confirmImport(proposed.token, [])
    if (!imported.ok) return answer(false, imported)
    const found = await window.dictionary.lookup('lingotrial')
    const html = found.ok && found.dictionaries.flatMap(({ entries }) => entries)[0]?.html
    return answer(proposed.entries === 2 && !!html?.includes('dictionary of the trial answers'), {
      title: proposed.title,
      entries: proposed.entries,
      html
    })
  }

  function inkOf(canvas) {
    if (!canvas?.width) return 0
    const { data } = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height)
    let ink = 0
    for (let at = 0; at < data.length; at += 4)
      if (data[at + 3] > 128 && data[at] + data[at + 1] + data[at + 2] < 300) ink++
    return ink
  }
  // The dialog of Windows stands between these two as well.
  let choice
  function askFile() {
    choice = window.resources.pick('files')
    return true
  }
  async function pdf(name) {
    const { id, files } = (await choice) ?? { files: [] }
    if (files.length !== 1 || files[0].name !== name) return answer(false, files)
    const end = await window.resources.begin(id, [0])
    const taken = end.done[0]
    if (taken?.name !== name || end.problems.length) return answer(false, end)
    await press('[data-library-navigation-page]')
    await press(`[data-open-resource="${taken.assetId}"]`)
    const page = '[data-pdf-container] .page[data-page-number="1"]'
    let text, ink
    // 24 points over 16 letters: far more than a stray mark, far less than a black page.
    const drawn = () => ink > 200 && ink < 100000
    for (const end = Date.now() + 30000; Date.now() < end; await delay(200)) {
      text = find(`${page} .textLayer`)?.textContent.trim()
      ink = inkOf(find(`${page} canvas`))
      if (find('[data-reader-error]') || (text && drawn())) break
    }
    const error = find('[data-reader-error]')?.dataset.readerError
    return answer(text === 'Lingo trial page' && drawn() && !error, { text, ink, error })
  }

  const drive = (name) =>
    until(
      'the name of the cloud drive',
      async () => {
        const { drive } = await window.folder.status()
        return drive.state === 'unconfirmed' ? answer(drive.name === name, drive) : null
      },
      40000
    )
  const noDrive = () =>
    until(
      'the end of the cloud drive',
      async () => (await window.folder.status()).drive.state !== 'unconfirmed',
      30000
    )

  async function about(version) {
    await press('[data-settings-about]')
    const line = await there('[data-about-page] [data-about-version]')
    return answer(names(line.textContent, version), line.textContent)
  }
  async function lookInAbout(version) {
    await press('[data-settings-about]')
    await press('[data-about-page] [data-update-look]')
    const line = await until(
      'an answer below the button',
      () => {
        const line = find('[data-update-answer]')
        return ['', 'looking'].includes(line?.dataset.updateAnswer ?? '') ? null : line
      },
      60000
    )
    const code = line.dataset.updateAnswer
    const text = line.textContent
    return answer(code === 'ready' && names(text, version), { code, text })
  }
  async function readyDot(version) {
    const dot = await there('[data-settings-about] [data-update-dot]')
    return answer(names(dot.textContent, version), dot.textContent)
  }
  // The program restarts by itself after this.
  async function restartIntoUpdate() {
    await press('[data-settings-about]')
    const button = await there('[data-about-page] [data-update-restart]:not([disabled])')
    setTimeout(() => button.click(), 200)
    return answer(true, button.textContent)
  }
  // The answer to a look that goes on is lost with the program, so nobody waits for it.
  function beginLook() {
    window.updates.look().catch(() => undefined)
    return true
  }

  async function askFolder() {
    await press('[data-settings-folder]')
    await press('[data-folder-page=settings] [data-folder-choose]')
    return true
  }
  // While no folder is chosen, the program shows the choice by itself.
  async function askFirstFolder() {
    await press('[data-folder-page=choice] [data-folder-choose]')
    return true
  }
  async function refusedFolder(wanted) {
    const offer = await there('[data-folder-offer]')
    const kind = offer.dataset.folderOffer
    const target = find('[data-folder-target]').textContent
    const reason = find('[data-folder-reason]').dataset.folderReason
    find('[data-folder-cancel]').click()
    await until('the end of the offer', () => !find('[data-folder-offer]'))
    return answer(kind === 'refused' && reason === 'older' && target === wanted, {
      kind,
      reason,
      target
    })
  }
  // The program restarts by itself after this.
  async function startInFolder(wanted) {
    const offer = await there('[data-folder-offer]')
    const kind = offer.dataset.folderOffer
    const target = find('[data-folder-target]').textContent
    const holds = kind === 'start-or-wait' && target === wanted
    if (holds) setTimeout(() => find('[data-folder-start]').click(), 200)
    return answer(holds, { kind, target })
  }

  return {
    open,
    make,
    whole,
    japanese,
    chats,
    image,
    noteImage,
    pack,
    askDictionary,
    readDictionary,
    askFile,
    pdf,
    drive,
    noDrive,
    about,
    lookInAbout,
    readyDot,
    restartIntoUpdate,
    beginLook,
    askFolder,
    askFirstFolder,
    refusedFolder,
    startInFolder
  }
})()
