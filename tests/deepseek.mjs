#!/usr/bin/env node
import fs from "fs";
import path from "path";
import vm from "vm";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function loadModule(relPath, extraScope = {}) {
    const filePath = path.join(__dirname, relPath);
    let code = fs.readFileSync(filePath, "utf8");
    code = code.replace(/^\s*\.(import|pragma)\s+.*$/gm, "");
    const sandbox = { console, ...extraScope };
    vm.createContext(sandbox);
    vm.runInContext(code, sandbox);
    return sandbox;
}

const requests = [];
class FakeXHR {
    static DONE = 4;
    constructor() { this.headers = {}; this.readyState = 0; }
    open(method, url) { this.method = method; this.url = url; this.readyState = 1; }
    setRequestHeader(k, v) { this.headers[k] = v; }
    send(body) { this.body = body; requests.push(this); }
    respond(status, body) {
        this.status = status;
        this.responseText = body;
        this.readyState = 4;
        if (this.onreadystatechange) this.onreadystatechange();
    }
}

const Utils = loadModule("../package/contents/ui/utils.js");
const i18n = (s, a, b) => String(s)
    .replace(/%1/g, a === undefined ? "" : String(a))
    .replace(/%2/g, b === undefined ? "" : String(b));

const STT = loadModule("../package/contents/ui/sttAdapters/openai_transcriptions.js", {
    Utils,
    XMLHttpRequest: FakeXHR,
    Uint8Array,
    ArrayBuffer,
    i18n
});

const Stt = loadModule("../package/contents/ui/stt.js", {
    SttAdapters: { get() { return null; }, list() { return []; } },
    i18n
});
const OpenAIAdapter = loadModule("../package/contents/ui/adapters/openai.js");

let failed = 0;
function eq(actual, expected, msg) {
    const a = JSON.stringify(actual);
    const e = JSON.stringify(expected);
    if (a !== e) {
        failed++;
        console.error("FAIL", msg, "\n  expected:", e, "\n  actual:  ", a);
    }
}
function ok(cond, msg) {
    if (!cond) {
        failed++;
        console.error("FAIL", msg);
    }
}

// Provider presets: DeepSeek is available without removing the other AIs.
const sttDeepSeek = Stt.providerPresets().find(p => p.name === "DeepSeek");
ok(sttDeepSeek, "DeepSeek STT preset exists");
eq(sttDeepSeek.url, "https://api.deepseek.com/v1", "DeepSeek STT URL");
eq(sttDeepSeek.model, "deepseek-asr", "DeepSeek STT sentinel model");
ok(Stt.providerPresets().some(p => p.name === "OpenAI"), "OpenAI STT preset retained");
ok(Stt.providerPresets().some(p => p.name === "OpenRouter"), "OpenRouter STT preset retained");

// Chat preset carries a default model so selecting DeepSeek + saving a key is
// enough to start chatting.
const deepSeekChat = OpenAIAdapter.presets.find(p => p.name === "DeepSeek");
ok(deepSeekChat, "DeepSeek chat preset exists");
eq(deepSeekChat.url, "https://api.deepseek.com/v1", "DeepSeek chat URL");
eq(deepSeekChat.defaultModel, "deepseek-flash", "DeepSeek chat default model");
ok(OpenAIAdapter.presets.some(p => p.name === "OpenAI"), "OpenAI chat preset retained");

// URL and host helpers.
eq(Utils.isDeepSeekEndpoint("https://api.deepseek.com/v1"), true, "DeepSeek endpoint detected");
eq(Utils.isDeepSeekProvider("DeepSeek", ""), true, "DeepSeek provider name detected");
eq(Utils.deepSeekToolUrl("https://api.deepseek.com/v1", "asr"), "https://api.deepseek.com/v1/tools/asr", "ASR tool URL");
eq(Utils.deepSeekToolUrl("https://api.deepseek.com", "tts"), "https://api.deepseek.com/v1/tools/tts", "TTS tool URL from bare host");

// Model listing does not hit DeepSeek's chat-only /models list.
{
    const before = requests.length;
    let models = null;
    STT.fetchModels("https://api.deepseek.com/v1", "key", (err, list) => {
        ok(!err, "DeepSeek STT model listing succeeds");
        models = list;
    });
    eq(models, ["deepseek-asr"], "DeepSeek STT model listing");
    eq(requests.length, before, "DeepSeek STT model listing makes no HTTP request");
}

// DeepSeek ASR uses multipart upload to /v1/tools/asr and returns {text}.
{
    const wav = Buffer.from("RIFFxxxxWAVEfmt ");
    let result = null;
    let error = null;
    STT.transcribe({
        endpoint: "https://api.deepseek.com/v1",
        providerName: "DeepSeek",
        apiKey: "ds-test-key",
        model: "deepseek-asr",
        audioBase64: wav.toString("base64"),
        format: "wav",
        language: "zh",
        callback: (err, res) => { error = err; result = res; }
    });
    const req = requests[requests.length - 1];
    ok(req, "DeepSeek ASR request was sent");
    eq(req.method, "POST", "DeepSeek ASR method");
    eq(req.url, "https://api.deepseek.com/v1/tools/asr", "DeepSeek ASR URL");
    ok(/^multipart\/form-data; boundary=/.test(req.headers["Content-Type"]), "DeepSeek ASR multipart content type");
    eq(req.headers["Authorization"], "Bearer ds-test-key", "DeepSeek ASR auth header");
    ok(req.body instanceof ArrayBuffer, "DeepSeek ASR body is an ArrayBuffer");
    const bytes = Buffer.from(new Uint8Array(req.body));
    ok(bytes.includes(wav), "DeepSeek ASR body contains the audio bytes");
    ok(bytes.toString("latin1").includes('name="file"'), "DeepSeek ASR multipart file field");
    ok(!bytes.toString("latin1").includes("model"), "DeepSeek ASR does not send a model");
    req.respond(200, '{"request_id":"r","text":"你好世界","duration_ms":12}');
    ok(!error, "DeepSeek ASR response succeeds");
    eq(result, { text: "你好世界" }, "DeepSeek ASR transcript");
}

// DeepSeek ASR error messages surface the server detail.
{
    let error = null;
    STT.transcribe({
        endpoint: "https://api.deepseek.com/v1",
        apiKey: "bad",
        audioBase64: Buffer.from("abc").toString("base64"),
        format: "wav",
        callback: (err) => { error = err; }
    });
    const req = requests[requests.length - 1];
    req.respond(401, '{"error":{"message":"Invalid API key"}}');
    ok(error && error.includes("Invalid API key"), "DeepSeek ASR error detail surfaced");
}

if (failed > 0) {
    console.error(`deepseek: ${failed} failure(s)`);
    process.exit(1);
}
console.log("deepseek: ok");
