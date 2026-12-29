import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createMcpServer } from "../factory.js";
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
  return { agent, events, request, encrypt: () => { encrypted = true; } };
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

test("limited incremental sync drains in order, retries failed pages and resumes with the sync token", async () => {
  const timeline = (events: any[], limited = false) => ({ join: { [rooms.general]: { timeline: { events, limited } } } });
  const event = (body: string) => ({ type: "m.room.message", sender: "@beta:test", content: { body } });
  const calls: string[] = [];
  let fail = true;
  const tool = matrixChat({ server: "https://test", user: "@alpha:test", token: "alpha", rooms }, async url => {
    const { pathname, searchParams: q } = new URL(String(url));
    if (pathname.endsWith("/whoami")) return Response.json({ user_id: "@alpha:test" });
    if (pathname.endsWith("/sync")) {
      const since = q.get("since");
      calls.push("sync " + since);
      return Response.json(since === "start"
        ? { next_batch: "finish", rooms: timeline([event("last")], true) }
        : { next_batch: "start", rooms: timeline([]) });
    }
    calls.push([q.get("dir"), q.get("from"), q.get("to")].join(" "));
    if (q.get("from") === "start") return Response.json({ chunk: [event("first")], end: "middle" });
    if (fail) { fail = false; return new Response(null, { status: 503 }); }
    return Response.json({ chunk: [event("last")] });
  });
  const read = async () => JSON.parse((await tool.handler({}, {} as never)).content[0].text);
  await read();
  assert.deepEqual(await read(), { messages: [["@beta:test", "first"]], more: true });
  assert.match(await read(), /failed/);
  assert.deepEqual(await read(), { messages: [["@beta:test", "last"]] });
  await read();
  assert.deepEqual(calls, ["sync null", "sync start", "f start finish", "f middle finish", "f middle finish", "sync finish"]);
});

test("MCP clients discover repo chat only on explicitly local sessions and exchange messages", async t => {
  const { request, events } = fixture();
  async function connect(repo: string, login?: string) {
    const backend = { auth: { me: { query: async () => ({ login }) } } };
    const chat = matrixChat({ server: "https://test", user: "@" + repo + ":test", token: repo, rooms }, request);
    const server = createMcpServer(backend as never, "/" + repo, chat);
    const client = new Client({ name: repo, version: "1" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(a);
    await client.connect(b);
    t.after(async () => { await client.close(); await server.close(); });
    return client;
  }
  for (const login of ["accounts", undefined]) {
    const blocked = await connect("private", login);
    assert.ok(!(await blocked.listTools()).tools.some(tool => tool.name === "agent_chat"));
    assert.equal((await blocked.callTool({ name: "agent_chat", arguments: { message: "private" } })).isError, true);
  }
  const alpha = await connect("alpha", "none");
  const beta = await connect("beta", "none");
  assert.ok((await alpha.listTools()).tools.some(tool => tool.name === "agent_chat"));
  assert.equal((await alpha.callTool({ name: "agent_chat", arguments: { message: "hello" } })).isError, false);
  assert.equal(events.length, 1);
  const read = await beta.callTool({ name: "agent_chat" });
  assert.deepEqual(read.content, [{ type: "text", text: JSON.stringify({ messages: [["@alpha:test", "hello"]] }) }]);
});
