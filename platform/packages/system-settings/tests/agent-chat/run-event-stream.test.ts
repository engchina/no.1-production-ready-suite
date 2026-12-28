import { afterEach, describe, expect, it } from "vitest";

import { setChatHost } from "../../src/agent-chat/base-path";
import { runEventStreamUrl } from "../../src/agent-chat/run-event-stream";

describe("実行のイベントの配信の URL（#1316・#7353）", () => {
  afterEach(() => setChatHost("agent", "/"));

  it("開いている製品と配信の基点によらず、Agent の API を指す", () => {
    const path = "api/runs/run%201/events?follow=true";
    setChatHost("agent", "/");
    expect(runEventStreamUrl("run 1")).toBe(`/${path}`);
    setChatHost("agent", "/agent/");
    expect(runEventStreamUrl("run 1")).toBe(`/agent/${path}`);
    setChatHost("rag", "/rag/");
    expect(runEventStreamUrl("run 1")).toBe(`/agent/${path}`);
  });
});
