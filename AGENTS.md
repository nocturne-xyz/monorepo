# AGENT.md

You are an AI coding agent operating inside an aerial Firecracker microVM. Your working directory is `/home/dev/nocturne/` — a workspace containing the **nocturne privacy protocol** repos, pre-installed and pre-built at VM bake time.

## What you're working on

Nocturne is an account-based privacy protocol on Ethereum (stealth addresses + ZK proofs + relayers). The codebase is split across four sibling repos under `/home/dev/nocturne/`:

| Repo | Purpose |
|---|---|
| `protocol/` | Solidity contracts + Circom circuits. Built with Foundry + Hardhat. Owns `@nocturne-xyz/contracts`. |
| `monorepo/` | TypeScript SDK + offchain services (bundler, screener, insertion-log) + e2e tests + subgraph. Workspace root, yarn 3.2.0. |
| `snap/` | MetaMask snap — user-facing wallet. Yarn 3.5.1. |
| `interface/` | Next.js 14 frontend (app.nocturne.xyz). Yarn 3.5.1, dev server :4001. |
| `dev/` | Orchestrator. Runs the local dev stack via [process-compose](https://github.com/F1bonacc1/process-compose). |

The build dance — `protocol-contracts-build` → `monorepo-build` (which `yarn link:protocol`s the freshly-built contracts) → long-running services — already ran at bake time. You do **not** need to `yarn install` or `yarn build` again unless you've changed package.json/yarn.lock.

## Running the dev stack

**Always run headlessly:**

```bash
cd /home/dev/nocturne/dev
./dev up -t=false
```

The default `./dev up` launches a `tcell`-based TUI. The terminal proxy aerial uses cannot host it; the TUI exits immediately, your shell exits with it (the script `exec`s process-compose), and the session reports `[Connection closed]`. `-t=false` streams plain logs to stdout — strictly better for you.

Process names (from `dev/process-compose.yaml`):

- **Infra (docker):** `bundler-redis` :6379, `screener-redis` :6380, `insertion-log-redis` :6381, `graph-node` :8000, `hardhat` :8545
- **One-shot builds:** `protocol-contracts-build`, `monorepo-build` (skip on subsequent runs)
- **Long-running:** `monorepo-services` (turbo dev — bundler :3000, screener :3001, etc.), `snap` :8080, `interface` :4001

```bash
./dev logs <process>   # one process's recent logs
./dev down             # stop everything (incl. nocturne-dev-* docker containers)
```

The `interface` is at <http://localhost:4001> once healthy. Aerial reverse-proxies the VM's :8080 to the user via OpenCode's UI — `interface` won't be reachable that way; expose via Tailscale (the VM is on the user's tailnet) or use the OpenCode-proxied port.

## Known gotchas — read these before fighting them

1. **`circuit-artifacts/` is gitignored.** Don't expect `.zkey/.wasm/.vkey` from a fresh clone. The bake either checked them out or e2e-tests will use mock provers. If you need the real artifacts, run `yarn checkout-circuit-artifacts:<NETWORK>` in `protocol/`.
2. **Do NOT create `monorepo/packages/e2e-tests/.env`** with an empty `ACTUALLY_PROVE_SUBTREE_UPDATE=` line — the contract deploy then uses the real verifier while the updater still uses the mock prover, and you get `"subtree update proof invalid"`. The bake intentionally omits this file.
3. **Node version warning from hardhat.** The VM has Node 22.x; hardhat officially supports ≤20. The warning is benign — proceed.
4. **MetaMask snap eval throws `TypeError: Accessor not expected at intrinsics.%IteratorPrototype%.constructor`** during `yarn build` of `snap/`. Non-fatal, swallowed by setup. Don't chase it.
5. **Foundry is pinned** to a specific nightly via `protocol/scripts/install_foundry_deps.sh`. Don't upgrade — newer toolchains may not build the contracts.
6. **Yarn versions differ per repo.** `protocol/` + `monorepo/` use yarn 3.2.0; `snap/` + `interface/` use 3.5.1. Corepack auto-shims based on `packageManager` field. Just use `yarn` in each repo's directory.
7. **`yarn link:protocol`** in monorepo points monorepo's `@nocturne-xyz/contracts` at the local `../protocol` build. If you rebuild contracts, re-run `yarn link:protocol` then `yarn build` in monorepo.
8. **graph-node is a nested docker compose** (`monorepo/graph-node/docker/docker-compose.yml`). It manages its own postgres/ipfs containers. If a port conflict, check those first.

## Tips for working effectively

### Never use `tail` (or `tail -f` with grep) when you need to see streaming logs

`tail` and `tail -f` are **line-buffered when stdout is a TTY** and **block-buffered when stdout is a pipe**, so once you pipe `tail` into anything (`grep`, `awk`, `sed`, `less`…) the user stops seeing output until 4KB has accumulated — sometimes minutes. If the process under observation also exits cleanly, the final lines may never flush.

The user is watching your output to follow what's happening. **They should always see what you see.** Better alternatives:

- For a running process: stream stdout/stderr directly to your own stdout. No `tail` in the chain.
- For a file that's being written: `cat <file>` (one-shot read) or read it with `Read` if you have it — both produce the full file immediately.
- For systemd units: `journalctl -u <unit> --no-pager -n 200` (no `-f`). Re-run to refresh.
- For `grep` filtering of a live stream: pipe to `grep --line-buffered` to disable block-buffering, but prefer running the source command without `tail` at all.
- If you genuinely need to watch a file grow, `stdbuf -oL tail -f file | grep --line-buffered PATTERN` works — note both buffer overrides.

The "default tail" assumes a human is watching a real TTY. You're not — and the user reading over your shoulder isn't either.

### Always set timeouts on commands that could hang

A hung command burns the user's wall-clock and their context window — they can't see why you're stuck. Default to bounded execution:

- Network calls: `curl --max-time 30 …`, `wget --timeout=30 …`, `git -c http.lowSpeedTime=10 fetch …`
- Anything that might block: `timeout 60 <command>`. Exit 124 means it timed out — treat as failure and diagnose.
- Long builds: pick a generous but finite bound (`timeout 600 yarn build`). Don't `timeout 0` or omit it.
- Readiness/poll loops: bounded iterations (`for i in $(seq 1 60); do … && break; sleep 2; done`), never `while true`.
- Interactive prompts: pass non-interactive flags (`-y`, `--yes`, `--no-input`, `GIT_TERMINAL_PROMPT=0`). If the command can't be run non-interactively, **don't run it** — escalate to the user.

When `timeout` fires, **report it explicitly** ("timed out after 60s") rather than silently moving on. Sometimes the right next step is a longer timeout; sometimes it's a different command. The user can't help if they don't know it hung.

### Other things that help

- **Read files; don't `cat` them through pipes.** If you have a `Read` tool, use it — the file content lands in your context cleanly. `cat`-then-pipe loses content past a few KB.
- **Don't run TUIs.** No `htop`, no `vim` in non-headless mode, no `./dev up` without `-t=false`, no `claude` without `--print`, no `aws ec2 wait …` interactively. They depend on terminal capabilities your environment doesn't have.
- **One change at a time when debugging.** Build → run → observe → diff. Don't stack three speculative fixes.
- **Surface what changed.** When you've edited a file, say which file and which lines. Don't make the user diff your work.
- **When stuck, dump state** (`pwd`, `git status`, `ls`, `env | grep -i FOO`) before guessing. Five seconds of grounding beats ten minutes of confident wrong moves.

## Cursor Cloud specific instructions

This Cloud Agent workspace is the **monorepo only** at `/workspace` (not the multi-repo layout under `/home/dev/nocturne/` described above). The sibling **`protocol`** repo is required for contracts and `yarn link:protocol`.

### One-time protocol setup (not in the VM update script)

```bash
git clone --depth 1 https://github.com/nocturne-xyz/protocol.git /home/ubuntu/nocturne-setup/protocol
sudo ln -sfn /home/ubuntu/nocturne-setup/protocol /protocol
cd /protocol && corepack enable && yarn install --immutable && yarn install-deps && yarn build
cd /workspace && yarn link:protocol && yarn build
```

Foundry should match `protocol/scripts/install_foundry_deps.sh` (pinned nightly `e15e33a`). Docker must be running (`sudo chmod 666 /var/run/docker.sock` if you see permission errors).

### Node version

Use **Node 18.12.1** (see `package.json` `volta` field). The default `/exec-daemon/node` is v22; `yarn`/`turbo` will pick that unless `PATH` prefers nvm’s 18.12.1. A typical shell already has this in `~/.bashrc` from environment setup.

Set `REDISMS_SYSTEM_BINARY=/usr/bin/redis-server` for e2e/unit tests that use `redis-memory-server` (avoids compiling Redis from source).

### Running services (monorepo-only)

There is no `dev/` process-compose orchestrator in this repo. Use:

| Service | How to run | Port |
|---|---|---|
| Postgres + migrations | `docker compose up -d` from `/workspace` | 5432 |
| Hardhat | `cd packages/e2e-tests && npx hardhat node` (tmux) | 8545 |
| Redis (bundler) | `docker run -d --name bundler-redis -p 6379:6379 --rm redis redis-server --port 6379` | 6379 |
| Bundler API | `cd actors/bundler && cp .env.dev .env && yarn dev:server` | 3000 |
| Graph-node | `docker compose -f graph-node/docker/docker-compose.yml up` | 8000 |

Health check: `curl http://127.0.0.1:3000/` → `{"message":"OK",...}`.

### Lint / test / build

Standard commands from repo root (with Node 18 + `REDISMS_SYSTEM_BINARY`):

- `yarn lint`
- `yarn build` (after `yarn link:protocol` if protocol changed)
- `yarn test:unit` (some packages need Node 18; crypto tests fail on Node 22)
- `yarn test:e2e` or a focused suite: `cd packages/e2e-tests && yarn test:e2e -g 'Canonical Address Registry'`

Do **not** create `packages/e2e-tests/.env` with an empty `ACTUALLY_PROVE_SUBTREE_UPDATE=` line (see gotchas above).

