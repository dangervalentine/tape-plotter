import { test } from "node:test";
import assert from "node:assert/strict";
import { runJob, stopBoard } from "../docs/draw/plot.js";

// Stands in for window.labelMaker: records what was sent and answers with replyFor(line).
// replyFor may return an Error to simulate a timeout or disconnect. STOP is answered STOPPED
// a tick later (stopped becomes true then) unless replyFor says otherwise. send() records
// "send <line>", so a test can tell a command that waited for its reply from a bare send.
function fakeLabelMaker(replyFor) {
  const sent = [], timeouts = [];
  const lm = {
    sent,
    timeouts,
    stopped: false,
    async command(line, accepts, ms) {
      sent.push(line);
      timeouts.push(ms);
      let reply = replyFor(line);
      if (line === "STOP" && reply === undefined) {
        await new Promise((r) => setTimeout(r, 5));
        lm.stopped = true;
        reply = "STOPPED";
      }
      if (reply instanceof Error) throw reply;
      assert.ok(accepts(reply), `"${reply}" should answer "${line}"`);
      return reply;
    },
    async send(line) { sent.push("send " + line); },
  };
  return lm;
}
const normalReply = (l) => (l === "STOP" ? undefined : l.startsWith("ROWEND") ? "RESUMED" : "OK");

// Shaped like layout.js's rowCommands output: one stroke in row 1, none in row 2.
const job = {
  rows: [
    { commands: ["M 0 0", "MARK", "M 5 5", "D 6 6", "M 10 0", "MARK", "ROWEND 1 2"], strokeStarts: [2], tailStart: 4 },
    { commands: ["M 0 0", "MARK", "M 10 0", "MARK", "DRAWEND"], strokeStarts: [], tailStart: 2 },
  ],
};
const all = job.rows.flatMap((r) => r.commands);

test("runJob sends every command in order and waits at row ends", async () => {
  const lm = fakeLabelMaker(normalReply);
  const seen = [];
  assert.equal(await runJob(job, lm, { onProgress: (p) => seen.push(p) }), "done");
  assert.deepEqual(lm.sent, all);
  assert.ok(seen.some((p) => p.waiting && p.row === 0));
  assert.equal(seen.at(-1).done, all.length);
  assert.equal(seen.at(-1).grand, all.length);
});

test("runJob counts a stroke as done only after its last command", async () => {
  const lm = fakeLabelMaker(normalReply);
  const seen = [];
  await runJob(job, lm, { onProgress: (p) => seen.push(p) });
  // Progress is reported before each command; row 1's commands are indexes 0..6.
  assert.deepEqual(seen.slice(0, 7).map((p) => p.strokesDone), [0, 0, 0, 0, 1, 1, 1]);
  assert.ok(seen.slice(7, 12).every((p) => p.strokesDone === 0));   // row 2 has no strokes
});

test("runJob gives moves a short timeout and the row-end wait a long one", async () => {
  const lm = fakeLabelMaker(normalReply);
  await runJob(job, lm);
  assert.ok(lm.timeouts[0] <= 5 * 60 * 1000);
  assert.ok(lm.timeouts[all.indexOf("ROWEND 1 2")] >= 60 * 60 * 1000);
});

test("runJob can start at a later row", async () => {
  const lm = fakeLabelMaker(() => "OK");
  assert.equal(await runJob(job, lm, { fromRow: 1 }), "done");
  assert.deepEqual(lm.sent, job.rows[1].commands);
});

test("runJob stops before the next command when asked", async () => {
  let stop = false;
  const lm = fakeLabelMaker(() => { stop = true; return "OK"; });
  assert.equal(await runJob(job, lm, { isStopped: () => stop }), "stopped");
  assert.deepEqual(lm.sent, ["M 0 0"]);
});

test("runJob ends when the board reports STOPPED during a row-end wait", async () => {
  const lm = fakeLabelMaker((l) => (l.startsWith("ROWEND") ? "STOPPED" : "OK"));
  assert.equal(await runJob(job, lm), "stopped");
  assert.equal(lm.sent.at(-1), "ROWEND 1 2");
});

const errOn = (bad, reply) => (l) => (l === "STOP" ? undefined : l === bad ? reply : "OK");

test("runJob sends STOP and names the row when the board answers ERR", async () => {
  const lm = fakeLabelMaker(errOn("M 10 0", "ERR usage: M|D x y"));
  await assert.rejects(runJob(job, lm), /^Error: row 1: .*usage: M\|D x y/);
  assert.equal(lm.sent.at(-1), "STOP");
});

test("runJob says error for a bare ERR", async () => {
  const lm = fakeLabelMaker(errOn("M 10 0", "ERR"));
  await assert.rejects(runJob(job, lm), /said "error"/);
});

test("runJob sends STOP when a reply never comes", async () => {
  const lm = fakeLabelMaker(errOn("D 6 6", new Error("No reply from the label maker")));
  await assert.rejects(runJob(job, lm), /row 1: No reply/);
  assert.equal(lm.sent.at(-1), "STOP");
});

test("runJob's STOP is a command, and runJob waits for STOPPED before it throws", async () => {
  const lm = fakeLabelMaker(errOn("D 6 6", "ERR pen jam"));
  await assert.rejects(runJob(job, lm), (e) => {
    assert.ok(lm.stopped, "should reject only after STOPPED came back");
    return /pen jam/.test(e.message);
  });
  assert.ok(!lm.sent.includes("send STOP"));
});

test("runJob still names the row when the STOP itself fails", async () => {
  const lm = fakeLabelMaker((l) => (l === "STOP" ? new Error("Disconnected") : l === "MARK" ? new Error("Disconnected") : "OK"));
  await assert.rejects(runJob(job, lm), /^Error: row 1: Disconnected/);
  assert.equal(lm.sent.at(-1), "STOP");
});

test("stopBoard resolves after STOPPED and shares a STOP that is still unanswered", async () => {
  const lm = fakeLabelMaker(normalReply);
  const a = stopBoard(lm), b = stopBoard(lm);
  assert.equal(a, b);
  assert.equal(await a, "STOPPED");
  assert.ok(lm.stopped);
  assert.deepEqual(lm.sent, ["STOP"]);
  await stopBoard(lm);   // once answered, a new call sends a new STOP
  assert.deepEqual(lm.sent, ["STOP", "STOP"]);
});

test("stopBoard never rejects", async () => {
  const lm = fakeLabelMaker(() => new Error("No reply from the label maker"));
  assert.equal(await stopBoard(lm), null);
});

test("stopBoard waits longer than the slowest move, which the board finishes before it reads STOP", async () => {
  const lm = fakeLabelMaker(normalReply);
  await stopBoard(lm);
  assert.ok(lm.timeouts[0] >= 120000 + 30000);
});
