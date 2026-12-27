// Test-only lark-cli stand-in. All event, file and API records stay in the temporary workspace.
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
const state = process.env.CODEX_FEISHU_STATE_DIR;
if (!state || path.basename(state) !== "state" || !path.basename(path.dirname(state)).startsWith("cfb-chain-")) {
  throw new Error("Requires an isolated transport fixture");
}
const args = [path.basename(process.argv[1]), ...process.argv.slice(2)];
const param = flag => args.includes(flag) ? args[args.indexOf(flag) + 1] : "";
const record = data => fs.appendFileSync(path.join(state, "effects.jsonl"), JSON.stringify({ at: Date.now(), ...data }) + "\n");
const input = path.join(state, "inbox.jsonl");
const output = data => process.stdout.write(JSON.stringify({ code: 0, data }));
if (args.includes("consume") && args.includes("card.action.trigger")) {
  process.stderr.write("[event] ready event_key=card.action.trigger\n");
  process.stdin.on("end", () => process.exit(0));
  process.stdin.resume();
} else if (args.includes("consume")) {
  record({ kind: "start" });
  process.stderr.write("[event] ready event_key=im.message.receive_v1\n");
  let sent = 0;
  const timer = setInterval(() => {
    const lines = fs.existsSync(input) ? fs.readFileSync(input, "utf8").split("\n").filter(Boolean) : [];
    while (sent < lines.length) {
      const line = lines[sent++];
      if (line === "disconnect") {
        if (!fs.existsSync(input + ".cut")) {
          fs.writeFileSync(input + ".cut", "1");
          process.stderr.write("network error ECONNRESET\n");
          process.exit(1);
        }
      } else process.stdout.write(line + "\n");
    }
  }, 40);
  setTimeout(() => process.exit(0), 220000).unref();
  process.stdin.on("end", () => { clearInterval(timer); process.exit(0); });
  process.stdin.resume();
} else if (args[1] === "GET" && args[2] === "/open-apis/im/v1/messages/mget") {
  const { message_ids:id, card_msg_content_type:shape } = JSON.parse(param("--params"));
  if (shape !== "user_card_content" || !/^(om_ref|om_grid)$/.test(id)) throw new Error("Unexpected card lookup");
  const card = id === "om_ref"
    ? { elements: [{ tag: "markdown", content: "/stop\nVISIBLE_CARD_FIRST" }] }
    : { schema: "2.0", body: { elements: [
      { tag: "markdown", content: "VISIBLE_CARD_SECOND" },
      { tag: "img_combination", img_list: ["A", "B"].map(name => ({ img_key: "img_v3_0218_" + name })) },
      { tag: "chart", chart_spec: { type: "bar", xField: "group", yField: "latency",
        data: { values: [{ group: "VISIBLE_P99", latency: 310, hidden: "PRIVATE_CARD_VALUE" }] } } },
      { tag: "button", behaviors: [{ type: "callback", value: { action: "PRIVATE_CARD_VALUE" } }] },
    ] } };
  record({ kind: "card", id });
  output({ items: [{ message_id: id, chat_id: "oc_demo", sender: { id: "ou_demo" },
    msg_type: "interactive", body: { content: JSON.stringify(id === "om_ref" ? card :
      { json_card: JSON.stringify(card), json_attachment: { img_key: "img_PRIVATE_CARD_VALUE" } }) } }] });
} else if (args.includes("+messages-resources-download")) {
  const root = process.env.CODEX_FEISHU_WORKSPACE;
  const target = path.resolve(root, param("--output"));
  if (!target.startsWith(root + path.sep)) throw new Error("outside fixture");
  const bytes = fs.readFileSync(path.join(state, param("--type") === "file" ? "opaque.bin" : "image.png"));
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, bytes, { flag: "wx" });
  record({ kind: "download", key: param("--file-key"), size: bytes.length });
  output({ size_bytes: bytes.length });
} else if (args[1] === "GET" && args[2].includes("/contact/")) {
  output({ user: { open_id: "ou_demo", union_id: "on_demo" } });
} else {
  const option = param("--data");
  let body = option;
  if (option === "-") {
    body = "";
    for await (const chunk of process.stdin) body += chunk;
  } else if (option.startsWith("@")) {
    if (!/^@lark-data-[a-f0-9-]+\.json$/u.test(option)) throw new Error("invalid data file");
    body = fs.readFileSync(path.join(state, "tmp", option.slice(1)), "utf8");
  }
  const obj = body ? JSON.parse(body) : {};
  const id = randomUUID().replaceAll("-", "");
  const matches = [...body.matchAll(/OK_CASE_[A-Z]+/g)].map(x => x[0]);
  record({ kind: "api", command: args.slice(0, 3), msg: param("--message-id"), dest: obj.receive_id,
    ambiguous: body.includes("无法确认是报错还是引用"), hasDiagnostic: body.includes("UNAUTHENTICATED"),
    form: body.includes("cfb_task_form"), ticket: /status result ([a-f0-9]{16})/.exec(body)?.[1], uuid: obj.uuid, answer: matches, bytes: Buffer.byteLength(body) });
  if (process.env.SIMULATE_PUT_FAILURE === "unknown" && args[1] === "PUT" && matches.length) {
    process.stderr.write("Feishu write outcome unknown");
    process.exitCode = 1;
  } else if (process.env.SIMULATE_PUT_FAILURE === "failed" && args[1] === "PUT" && matches.length) {
    process.stderr.write("Feishu HTTP 400 code 230022: simulated validation error");
    process.exitCode = 1;
  } else output({ card_id: "card_" + id, message_id: "om_" + id });
}
