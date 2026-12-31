import path from 'node:path'
import { restoreCopy } from '../src/main/attachments/files'
import { runImage } from './image-process'
import { CREATION, type Creation } from './folder-app-board'
import { HELD, Program, until, type Task } from './folder-app-support'

// One folder (0136), package 1b: the program as a process of its own. It comes to the step it
// was told, says so and stands there until it is killed.

const task = JSON.parse(process.argv[2]) as Task
function stand(at: string): Promise<never> {
  process.stdout.write(`standing at ${at}\n`)
  return new Promise(() => setInterval(() => undefined, 1000))
}

async function change(given: Extract<Task, { do: 'change' }>) {
  const program = new Program(path.dirname(given.userData), given.userData)
  program.clock.tick(given.time - program.board.time)
  const creation = CREATION.find((point: Creation) => point === given.stopAt)
  await program.start()
  // Only the library that comes now is made, not the one that is open.
  program.standInCreation(creation)
  const { typed } = given
  if (typed)
    program.save = async () => {
      await program.edit(typed.note, typed.text)
      return true
    }
  program.onStep = async (step) => {
    if (step === given.stopAt) await stand(step)
  }
  const offer = await program.look(given.folder)
  if (!offer) throw new Error('No offer')
  const result = await program.app.choose(offer, given.answer)
  if (result !== 'done') throw new Error(`The choice ended with "${result}"`)
  const started = program.again()
  if (creation) {
    await until('the thread stands', () => program.events('thread', '.', 'stands') > 0)
    await stand(creation)
  }
  await started
}

async function held(given: Extract<Task, { do: 'held' }>) {
  const program = new Program(path.dirname(given.userData), given.userData)
  program.clock.tick(given.time - program.board.time)
  await program.open()
  const { note, text } = given.typed
  program.save = async () => {
    await program.edit(note, text)
    return true
  }
  const offer = given.folder ? await program.look(given.folder) : null
  // From here on the drive does not answer: a real call that does not come back.
  program.realPipe(given.pipe)
  const before = program.events('read', '/vault\\.json$')
  program.app.request('focus')
  await program.reached('read', '/vault\\.json$', before)
  // Handed over before the end, and nobody waits for it.
  void program.note('übergeben', 'kurz vor dem Ende')
  void program.word('梅')
  const end = (what: string) =>
    void process.stdout.write(`${what}\n`, () => process.kill(process.pid, 'SIGKILL'))
  program.onRelaunch = (held) => end(`relaunch ${held}`)
  if (offer) void program.app.choose(offer, 'start')
  else void program.app.close().then((result) => end(`close ${result}`))
  await program.limitOfThePass()
  await program.limitOfTheThread()
  await program.clock.pass(HELD)
  await new Promise(() => setInterval(() => undefined, 1000))
}

async function run() {
  if (task.do === 'change') await change(task)
  else if (task.do === 'held') await held(task)
  else if (task.do === 'image') await runImage(task, stand)
  else if (task.do === 'recording') await (await import('./recording-process')).runRecording(task)
  else if (task.do === 'recording-wish') await (await import('./recording-process')).endWish(task)
  else
    await restoreCopy(task.directory, task.destination, async (at: string) => {
      if (at === task.stopAt) await stand(at)
    })
  throw new Error('It went through without standing anywhere')
}
run().catch((error) => {
  console.error(error)
  process.exit(1)
})
