import { parentPort, workerData, isMainThread } from 'node:worker_threads'
import { createJapaneseTokenizer } from './tokenizer'
if (!isMainThread && parentPort && workerData?.lingoCraft === 'japanese-analysis') {
  const tokenize = createJapaneseTokenizer(workerData.dictionaryPath)
  parentPort.on('message', async (message: { id: number; text: string }) => {
    const result = await tokenize(message.text)
    parentPort!.postMessage({ id: message.id, result })
  })
}
