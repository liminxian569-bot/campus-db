function timeoutSignal(ms, parent) {
  const ctrl = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; ctrl.abort(); }, ms);
  const onAbort = () => ctrl.abort();
  if (parent) {
    if (parent.aborted) ctrl.abort();
    else parent.addEventListener('abort', onAbort, { once: true });
  }
  return {
    signal: ctrl.signal,
    timedOut: () => timedOut,
    clear: () => { clearTimeout(timer); if (parent) parent.removeEventListener('abort', onAbort); },
  };
}

module.exports = { timeoutSignal };
