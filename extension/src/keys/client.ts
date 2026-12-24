import { keyWorker } from "#platform/page";
import { check, isText, shape } from "../shared/shape.ts";
import { type JobInputs, type JobName, type JobOutputs, jobOutputs } from "./jobs.ts";

const isProblem = shape({ problem: isText });
const isStep = shape({ step: isText, body: isText });

export type StepHandler = (step: string, body: string) => Promise<string>;

const waitForReply = (worker: Worker, name: JobName, input: unknown, signal: AbortSignal, onStep?: StepHandler): Promise<unknown> =>
  new Promise((resolve, reject) => {
    signal.addEventListener(
      "abort",
      () => {
        if (signal.reason instanceof Error && signal.reason.name === "TimeoutError") reject(new Error("This took too long. Try again."));
      },
      { once: true }
    );
    worker.addEventListener(
      "message",
      (event: MessageEvent<unknown>) => {
        if (event.ports.length !== 0) return;
        if (isStep(event.data)) {
          if (onStep === undefined) {
            worker.postMessage({ stepProblem: "This operation isn't supported here." });
            return;
          }
          onStep(event.data.step, event.data.body).then(
            (stepReply) => worker.postMessage({ stepReply }),
            (error: unknown) => worker.postMessage({ stepProblem: error instanceof Error ? error.message : String(error) })
          );
          return;
        }
        resolve(event.data);
      },
      { signal }
    );
    worker.addEventListener("messageerror", () => reject(new Error("Couldn’t read the result. Reopen Keepsake.")), { signal });
    worker.addEventListener(
      "error",
      (event) => {
        reject(new Error("Keepsake couldn’t finish. Close other apps and try again.", { cause: event.error }));
      },
      { signal }
    );
    worker.postMessage({ name, input });
  });

export const runKeyJob = async <Name extends JobName>(
  name: Name,
  input: JobInputs[Name],
  onStep?: StepHandler
): Promise<JobOutputs[Name]> => {
  const worker = keyWorker();
  const done = new AbortController();
  const timer = setTimeout(() => done.abort(new DOMException("Timed out", "TimeoutError")), 300_000);
  try {
    const answer = await waitForReply(worker, name, input, done.signal, onStep);
    if (isProblem(answer)) throw new Error(answer.problem);
    const output = typeof answer === "object" && answer !== null && "output" in answer ? answer.output : undefined;
    return check(jobOutputs[name], output, "the unlocked data");
  } finally {
    clearTimeout(timer);
    done.abort();
    worker.terminate();
  }
};
