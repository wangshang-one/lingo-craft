// The real worker. Only the disk boundaries are observed, to stop a paste or refuse an operation.
import { getEnvironmentData } from 'node:worker_threads'
import { observeLocal, type LocalOrder } from './image-steps'
const order = getEnvironmentData('paste') as unknown as LocalOrder
if (order) observeLocal(order)
void import('../src/main/attachments/worker')
