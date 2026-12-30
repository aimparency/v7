import { test } from "node:test";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { createTRPCUntypedClient } from "@trpc/client";
import { behaviorSubject, observable } from "@trpc/server/observable";
import { waitForConnection } from "../client.js";

function fixture() {
  const connection = behaviorSubject({ state: "connecting" });
  const calls: string[] = [];
  const client = createTRPCUntypedClient({
    links: [
      waitForConnection(connection, 20),
      () => ({ op }) => observable(observer => {
        calls.push(op.path);
        const timer = setTimeout(() => {
          observer.next({ result: { data: op.path } });
          observer.complete();
        }, 40);
        return () => clearTimeout(timer);
      }),
    ],
  });
  return { client, calls, connect: () => connection.next({ state: "pending" }) };
}

test("a disconnected edit expires before dispatch and cannot run on reconnect", async () => {
  const { client, calls, connect } = fixture();
  await assert.rejects(client.mutation("expired"), /backend unavailable/);
  connect();
  assert.equal(await client.query("fresh"), "fresh");
  assert.deepEqual(calls, ["fresh"]);
});

test("reconnect releases concurrent calls once and does not limit response time", async () => {
  const { client, calls, connect } = fixture();
  const results = Promise.all([client.query("one"), client.query("two")]);
  await delay(0);
  connect();
  connect();
  assert.deepEqual(await results, ["one", "two"]);
  assert.deepEqual(calls, ["one", "two"]);
});

test("cancelling while disconnected removes the request before reconnect", async () => {
  const { client, calls, connect } = fixture();
  const controller = new AbortController();
  const result = client.mutation("cancelled", undefined, { signal: controller.signal });
  controller.abort();
  connect();
  await assert.rejects(result, /Cancelled/);
  assert.deepEqual(calls, []);
});
