# Laravel sync on the cPanel host

Since November 2026 the Laravel sync runs on the same shared host as the Laravel
database, replacing the VPS. It connects to MySQL on `127.0.0.1` with the
SELECT-only user, so no IP has to be whitelisted.

| | |
|---|---|
| Host user | `seove573369` |
| Folder | `~/brain-sync` (Node 22 inside it, in `./node`) |
| Cron | `45 2 * * * /home/seove573369/brain-sync/run-laravel-sync.sh` (server time is +08) |
| Log | `~/brain-sync/logs/laravel-sync.log` |
| Secrets | `~/brain-sync/.env.local`, mode 600, seven keys, no quotes |

## Check it

```bash
tail -40 ~/brain-sync/logs/laravel-sync.log
```

A good run ends `19 passed, 0 failed` and `laravel sync exit 0`. Exit 3 means
another run held the lock.

## Install or update

The scripts on the host are a **copy**. A change to `apps/web/scripts` does not
reach the host until it is rebuilt and uploaded.

1. Build, from the repo root: `sh infra/cpanel/build-bundle.sh`
2. Upload `infra/cpanel/brain-sync-cpanel.tar.gz` with cPanel File Manager to the
   home folder and extract it there. `.env.local` and `node/` are not in the
   bundle, so they survive.
3. In cPanel Terminal: `cd ~/brain-sync && bash setup.sh`
4. First install only: fill in `.env.local`, then `node/bin/node preflight.mjs`.
   Do this without screen-sharing: the terminal shows what you paste.
5. Run once by hand: `./run-laravel-sync.sh`, then add the cron line above.
