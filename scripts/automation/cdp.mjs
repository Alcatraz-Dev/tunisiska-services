#!/usr/bin/env node
/**
 * Minimal Chrome DevTools Protocol helper for the migration browser flow.
 *
 * Env: CDP_URL (default http://127.0.0.1:9333)
 * Usage:
 *   node scripts/automation/cdp.mjs list
 *   node scripts/automation/cdp.mjs text [url-substring]
 *   node scripts/automation/cdp.mjs url
 *   node scripts/automation/cdp.mjs eval "<expression>" [url-substring]
 *   node scripts/automation/cdp.mjs nav "<url>"
 *   node scripts/automation/cdp.mjs shot "<png-path>"
 */
const CDP = process.env.CDP_URL || "http://127.0.0.1:9333";

async function targets() {
  const res = await fetch(`${CDP}/json/list`);
  return res.json();
}

async function pageTarget(substring = "") {
  const list = await targets();
  const pages = list.filter((t) => t.type === "page" && t.webSocketDebuggerUrl);
  if (substring) {
    const match = pages.find((t) => (t.url || "").includes(substring));
    if (match) return match;
  }
  return pages[0];
}

function connect(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let id = 0;
    const pending = new Map();
    ws.addEventListener("open", () => {
      resolve({
        send(method, params = {}) {
          return new Promise((res, rej) => {
            const msgId = ++id;
            pending.set(msgId, { res, rej });
            ws.send(JSON.stringify({ id: msgId, method, params }));
          });
        },
        close() {
          ws.close();
        },
      });
    });
    ws.addEventListener("message", (event) => {
      const msg = JSON.parse(event.data);
      if (!msg.id || !pending.has(msg.id)) return;
      const { res, rej } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) rej(new Error(msg.error.message));
      else res(msg.result);
    });
    ws.addEventListener("error", (err) => reject(err));
  });
}

const [cmd, ...args] = process.argv.slice(2);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

if (cmd === "list") {
  const list = await targets();
  console.log(
    JSON.stringify(
      list
        .filter((t) => t.type === "page")
        .map((t) => ({ id: t.id, title: t.title, url: t.url })),
      null,
      2,
    ),
  );
} else if (!cmd) {
  console.log("Commands: list | text | url | eval | nav | shot");
  process.exit(1);
} else {
  const target = await pageTarget(
    cmd === "nav" ? "" : cmd === "eval" ? args[1] || "" : args[0] || "",
  );
  if (!target) throw new Error("No page target found");
  const client = await connect(target.webSocketDebuggerUrl);

  if (cmd === "text") {
    const result = await client.send("Runtime.evaluate", {
      expression: "document.body ? document.body.innerText : ''",
      returnByValue: true,
    });
    console.log(result.result.value);
  } else if (cmd === "url") {
    const result = await client.send("Runtime.evaluate", {
      expression: "location.href",
      returnByValue: true,
    });
    console.log(result.result.value);
  } else if (cmd === "eval") {
    const result = await client.send("Runtime.evaluate", {
      expression: args[0],
      returnByValue: true,
      awaitPromise: true,
    });
    if (result.exceptionDetails) {
      console.error(JSON.stringify(result.exceptionDetails));
      process.exit(1);
    }
    const value = result.result.value;
    console.log(typeof value === "string" ? value : JSON.stringify(value, null, 2));
  } else if (cmd === "nav") {
    await client.send("Page.enable");
    await client.send("Page.navigate", { url: args[0] });
    await sleep(2500);
    const result = await client.send("Runtime.evaluate", {
      expression: "JSON.stringify({url: location.href, title: document.title})",
      returnByValue: true,
    });
    console.log(result.result.value);
  } else if (cmd === "shot") {
    await client.send("Page.enable");
    const result = await client.send("Page.captureScreenshot", {
      format: "png",
      captureBeyondViewport: true,
    });
    const fs = await import("node:fs");
    fs.writeFileSync(args[0], Buffer.from(result.data, "base64"));
    console.log(`saved ${args[0]}`);
  } else {
    throw new Error(`Unknown command: ${cmd}`);
  }
  client.close();
}
