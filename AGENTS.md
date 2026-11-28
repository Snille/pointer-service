# Project instructions

- Write code, comments, documentation, logs and commit messages in English.
- Read README.md and docs/HISTORY.md before changing behavior. `VERSION` is the single version source; bump it and add a history entry in the same commit.
- Keep the core logic in `src/service.js`. The REST API, MCP and UI only call it.
- Talk to hardware only through a driver in `src/drivers.js`. Never hard-code a number of pointers.
- Test with the `fake` driver and in-memory data. A real move needs a person who sees the dot: ask the owner before you move a physical pointer, and switch the laser off afterwards.
- No runtime dependencies. Run `npm run check` before committing.
- Keep the repository free of LAN addresses, hostnames, tokens and secret locations. Deployment details live in the owner's notes.
