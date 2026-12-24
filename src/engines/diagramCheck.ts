//
//  diagramCheck.ts
//  md.vscode — asking the worker about one diagram.
//
//  Mermaid and PlantUML are 11 MB of code, and a large diagram keeps PlantUML
//  busy for half a second, so they run on a thread of their own: the extension
//  host, which every extension in the window shares, never waits for them. One
//  that gives no answer in time is stopped with its thread. The thread starts
//  with the first diagram and ends after a minute with nothing to do.
//

import * as path from 'node:path';
import { Worker } from 'node:worker_threads';

import type { CheckedKind, DiagramFault } from './diagramChecker';
import { richRoot } from './paths';

const ANSWER_TIMEOUT_MS = 10_000;
const IDLE_MS = 60_000;
const REMEMBERED = 200;

let worker: Worker | undefined;
let idle: ReturnType<typeof setTimeout> | undefined;
let queue: Promise<unknown> = Promise.resolve();
const answers = new Map<string, DiagramFault | null>();

function stop(): void {
  clearTimeout(idle);
  void worker?.terminate();
  worker = undefined;
}

function start(): Worker {
  const started = new Worker(path.join(__dirname, 'diagram-worker.js'), { workerData: richRoot() });
  // For good, so that a thread failing between two diagrams is not an uncaught
  // error in the extension host; the next diagram starts another.
  started.on('error', (error) => console.warn('[md] checking diagrams failed:', error));
  started.on('exit', () => {
    if (worker === started) worker = undefined;
  });
  return started;
}

function ask(kind: CheckedKind, source: string): Promise<DiagramFault | null> {
  return new Promise((resolve) => {
    clearTimeout(idle);
    const current = (worker ??= start());
    // Only these two come off again. `removeAllListeners` would take Node's own
    // with them, and the thread would never be heard from again.
    const answered = (fault: DiagramFault | null): void => finish(fault);
    const ended = (): void => finish(null);
    const finish = (fault: DiagramFault | null): void => {
      clearTimeout(timer);
      current.off('message', answered);
      current.off('exit', ended);
      if (worker === current) idle = setTimeout(stop, IDLE_MS);
      resolve(fault);
    };
    // Stopping it is what ends the wait.
    const timer = setTimeout(stop, ANSWER_TIMEOUT_MS);
    current.on('message', answered);
    current.on('exit', ended);
    current.postMessage({ kind, source });
  });
}

/** What the engine has against a diagram, or null: nothing, or no answer. One at a time, and remembered. */
export function checkDiagram(kind: CheckedKind, source: string): Promise<DiagramFault | null> {
  const key = `${kind}\n${source}`;
  const answer = queue.then(async () => {
    const known = answers.get(key);
    if (known !== undefined) {
      answers.delete(key);
      answers.set(key, known);
      return known;
    }
    const fault = await ask(kind, source);
    answers.set(key, fault);
    if (answers.size > REMEMBERED) answers.delete(answers.keys().next().value as string);
    return fault;
  });
  queue = answer.catch(() => undefined);
  return answer;
}

export const disposeDiagramCheck = stop;
