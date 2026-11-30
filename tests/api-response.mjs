import test from "node:test";
import assert from "node:assert/strict";
import { readAPIResponse } from "../web/api-response.js";
test("expired session is handled before an HTML error document is parsed", async () => {
  let expired = 0,
    read = false;
  const response = {
    status: 401,
    headers: new Headers({ "Content-Type": "text/html" }),
    json: async () => {
      read = true;
      throw Error("must not read");
    },
  };
  await assert.rejects(
    readAPIResponse(response, () => expired++),
    /登录已过期/,
  );
  assert.equal(expired, 1);
  assert.equal(read, false);
});
test("JSON heartbeats and error envelopes remain supported without leaking HTML", async () => {
  const response = (body, status = 200, type = "application/json") =>
    new Response(body, { status, headers: { "Content-Type": type } });
  assert.deepEqual(await readAPIResponse(response('  \n {"text":"ok"}')), {
    text: "ok",
  });
  await assert.rejects(
    readAPIResponse(
      response("<!DOCTYPE html>private proxy diagnostics", 502, "text/html"),
    ),
    (e) => e.message.includes("HTTP 502") && !e.message.includes("private"),
  );
  await assert.rejects(
    readAPIResponse(response('{"error":"请检查账号状态"}', 503)),
    /请检查账号状态/,
  );
  await assert.rejects(
    readAPIResponse(
      response('{"error":{"message":"private diagnostic"}}', 502),
    ),
    (e) => e.message.includes("HTTP 502") && !e.message.includes("private"),
  );
});
