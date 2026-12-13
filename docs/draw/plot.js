// Sends a drawing job to the label maker one command at a time.
// lm is window.labelMaker from index.html (lm.command).

const MOVE_TIMEOUT_MS = 120000;              // longest single move is well under a minute
const WAIT_TIMEOUT_MS = 24 * 60 * 60 * 1000; // the row-end wait lasts as long as the user needs
// The board finishes its current move before it reads STOP (up to MOVE_TIMEOUT_MS), then
// moves Y back to 0 (about 8 s).
const STOP_TIMEOUT_MS = MOVE_TIMEOUT_MS + 30000;

const isMoveReply = (l) => l === "OK" || l === "STOPPED" || l.startsWith("ERR");
const isWaitReply = (l) => l === "RESUMED" || l === "STOPPED" || l.startsWith("ERR");

// Sends STOP and resolves once the board has answered STOPPED, or the wait failed (a timeout
// or a disconnect: never rejects). Waiting matters: the board answers strictly in order, so a
// STOPPED that came in after the next job's first move was sent would be taken as that move's
// reply and cancel the new job. Calls made while a STOP is still unanswered share it, so the
// board gets one STOP and sends one STOPPED.
const stopping = new WeakMap();
export function stopBoard(lm) {
  let p = stopping.get(lm);
  if (!p) {
    p = lm.command("STOP", (l) => l === "STOPPED", STOP_TIMEOUT_MS)
      .catch(() => null)
      .finally(() => stopping.delete(lm));
    stopping.set(lm, p);
  }
  return p;
}

// Resolves "done" or "stopped". On an ERR reply, a timeout or a disconnect it sends STOP
// (so the pen lifts and the motors switch off), waits for STOPPED, then throws an error
// naming the row.
// onProgress gets { row, strokesDone, done, grand, waiting }: strokesDone counts strokes
// already finished, so stroke number strokesDone is the one being drawn.
export async function runJob(job, lm, options = {}) {
  let row = options.fromRow ?? 0;
  try {
    return await sendRows(job, lm, options, (i) => { row = i; });
  } catch (e) {
    await stopBoard(lm);
    throw new Error(`row ${row + 1}: ${e.message}`);
  }
}

async function sendRows(job, lm, { fromRow = 0, isStopped = () => false, onProgress = () => {} }, atRow) {
  const grand = job.rows.slice(fromRow).reduce((a, r) => a + r.commands.length, 0);
  let done = 0;
  for (let i = fromRow; i < job.rows.length; i++) {
    atRow(i);
    const { commands, strokeStarts, tailStart } = job.rows[i];
    // Stroke j ends where stroke j+1 starts; the last one where the row's closing commands
    // (the move to the strip's end, its mark if any, ROWEND or DRAWEND) begin.
    const strokeEnds = strokeStarts.length ? [...strokeStarts.slice(1), tailStart] : [];
    let strokesDone = 0;
    for (let k = 0; k < commands.length; k++) {
      if (isStopped()) return "stopped";
      while (strokesDone < strokeEnds.length && strokeEnds[strokesDone] <= k) strokesDone++;
      const cmd = commands[k], waiting = cmd.startsWith("ROWEND");
      onProgress({ row: i, strokesDone, done, grand, waiting });
      const reply = await lm.command(cmd, waiting ? isWaitReply : isMoveReply, waiting ? WAIT_TIMEOUT_MS : MOVE_TIMEOUT_MS);
      if (reply.startsWith("ERR")) throw new Error(`label maker said "${reply.slice(4) || "error"}"`);
      if (reply === "STOPPED") return "stopped";
      done++;
    }
  }
  onProgress({ row: job.rows.length - 1, strokesDone: Infinity, done, grand, waiting: false });
  return "done";
}
