import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { bindOwnerUpload } from "../src/attachments/native-upload.mjs";
import { attachmentSummary } from "../src/attachments/delivery.mjs";
import { detectAttachmentFormatFromBuffer, partitionVisionAttachments } from "../src/attachments/vision-guard.mjs";
import { createAttachmentManager } from "../src/feishu/attachments.mjs";
import { codexAudioOptions } from "../src/codex/audio-input.mjs";
import { createAppServerProtocol } from "../src/codex/app-server-protocol.mjs";
import { codexPrimary } from "./fixtures/plan-runner.mjs";
import { askCodexSide } from "../src/codex/side-turn.mjs";
import { setGoalWithFiles } from "../src/codex/goal-input.mjs";
import { ClaudeCliClient } from "../src/claude/cli-client.mjs";
import { claudeContent } from "../src/claude/bridge-runner.mjs";
import { antigravityContent } from "../src/antigravity/acp-client.mjs";

const bytes = value => Buffer.isBuffer(value) ? value : Buffer.from(value, "latin1");
const objective = "  保留 token: demo\n\t原文\n ";
const caps = { audio: true, image: true, embeddedContext: true };
const attachments = createAttachmentManager({CONFIG:{}});
const protocol = createAppServerProtocol({ ...attachments, config: {}, applySessionTurnOverrides: p => p });
const withAudio = { data: [{ id: "voice", inputModalities: ["text", "image", "audio"] }] };

function uploads(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cfb-87-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  let id = 0;
  return (fileName, body, type = "file") => {
    const messageId = "om_test_" + ++id;
    const dir = path.join(root, "2026-12-21", messageId);
    fs.mkdirSync(dir, { recursive: true });
    const target = path.join(dir, "01-" + fileName);
    fs.writeFileSync(target, bytes(body));
    return bindOwnerUpload({ path: target, messageId, fileName, type }, root);
  };
}

// Bounded, synthetic metadata with the same element hierarchy as WebM files.
// Media decodability is checked separately using real encoded CLI fixtures.
function webm(...tracks) {
  const el = (id, ...items) => {
    const b = Buffer.concat(items);
    return Buffer.concat([Buffer.from(id, "hex"), Buffer.from([128 + b.length]), b]);
  };
  return Buffer.concat([
    el("1a45dfa3", el("4282", bytes("webm"))),
    el("18538067", el("1654ae6b", ...tracks.map(type => el("ae", el("83", Buffer.from([type])))))),
  ]);
}
function bmp() {
  const b = Buffer.alloc(58);
  b.write("BM"); b.writeUInt32LE(b.length, 2); b.writeUInt32LE(54, 10); b.writeUInt32LE(40, 14);
  b.writeUInt32LE(1, 18); b.writeUInt32LE(1, 22); b.writeUInt16LE(1, 26); b.writeUInt16LE(24, 28);
  return b;
}

test("H87-01 an audio-capable model receives the verified bytes, other models get the path", async t => {
  const add = uploads(t);
  const files = [
    add("语音.opus", "OggS\0OpusHead"), add("test.wav", "RIFFxxxxWAVEdata"),
    add("song.mp3", "ID3\0"), add("m.m4a", "0000ftypM4A "), add("a.webm", webm(2), "video"),
    add("sound.flac", "fLaCdata"), add("movie.webm", webm(1, 2)),
  ];
  const client = { lastThreadModel: { id: "a", model: "voice" }, nativeCliVersion: "0.179.0",
    request: async (method, params) => {
      assert.equal(method, "model/list");
      return params.cursor === "next" ? withAudio : { data: [{ model: "plain", inputModalities: ["image","text"] }], nextCursor: "next" };
    } };
  const opts = await codexAudioOptions(client, "", files, "a");
  assert.equal(opts.audio, true);
  let summary;
  const turn = protocol.turnParams("a", { attachments: files }, objective, {}, { ...opts, onAttachments: s => { summary = s; } });
  assert.equal(turn.input[0].text, objective);
  for (const file of files) assert.ok(turn.input[1].text.includes(file.path));
  assert.match(summary, /原生音频 第 1–5 份.*仅路径 第 6–7 份/);
  assert.deepEqual(turn.input.slice(2).map(b => b.url.split(",")[0]), ["ogg","wav","mpeg","mp4","webm"].map(s => "data:audio/" + s + ";base64"));
  assert.deepEqual(turn.input.slice(2).map(b => Buffer.from(b.url.split(",")[1], "base64")), files.slice(0,5).map(f => fs.readFileSync(f.path)));
  for (const model of ["plain", "", "missing"]) {
    const disabled = await codexAudioOptions(client, model, files, "b");
    assert.equal(disabled.audio, false);
    const input = protocol.steerParams("a", "turn", { attachments: files }, objective, disabled).input;
    assert.equal(input.length, 2);
    assert.equal(input[0].text, objective);
    assert.ok(files.every(f => input[1].text.includes(f.path)));
  }
});

test("H87-01 lookup failure, repeated cursor, no eligible file and a native size limit never cause a replay", async t => {
  const add = uploads(t);
  const file = add("a.ogg", "OggS\0audio", "audio");
  let calls = 0;
  const client = { request: async () => { calls++; return { data: [], nextCursor: "same" }; } };
  for (const batch of [[], [add("fake.ogg", "not audio")], [add("test.mp4", "0000ftypisom")], [JSON.parse(JSON.stringify(file))]]) {
    assert.deepEqual(await codexAudioOptions(client, "voice", batch), {});
  }
  assert.equal(calls, 0);
  assert.equal((await codexAudioOptions(client, "voice", [file])).audio, false);
  assert.equal(calls, 2);
  assert.equal((await codexAudioOptions({request: async () => { throw Error("offline"); }}, "voice", [file])).audio, false);
  const large = { ...file, sizeBytes: 50 * 1024 * 1024 + 1 };
  for (const version of ["0.179.0", "0.180.0"]) {
    const input = protocol.inputItems({ attachments: [large] }, objective, { audio: true, version });
    assert.equal(input.length, 2);
    assert.equal(input[0].text, objective);
    assert.ok(input[1].text.includes(file.path));
    const exact = protocol.inputItems({ attachments: [{ ...file, sizeBytes: 50 * 1024 * 1024 }] },
      objective, { audio: true, version });
    assert.equal(exact.at(-1).type, "audio");
  }
});

test("H87-01 plan, btw and goals use the selected model before publishing, including active goals", async t => {
  const file = uploads(t)("test.opus", "OggS\0fixture");
  for (const kind of ["plan", "btw", "goal", "steer"]) {
    const stages = [], methods = [];
    let draft = kind === "plan";
    const client = {
      request: async (method, p) => {
        methods.push(method);
        if (method === "thread/start") return { thread: { id: "a" }, modelProvider: kind === "plan" ? "fixture" : "test", model: "voice" };
        if (method === "model/list") return withAudio;
        if (method === "thread/goal/set") return { goal: { status: p.status } };
        assert.equal(p.input[2].type, "audio");
        assert.equal(p.input[0].text, objective);
        return { turnId: "turn", turn: { id: "turn" } };
      },
      nextNotification: async () => {
        if (draft) {
          draft = false;
          return { method: "item/completed", params: { threadId: "a", turnId: "turn", item: { type: "plan", text: "ok" } } };
        }
        return { method: "turn/completed", params: { threadId: "a", turn: { id: "turn", status: "completed" } } };
      },
    };
    const opts = { attachments: [file], onAttachments: s => stages.push(s) };
    if (kind === "goal" || kind === "steer") {
      await setGoalWithFiles({ client, model: "voice", threadId: "a", currentTurnId: "turn", turnActive: kind === "steer" },
        { objective }, opts, { ...protocol, ...opts, ensureLive() {}, validate: a => a });
      assert.deepEqual(methods, ["model/list", "thread/goal/set", kind === "goal" ? "turn/start" : "turn/steer", "thread/goal/set"]);
    } else {
      if (kind === "plan") await codexPrimary(t, client, { ...opts, model: "voice", prompt: objective });
      else await askCodexSide(client, { ...opts, kind, provider: "test", prompt: objective, protocol });
      assert.deepEqual(methods, ["thread/start", "model/list", "turn/start"]);
    }
    assert.match(stages[0], /原生音频/);
  }
});

test("H87-01 stopping a side request during catalog lookup prevents submission", async t => {
  const file = uploads(t)("test.ogg", "OggS\0recording");
  const abort = new AbortController(), calls = [];
  const client = { request: async method => {
    calls.push(method);
    if (method === "thread/start") return { thread: { id: "a" }, model: "voice", modelProvider: "test" };
    abort.abort();
    return withAudio;
  }};
  await assert.rejects(askCodexSide(client, { kind: "btw", prompt: "test", provider: "test",
    protocol, attachments: [file], signal: abort.signal }), { name: "AbortError" });
  assert.deepEqual(calls, ["thread/start", "model/list"]);
});

test("H87-02 file signatures and actual WebM track types override suffixes and generic event types", () => {
  const sniff = b => detectAttachmentFormatFromBuffer(bytes(b), { expectedMediaKind: "video" })?.mimeType;
  assert.equal(sniff(webm(2)), "audio/webm");
  assert.equal(sniff(webm(1)), "video/webm");
  assert.equal(sniff(webm(2,1)), "video/webm");
  assert.equal(sniff(webm(2,1).subarray(0,-1)), undefined);
  assert.equal(sniff(webm(2).subarray(0,8)), undefined);
  assert.equal(sniff("0000ftypheic"), "image/heic");
  assert.equal(sniff("0000ftypavif"), "image/avif");
  assert.equal(sniff("0000ftypabcd"), undefined);
  assert.equal(sniff("OggS\0theora"), undefined);
  assert.equal(sniff("BMthis is a text"), undefined);
  assert.equal(sniff("<?xml version=\"1.0\"?><svg width=\"1\"/>"), "image/svg+xml");
  assert.equal(sniff("not an <svg width=\"1\"/>"), undefined);
  assert.equal(sniff("II*\0\xff\xff\xff\xff"), undefined);
  assert.equal(sniff(Buffer.from("49492a0008000000010006010300010000000200000000000000", "hex")), "image/tiff");
});

test("H87-02 verified native pictures and AVIF never impersonate MP4 or JPEG, limits still apply", t => {
  const add = uploads(t);
  const files = [add("pic.avif", "0000ftypavif"), add("图.bmp", bmp()), add("plot.svg", "<svg width='1'/>")];
  const ag = antigravityContent("test", files, { promptCapabilities: caps });
  assert.deepEqual(ag.slice(1).map(b => b.mimeType), ["image/avif","image/bmp","image/svg+xml"]);
  assert.deepEqual(ag.slice(1).map(b => Buffer.from(b.data, "base64")), files.map(f => fs.readFileSync(f.path)));
  assert.equal(antigravityContent("test", files, { promptCapabilities: { image: false } }).filter(b => b.type === "resource_link").length, 3);
  const turn = protocol.inputItems({ attachments: files }, "test");
  assert.equal(turn[0].text, "test");
  assert.ok(files.every(file => turn[1].text.includes(file.path)));
  assert.deepEqual(turn.slice(2), [{type:"localImage",path:files[1].path}]);
  assert.equal(partitionVisionAttachments(files, { engine: "antigravity", maxImages: 1 }).demotedImages.length, 2);
  assert.equal(partitionVisionAttachments(files, { engine: "codex", maxSingleBytes: 1 }).demotedImages.length, 1);
  const fake = add("disguised.jpg", "0000ftypavif", "image");
  assert.equal(claudeContent("test", [fake]).find(b => b.type === "image")?.source.media_type, "image/avif");
  const opaque = protocol.inputItems({ attachments: [fake] }, "test");
  assert.deepEqual(opaque.map(block => block.type), ["text", "text"]);
  assert.equal(opaque[0].text, "test");
  assert.ok(opaque[1].text.includes(fake.path));
  assert.equal(antigravityContent("test", [fake], {promptCapabilities:caps})[1].mimeType, "image/avif");
});

test("H87-02 ACP gates original audio, video and embedded documents on each handshake", t => {
  const add = uploads(t);
  const files = [add("a.webm",webm(2),"video"),add("movie.webm",webm(1,2)),
    add("video.mov","0000ftypqt  "),add("video.avi","RIFF0000AVI "),
    add("clip.3gp","0000ftyp3gp5"), add("m.mpg","\x00\x00\x01\xba"),
    add("sound.aac",Buffer.from("fff15080013ffc", "hex")),add("doc.pdf","%PDF-1.3")];
  const items = antigravityContent("test",files,{promptCapabilities:caps}).slice(1);
  assert.deepEqual(items.map(b => b.resource?.mimeType || b.mimeType), [
    "audio/webm","video/webm","video/mov","video/avi","video/3gpp","video/mpeg","audio/aac","application/pdf"]);
  assert.deepEqual(items.map(b => Buffer.from(b.resource?.blob || b.data, "base64")), files.map(f => fs.readFileSync(f.path)));
  for (const [a, promptCapabilities] of [[files,{}],[JSON.parse(JSON.stringify(files)), caps]]) {
    let label;
    const links = antigravityContent("test", a, { promptCapabilities, onAttachments:s => {label=s;} });
    assert.equal(links.filter(b => b.type === "resource_link").length, files.length);
    assert.match(label, /原生引用，ACP 传路径/);
    assert.doesNotMatch(label, /原生视频|原生文档|原生音频|已读取/);
  }
});

test("H87-03 Claude uses native quoted mentions only for authorized text and keeps slash commands last", t => {
  const add = uploads(t);
  const files = [add("实验 记录.md",Buffer.from("模型\n\t原文\n")),add("代码.py","pass"),
    add("data.csv","a,b\n1,2"),add("data.xlsx","PK\0\0"),add("file#L5.txt","line"),add("file.dat","\xff\xff\xff")];
  const prev = process.env.CLAUDE_CODE_DISABLE_FILE_MENTIONS;
  t.after(() => {
    if (prev == null) delete process.env.CLAUDE_CODE_DISABLE_FILE_MENTIONS;
    else process.env.CLAUDE_CODE_DISABLE_FILE_MENTIONS = prev;
  });
  delete process.env.CLAUDE_CODE_DISABLE_FILE_MENTIONS;
  const command = "/goal " + objective;
  let label;
  const blocks = claudeContent(command, files, { nativeCommand:true, onAttachments:s => {label=s;} });
  assert.equal(blocks.at(-1).text, command);
  assert.equal(blocks.at(-2).text, files.slice(0,3).map(f => '@"' + f.path + '"').join("\n"));
  assert.match(label,/原生引用 第 1–3 份.*仅路径 第 4–6 份/);
  const mentions = (files, options) => claudeContent("test", files, options).filter(b => b.text?.startsWith('@"'));
  assert.deepEqual(mentions(JSON.parse(JSON.stringify(files))), []);
  assert.deepEqual(mentions(files, { toolFree: true }), mentions(files));
  process.env.CLAUDE_CODE_DISABLE_FILE_MENTIONS = "1";
  assert.deepEqual(mentions(files), []);
});

test("H89-03 native image formats respect the owner, limits and actual client capability", t => {
  const add = uploads(t);
  const images = [
    add("photo.heic", "0000ftypheic"), add("photo.heif", "0000ftypmif1"),
    add("photo.avif", "0000ftypavif"), add("photo.bmp", bmp()),
    add("photo.tif", Buffer.from("49492a0008000000010006010300010000000200000000000000", "hex")),
  ];
  const types = ["image/heic", "image/heif", "image/avif", "image/bmp", "image/tiff"];
  let summary;
  const direct = claudeContent("check", images, { onAttachments: s => { summary = s; } }).filter(x => x.type === "image");
  assert.deepEqual(direct.map(x => x.source.media_type), types);
  assert.deepEqual(direct.map(x => Buffer.from(x.source.data, "base64")), images.map(f => fs.readFileSync(f.path)));
  assert.match(summary, /原生图片，可能转码/);
  const acp = antigravityContent("check", images, { promptCapabilities: caps }).slice(1);
  assert.deepEqual(acp.map(x => x.mimeType), types);
  assert.deepEqual(acp.map(x => Buffer.from(x.data, "base64")), images.map(f => fs.readFileSync(f.path)));
  assert.equal(claudeContent("check", images, { maxImages: 1 }).filter(x => x.type === "image").length, 1);
  for (const file of images) {
    const untrusted = JSON.parse(JSON.stringify(file));
    assert.equal(claudeContent("check", [untrusted]).some(x => x.type === "image"), false);
    assert.equal(antigravityContent("check", [untrusted], { promptCapabilities: caps })[1].type, "resource_link");
  }
  assert.equal(antigravityContent("check", images, { promptCapabilities: { ...caps, image: false } })
    .filter(x => x.type === "resource_link").length, images.length);
  assert.deepEqual(protocol.inputItems({ attachments: images }, "check").filter(x => x.type === "localImage")
    .map(x => x.path), [images[3].path]);
});

test("H89-04 Claude text references follow images, commands stay last and /btw never grants extra tools", t => {
  const add = uploads(t);
  const file = add("含 空格.py", "print('FIXTURE_89_TEXT')");
  const photo = add("pic.bmp", bmp());
  const doc = add("scan.pdf", "%PDF-1.7\nFIXTURE_89_PDF");
  const binary = add("raw.docx", "PK\0opaque");
  const old = process.env.CLAUDE_CODE_DISABLE_FILE_MENTIONS;
  t.after(() => {
    if (old == null) delete process.env.CLAUDE_CODE_DISABLE_FILE_MENTIONS;
    else process.env.CLAUDE_CODE_DISABLE_FILE_MENTIONS = old;
  });
  delete process.env.CLAUDE_CODE_DISABLE_FILE_MENTIONS;
  for (const nativeCommand of [false, true]) {
    let note;
    const input = nativeCommand ? "/goal check" : "check";
    const message = claudeContent(input, [file, doc, binary, photo], {
      toolFree: !nativeCommand, nativeCommand, onAttachments: s => { note = s; },
    });
    assert.ok(message.every(x => !x.text?.includes("FIXTURE_89")));
    assert.deepEqual(message.filter(b => b.type === "document").map(x => Buffer.from(x.source.data, "base64")),
      [fs.readFileSync(doc.path)]);
    assert.equal(message.at(nativeCommand ? -3 : -2).type, "image");
    assert.equal(message.at(nativeCommand ? -2 : -1).text, '@"' + file.path + '"');
    if (nativeCommand) assert.equal(message.at(-1).text, input);
    assert.equal(note.includes("没有文件读取工具"), !nativeCommand);
    assert.match(note, /原生引用.*原生文档.*仅路径.*可能转码/);
  }
  process.env.CLAUDE_CODE_DISABLE_FILE_MENTIONS = "1";
  let summary;
  const disabled = claudeContent("check", [file], { toolFree: true, onAttachments: s => { summary = s; } });
  assert.ok(disabled.every(b => !b.text?.includes('@"') && !b.text?.includes("FIXTURE_89")));
  assert.match(summary, /仅路径.*\nClaude 插问没有文件读取工具/);
});

test("H89-04 only an authenticated terminal mention opts into CLI expansion, including steer", t => {
  const add = uploads(t);
  const old = process.env.CLAUDE_CODE_DISABLE_FILE_MENTIONS;
  t.after(() => {
    if (old == null) delete process.env.CLAUDE_CODE_DISABLE_FILE_MENTIONS;
    else process.env.CLAUDE_CODE_DISABLE_FILE_MENTIONS = old;
  });
  delete process.env.CLAUDE_CODE_DISABLE_FILE_MENTIONS;
  const file = add("notes.txt", "selected text fixture");
  const raw = '/compact leave this literal\n@"other.txt"';
  const messages = [];
  const cli = new ClaudeCliClient({ command:"claude", cwd:os.tmpdir() });
  cli.write = packet => messages.push(packet);
  const packet = claudeContent(raw, [file], { toolFree:true });
  cli.sendInput(packet);
  assert.equal(messages[0].client_composed, false);
  assert.equal(messages[0].message.content.at(-1).text, '@"' + file.path + '"');
  assert.equal(messages[0].message.content[0].text, raw);
  assert.doesNotMatch(JSON.stringify(messages[0]), /selected text fixture/);
  cli.initialized = cli.turnActive = true;
  cli.steer(packet);
  assert.equal(messages[1].priority, "next");
  assert.equal(messages[1].client_composed, false);
  for (const input of [raw, [{type:"text",text:'@"' + file.path + '"'}], [...packet],
      JSON.parse(JSON.stringify(packet)), claudeContent(raw, [JSON.parse(JSON.stringify(file))])]) {
    cli.sendInput(input);
    assert.equal(messages.at(-1).client_composed, true);
  }
  const replaced = claudeContent(raw,[file]);
  replaced[replaced.length - 1] = {type:"text",text:"/compact"};
  cli.sendInput(replaced);
  assert.equal(messages.at(-1).client_composed, true);
  const count = messages.length;
  fs.writeFileSync(file.path, "replaced between planning and submission");
  assert.throws(() => cli.sendInput(packet), {code:"SIDE_INPUT"});
  assert.equal(messages.length, count);
});

test("H87-04 invalidated uploads cannot be sent from a queued reference, including images and text", t => {
  const add = uploads(t);
  for (const file of [add("x.ogg","OggS\0voice"), add("x.txt","before"), add("x.bmp", bmp())]) {
    fs.writeFileSync(file.path, "different bytes after capture");
    const check = { code: "SIDE_INPUT" };
    assert.throws(() => claudeContent("test", [file]),check);
    assert.throws(() => antigravityContent("test", [file], { promptCapabilities:caps }),check);
    assert.throws(() => protocol.inputItems({attachments:[file]}, "test", { audio:true }),check);
  }
});

test("H87-04 receipts label actual transport, retain selection order and keep anonymous batches small", () => {
  const a = { path: "/temporary/1", fileName: "<at id=all>@群</at>\n测试.txt" };
  const b = { path: "/temporary/2", fileName: "会议.ogg" };
  const c = { path: "/temporary/3", fileName: "表格.xlsx" };
  const modes = new Map([[b,"原生音频"]]);
  const label = attachmentSummary([a,b,c],modes,{notes:[{path:a.path,text:"private text"}]});
  assert.match(label, /测试.txt（仅路径）.*会议.ogg（原生音频）.*表格.xlsx（仅路径）/);
  assert.doesNotMatch(label,/private text|<|@|temporary|\n|已读取|已理解/);
  assert.match(attachmentSummary([b,c,b,a,c],modes),/原生音频 第 1,3 份.*仅路径 第 2,4,5 份/);
  assert.ok(attachmentSummary(Array(10000).fill(c),modes).length<80);
  assert.equal(attachmentSummary([],modes),"");
});
