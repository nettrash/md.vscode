//
//  diagramWorker.ts
//  md.vscode — the thread `diagramChecker.ts` runs on. `diagramCheck.ts` sends
//  one diagram at a time and waits for its answer.
//

import { parentPort, workerData } from 'node:worker_threads';

import { createDiagramChecker, type CheckedKind } from './diagramChecker';

const check = createDiagramChecker(workerData as string);

parentPort?.on('message', ({ kind, source }: { kind: CheckedKind; source: string }) => {
  check(kind, source).then(
    (fault) => parentPort?.postMessage(fault),
    () => parentPort?.postMessage(null),
  );
});
