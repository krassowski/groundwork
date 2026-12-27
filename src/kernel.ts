import type { ISessionContext } from '@jupyterlab/apputils';
import type { IOutput } from '@jupyterlab/nbformat';
import type { Kernel, KernelMessage } from '@jupyterlab/services';

import pythonSource from '../whybook_groundwork/kernel_code.py';
import { hashOf } from './format';

const DIALOG_CHECK_INTERVAL = 1000;

export type StopReason =
  | 'no kernel'
  | 'dialog open'
  | 'waits for text'
  | 'cell above failed'
  | 'kernel stopped'
  | 'hidden code'
  | 'interrupted';

export async function kernelOf(
  context: ISessionContext
): Promise<Kernel.IKernelConnection | StopReason> {
  if (!(await isReady(context))) {
    return 'dialog open';
  }
  if (context.hasNoKernel) {
    await context.startKernel();
  }
  const kernel = context.session?.kernel;
  if (!kernel) {
    return 'no kernel';
  }
  return context.pendingInput ? 'waits for text' : kernel;
}

/** Wait for the kernel, unless a person has to answer a dialog first. */
async function isReady(context: ISessionContext): Promise<boolean> {
  const ready = context.ready.then(() => true);
  for (;;) {
    const later = new Promise<false>(resolve => {
      setTimeout(() => resolve(false), DIALOG_CHECK_INTERVAL);
    });
    if (await Promise.race([ready, later])) {
      return true;
    }
    if (document.querySelector('.jp-Dialog')) {
      return false;
    }
  }
}

export async function isNew(
  kernel: Kernel.IKernelConnection
): Promise<boolean> {
  const { implementation } = await kernel.info;
  const reply = await requestWithoutHistory(kernel, '', true).done;
  // IRkernel reports the number of the next execution.
  const none = implementation === 'IRkernel' ? 1 : 0;
  return reply?.content.execution_count === none;
}

/** When a cell fails, the kernel drops the code that waits. */
export class DroppedError extends Error {}

/** Send the code once more when the kernel dropped it. */
export async function retryIfDropped<T>(send: () => Promise<T>): Promise<T> {
  try {
    return await send();
  } catch (reason) {
    if (reason instanceof DroppedError) {
      return send();
    }
    throw reason;
  }
}

export interface IIsolatedResult {
  outputs: IOutput[];
  /** The outputs of the check, which reads the variables of the code. */
  check: IOutput[];
}

/** For code that has to be sent without waiting for the language. */
const languages = new WeakMap<Kernel.IKernelConnection, string>();

/** Remember the language of a kernel, so that `sendIsolated` can use it. */
export async function languageOf(
  kernel: Kernel.IKernelConnection
): Promise<string> {
  const { language_info } = await kernel.info;
  languages.set(kernel, language_info.name);
  return language_info.name;
}

export async function runIsolated(
  kernel: Kernel.IKernelConnection,
  code: string,
  check?: string
): Promise<IIsolatedResult> {
  await languageOf(kernel);
  return retryIfDropped(() => sendIsolated(kernel, code, check)!);
}

/** Sets no variables in Python and R. Null until the language is known. */
export function sendIsolated(
  kernel: Kernel.IKernelConnection,
  code: string,
  check?: string
): Promise<IIsolatedResult> | null {
  const language = languages.get(kernel);
  if (language === undefined) {
    return null;
  }
  const collect = (own: string, silent = false): Promise<IOutput[]> =>
    outputsOf(requestWithoutHistory(kernel, own, silent));
  if (language === 'python') {
    const run = callTasks(
      'run_isolated_in_notebook',
      code,
      check !== undefined
    );
    return join(
      collect(`${INSTALL_TASKS}\n${run}`, true),
      check === undefined
        ? null
        : collect(callTasks('check_in_notebook', check), true)
    );
  }
  const own = (text: string): string =>
    language === 'R' ? isolatedR(text) : text;
  return join(
    collect(own(code)),
    check === undefined ? null : collect(own(`${code}\n${check}`))
  );
}

/** Functions of the notebook have to read the changed copies too. */
function isolatedR(code: string): string {
  return `(function(all) {
  own <- list2env(as.list(all, all.names = TRUE), parent = all)
  for (name in names(own)) {
    value <- own[[name]]
    if (typeof(value) == "closure" && identical(environment(value), all)) {
      environment(value) <- own
      assign(name, value, envir = own)
    }
  }
  own$.GlobalEnv <- own
  own$globalenv <- function() own
  known <- names(all)
  # With <<-, a new name goes to the global environment.
  on.exit(rm(list = setdiff(names(all), known), envir = all))
  eval(quote({
${code}
}), new.env(parent = own))
})(globalenv())`;
}

export async function join(
  outputs: Promise<IOutput[]>,
  check: Promise<IOutput[]> | null
): Promise<IIsolatedResult> {
  return { outputs: await outputs, check: (await check) ?? [] };
}

type ExecuteFuture = ReturnType<Kernel.IKernelConnection['requestExecute']>;

/** The code gets no number, and its error does not stop other cells. */
export function requestWithoutHistory(
  kernel: Pick<Kernel.IKernelConnection, 'requestExecute'>,
  code: string,
  silent: boolean
): ExecuteFuture {
  return kernel.requestExecute({
    code,
    silent,
    store_history: false,
    stop_on_error: false,
    allow_stdin: false
  });
}

/** The outputs of a request. Rejects when the kernel dropped the code. */
export async function outputsOf(future: ExecuteFuture): Promise<IOutput[]> {
  const outputs: IOutput[] = [];
  future.onIOPub = message => {
    const output = outputOf(message);
    if (output) {
      outputs.push(output);
    }
  };
  const reply = await future.done;
  if (reply?.content.status === 'aborted') {
    throw new DroppedError('The kernel dropped the code.');
  }
  return outputs;
}

/** The kernel compares it, to replace an older version of the code. */
const PYTHON_VERSION = JSON.stringify(hashOf(pythonSource));

/** Sets no variable in the notebook. */
export const INSTALL_TASKS =
  `(lambda scope: (exec(${JSON.stringify(pythonSource)}, scope), ` +
  `scope["install"](get_ipython(), ${PYTHON_VERSION})))({}) and None`;

export function callTasks(method: string, ...args: unknown[]): string {
  const values = args.map(value =>
    typeof value === 'boolean'
      ? value
        ? 'True'
        : 'False'
      : JSON.stringify(value)
  );
  return `get_ipython().groundwork_tasks.${method}(${values.join(', ')})`;
}

function outputOf(message: KernelMessage.IIOPubMessage): IOutput | null {
  switch (message.header.msg_type) {
    case 'execute_result':
    case 'display_data':
    case 'stream':
    case 'error':
      return {
        ...message.content,
        output_type: message.header.msg_type
      } as IOutput;
    default:
      return null;
  }
}
