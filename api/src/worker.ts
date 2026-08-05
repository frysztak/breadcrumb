// Stub worker entrypoint (T12). graphile-worker + jobs land in a later task.
console.log("[worker] stub — no jobs queued yet");

// Keep the process alive so `just dev-worker` behaves like a service.
setInterval(() => {}, Number.MAX_SAFE_INTEGER);
