// Loaded in a child process with `--import`: every fetch fails at once, so a command that would read the network stays offline.
globalThis.fetch = async (url) => { throw new Error(`offline test: no request to ${url}`); };
