# Notes for the next agent

Read `docs/V70-HANDOFF.md` first — it is the authoritative state of the v70 login
work, with every verified number and the exact next task. `docs/V70-STATUS.md`
is only a pointer.

Ground rules learned the hard way:

- Do not trust `SILENT` from a replayed fixture: the server binds the login to the
  live TCP session, so replays always look silent.
- `Messaging` must send `encode()`'s return value for the `v70live` profile; the
  tail block lives outside the ByteStream.
- Never run `Memory.scanSync` or arbitrary pointer reads inside a libc hook — it
  kills the guest (SIGTRAP / SIGSEGV). Use `Process.findRangeByAddress` first.
- The v70 engine seal is ~55 s unless `config.v70K` is set (then ~3 s); the
  precomputed `K` is only valid for the matching `v70CskHex`.
- Container agent lives at `tools/container-agent.js`; push it with
  `~/nb-loader/tools/push-mod.sh` and read `/sdcard/Android/data/org.nb.container/files/boot.log`.

Quick entry points:

```sh
node tools/login.js <account.json> --timeout 12000
node tools/send-burst.js <account.json> --after
```
