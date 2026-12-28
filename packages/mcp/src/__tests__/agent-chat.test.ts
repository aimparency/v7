import test from "node:test";
import assert from "node:assert/strict";
import { matrixChat } from "../tools/agent-chat.js";

const rooms = { general: "!main:test", research: "!lab:test" };
function fixture() {
  const events: any[] = [];
  let encrypted = false;
  const request: typeof fetch = async (url, init) => {
    const endpoint = new URL(String(url));
    const sender = "@" + new Headers(init?.headers).get("authorization")!.slice(7) + ":test";
    assert.equal(init?.redirect, "error");
    if (endpoint.pathname.endsWith("/whoami")) return Response.json({ user_id: sender });
    if (endpoint.pathname.endsWith("/state")) return Response.json(encrypted ? [{ type: "m.room.encryption" }] : []);
    if (endpoint.pathname.includes("/send/")) {
      assert.equal(init?.method, "PUT");
      const room = decodeURIComponent(endpoint.pathname.split("/rooms/")[1]!.split("/")[0]!);
      events.push({ room, sender, type: "m.room.message", content: JSON.parse(String(init?.body)) });
      return Response.json({ event_id: "$" + events.length });
    }
    assert.ok(endpoint.pathname.endsWith("/sync"));
    const room = JSON.parse(endpoint.searchParams.get("filter")!).room.rooms[0];
    const page = events.slice(Number(endpoint.searchParams.get("since"))).filter(e => e.room === room);
    return Response.json({ next_batch: String(events.length), rooms: { join: { [room]: { timeline: { events: page } } } } });
  };
  function agent(repo: string, token = repo) {
    const tool = matrixChat({ server: "https://test", user: "@" + repo + ":test", token, rooms }, request);
    return async (args = {}) => {
      const reply = await tool.handler(args, {} as never);
      return JSON.parse((reply.content[0] as { text: string }).text);
    };
  }
  return { agent, events, encrypt: () => { encrypted = true; } };
}

test("repo identity, simultaneous posts and independent room and session cursors", async () => {
  const { agent } = fixture();
  const a = agent("alpha"), b = agent("beta"), peer = agent("alpha");
  assert.deepEqual(await a({ listGroups: true }), ["general", "research"]);
  await Promise.all([a({ message: "one", space: "/beta" }), b({ message: "two" })]);
  await a({ group: "research", message: "three" });
  assert.deepEqual(await a(), { messages: [["@beta:test", "two"]] });
  assert.deepEqual(await b(), { messages: [["@alpha:test", "one"]] });
  assert.deepEqual(await b(), { messages: [] });
  assert.deepEqual(await b({ group: "research" }), { messages: [["@alpha:test", "three"]] });
  assert.equal((await peer()).messages.length, 2);
  await peer({ message: "four" });
  assert.deepEqual(await a(), { messages: [["@alpha:test", "four"]] });
});

test("unknown rooms, wrong account and encrypted rooms fail before posting", async () => {
  const { agent, events, encrypt } = fixture();
  assert.match(await agent("alpha")({ group: "other", message: "hello" }), /Unknown/);
  assert.match(await agent("alpha", "beta")({ message: "hello" }), /mismatch/);
  encrypt();
  assert.match(await agent("alpha")({ message: "hello" }), /encrypted/);
  assert.equal(events.length, 0);
});
