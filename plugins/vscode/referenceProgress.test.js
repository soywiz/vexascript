const assert = require("node:assert/strict");
const { it } = require("node:test");
const { referenceProgress } = require("./referenceProgress.js");

it("keeps fast reference searches silent and clears slow searches on completion, failure or cancellation", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const messages = [];
  const provide = referenceProgress({
    setStatusBarMessage(message) {
      messages.push(message);
      return { dispose() { messages.push("closed"); } };
    }
  });
  let cancel;
  const token = {
    onCancellationRequested(listener) {
      cancel = listener;
      return { dispose() { cancel = undefined; } };
    }
  };
  const args = [{}, {}, {}, token];
  const result = [{}];
  assert.equal(await provide(...args, (...received) => {
    assert.deepEqual(received, args);
    return result;
  }), result);
  t.mock.timers.tick(1000);
  assert.deepEqual(messages, []);
  for (const outcome of ["success", "failure", "cancel"]) {
    const pending = Promise.withResolvers();
    const request = provide(...args, () => pending.promise);
    t.mock.timers.tick(499);
    assert.deepEqual(messages, []);
    t.mock.timers.tick(1);
    assert.match(messages.shift(), /Searching for references/);
    if (outcome === "cancel") {
      cancel();
      assert.deepEqual(messages, ["closed"]);
    }
    if (outcome === "failure") {
      pending.reject(new Error("server stopped"));
      await assert.rejects(request, /server stopped/);
    } else {
      pending.resolve(result);
      assert.equal(await request, result);
    }
    assert.deepEqual(messages.splice(0), ["closed"]);
    assert.equal(cancel, undefined);
  }
});
