# blender-eta

Shows a live estimate of the time left whenever Claude Code sends work to Blender.

## What it watches

- **Blender CLI** (`blender -b scene.blend -s 1 -e 250 -a`, `-f 1,5,10..20`, `--python …`): the Bash command is wrapped so Blender's output is also written to `/tmp/claude-blender-eta/<call>.log`. The exit code and the output Claude reads stay the same. If the command already writes to a log (`> render.log`, `| tee render.log`), that file is read instead. The plugin deletes its own log when the job ends; a log the command writes itself is never deleted. The log is read once a second, and the plugin parses Blender's own `Fra:… | Time:… | Remaining:… | Sample n/N` lines (Cycles), `Rendering n / N samples` (EEVEE) and the per-frame `Time: … (Saving …)` lines.
- **Scripts that run Blender** (`./bake.sh`, `bash render.sh`): when a command runs a script, the plugin reads the script (also after a `cd` into `~/…` or `$HOME/…`), and follows it if it calls Blender by name or path (any case, e.g. `/Applications/Blender.app/Contents/MacOS/Blender`). The whole command's output is logged, and its exit status is noted, so a background run is seen to end.
- **Bakes and other steps Blender reports no progress for**: have the script add a line to the plugin's log after each step. The plugin passes the log's path in `BLENDER_ETA_LOG`:

  ```bash
  echo "BLENDER_ETA $done/$total $label" >> "${BLENDER_ETA_LOG:-/dev/null}"   # e.g. BLENDER_ETA 3/12 room 2:2
  ```

  The plugin then shows `3/12 done (last: room 2:2) · ~1h 20m left`, from the average time per step so far. Writing to the file directly gets past any `grep` or pipe around the script, which would otherwise hold the line back until the end; without the plugin, the line goes nowhere. A `BLENDER_ETA` line in the command's ordinary output is read too.
- **Blender MCP tools** (any `mcp__*blender*` tool): their output can't be followed, so the estimate is based on the average time earlier calls of the same tool took. It is kept across sessions.

## Where it shows

- The **status line**: `Blender: frame 12/250 · ~3m 20s left · 41s elapsed`
- A line under the **tool call's row**, with a progress bar
- A **Blender pane** that lists recent jobs. It opens by itself when a job starts. Reopen it with `/blender-eta`.
- A **toast** when a job finishes

## How the estimate works

time left = what is left of the current frame (Blender's `Remaining:`, or worked out from samples) + frames still to go × average frame time. The number of frames comes from `-s/-e/-j/-a/-f`. With a bare `-a`, the scene's range isn't known, so only the current frame's time left is shown.

Background renders (`run_in_background`) are followed until Blender prints `Blender quit`. If the log stops growing for 15 minutes, the job is marked stale.

## Install

In a Claude Code session:

```
/plugin marketplace add engstromand/blender-eta
```

```
/plugin install blender-eta@blender-eta
```

The repository is private, so the computer needs GitHub access to it: `gh auth login` (then `gh auth setup-git`), or a token with **Contents: Read-only** on this repository. If Claude Code reads a token from `GITHUB_TOKEN` or `GH_TOKEN`, that token is the one that needs the access.

## Update

```bash
claude plugin update blender-eta@blender-eta
```

Then run `/reload-plugins` in any open session. `claude plugin list` shows the version installed.
