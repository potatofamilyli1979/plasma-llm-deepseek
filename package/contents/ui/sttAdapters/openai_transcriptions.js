/*
    SPDX-FileCopyrightText: 2026 Joshua Roman
    SPDX-License-Identifier: GPL-2.0-or-later
*/

// OpenAI-compatible / OpenRouter speech-to-text via POST /audio/transcriptions
// using JSON body with base64 input_audio (OpenRouter STT shape; also works
// with other gateways that accept the same wire format).

.import "../utils.js" as Utils

var id = "openai_transcriptions";
var displayName = "OpenAI-compatible transcriptions";
var transport = "http";

function isConfigured(conn) {
    if (!conn || !conn.enabled)
        return false;
    if (!conn.endpoint || String(conn.endpoint).length === 0)
        return false;
    // DeepSeek ASR has no model parameter; the sentinel model is optional.
    if (!isDeepSeekEndpoint(conn.endpoint)
            && (!conn.model || String(conn.model).length === 0))
        return false;
    return true;
}

// OpenRouter app attribution (see applyOpenRouterAttribution in utils.js for
// the explicit-true opt-out rule). Model listing calls setHeaders without
// opts and stays unattributed.
function setHeaders(xhr, apiKey, endpoint, opts) {
    xhr.setRequestHeader("Content-Type", "application/json");
    if (apiKey && apiKey.length > 0) {
        xhr.setRequestHeader("Authorization", "Bearer " + apiKey);
    }
    Utils.applyOpenRouterAttribution(xhr, opts, endpoint);
}

function hostOf(endpoint) {
    return Utils.hostOf(endpoint);
}

function isOpenAiHost(endpoint) {
    var h = hostOf(endpoint);
    return h === "api.openai.com" || h === "openai.com";
}

function isDeepSeekEndpoint(endpoint) {
    var h = hostOf(endpoint);
    return h === "api.deepseek.com" || h === "deepseek.com" ||
           (h.length > 12 && h.slice(-12) === ".deepseek.com");
}

function deepSeekToolUrl(endpoint, tool) {
    var base = String(endpoint || "").replace(/\/+$/, "");
    if (/\/tools\/(asr|tts)$/i.test(base))
        return base;
    if (!/\/v1$/i.test(base))
        base += "/v1";
    return base + "/tools/" + tool;
}

function knownDeepSeekSttModels() {
    return ["deepseek-asr"];
}

function parseModelIds(responseText) {
    var response = JSON.parse(responseText);
    var models = [];
    if (response && response.data) {
        for (var i = 0; i < response.data.length; i++) {
            if (response.data[i] && response.data[i].id)
                models.push(response.data[i].id);
        }
    }
    return models;
}

function knownOpenAiSttModels() {
    return [
        "gpt-transcribe",
        "gpt-4o-transcribe",
        "gpt-4o-mini-transcribe",
        "whisper-1"
    ];
}

/**
 * List STT models. OpenRouter requires output_modalities=transcription;
 * default GET /models omits whisper/gpt-transcribe entirely.
 *
 * Strategy:
 *  1) Try /models?output_modalities=transcription (OpenRouter and any host that supports it)
 *  2) Fall back to plain /models
 *  3) Seed known OpenAI STT ids if still empty and host is OpenAI
 */
function fetchModels(endpoint, apiKey, callback) {
    callback = callback || function() {};
    var base = (endpoint || "").replace(/\/+$/, "");
    if (!base) {
        callback(i18n("STT endpoint is not configured"), null);
        return;
    }
    // DeepSeek exposes no speech-model list; /models only returns chat models.
    if (isDeepSeekEndpoint(base)) {
        callback(null, knownDeepSeekSttModels(), 200);
        return;
    }

    function getJson(url, onDone) {
        var xhr = new XMLHttpRequest();
        xhr.open("GET", url);
        xhr.timeout = 30000;
        setHeaders(xhr, apiKey);
        xhr.ontimeout = function() { onDone(i18n("Request timed out after 30 seconds"), null, 0); };
        xhr.onreadystatechange = function() {
            if (xhr.readyState !== XMLHttpRequest.DONE)
                return;
            if (xhr.status >= 200 && xhr.status < 300) {
                try {
                    onDone(null, parseModelIds(xhr.responseText), xhr.status);
                } catch (e) {
                    onDone(i18n("Failed to parse models: %1", e.message || String(e)), null, xhr.status);
                }
            } else {
                onDone(i18n("Failed to fetch models: HTTP %1", xhr.status), null, xhr.status);
            }
        };
        try {
            xhr.send();
        } catch (sendErr) {
            onDone(i18n("Model list request failed: %1", sendErr.message || String(sendErr)), null, 0);
        }
    }

    var transcriptionUrl = base + "/models?output_modalities=transcription";
    var plainUrl = base + "/models";

    getJson(transcriptionUrl, function(err, models, status) {
        if (!err && models && models.length > 0) {
            callback(null, models, status);
            return;
        }
        // OpenRouter: empty/error on plain list still won't include STT; try plain anyway for other hosts.
        getJson(plainUrl, function(err2, models2, status2) {
            if (!err2 && models2 && models2.length > 0) {
                callback(null, models2, status2);
                return;
            }
            if (isOpenAiHost(endpoint)) {
                callback(null, knownOpenAiSttModels(), 200);
                return;
            }
            // Prefer the transcription-query error if both failed.
            if (err && (!models2 || models2.length === 0))
                callback(err, null, status || status2);
            else if (err2)
                callback(err2, null, status2);
            else
                callback(i18n("No STT models returned"), null, status2 || status);
        });
    });
}

/**
 * Transcribe base64-encoded audio.
 * @param {object} opts
 * @param {string} opts.endpoint  Base URL ending in /v1 (or provider root)
 * @param {string} opts.apiKey
 * @param {string} opts.model
 * @param {string} opts.audioBase64  Raw base64 (no data: URI prefix)
 * @param {string} opts.format       e.g. wav, mp3, ogg, webm, m4a, flac
 * @param {string} [opts.language]   Optional ISO-639-1 code
 * @param {function} opts.callback   function(err, result) result = { text }
 */
function transcribe(opts) {
    var callback = opts.callback || function() {};
    var endpoint = (opts.endpoint || "").replace(/\/+$/, "");
    if (!endpoint) {
        callback(i18n("STT endpoint is not configured"), null);
        return;
    }
    if (!opts.audioBase64 || opts.audioBase64.length === 0) {
        callback(i18n("No audio data to transcribe"), null);
        return;
    }
    if (isDeepSeekEndpoint(endpoint)) {
        transcribeDeepSeek(opts, endpoint, callback);
        return;
    }
    if (!opts.model || String(opts.model).length === 0) {
        callback(i18n("STT model is not configured"), null);
        return;
    }

    var xhr = new XMLHttpRequest();
    var url = endpoint + "/audio/transcriptions";
    xhr.open("POST", url);
    xhr.timeout = 90000;
    setHeaders(xhr, opts.apiKey, endpoint, opts);

    var body = {
        model: opts.model,
        input_audio: {
            data: opts.audioBase64,
            format: opts.format || "wav"
        }
    };
    if (opts.language && String(opts.language).trim().length > 0) {
        body.language = String(opts.language).trim();
    }

    xhr.ontimeout = function() {
        callback(i18n("Speech-to-text request timed out"), null);
    };

    xhr.onreadystatechange = function() {
        if (xhr.readyState !== XMLHttpRequest.DONE)
            return;
        if (xhr.status >= 200 && xhr.status < 300) {
            try {
                var response = JSON.parse(xhr.responseText);
                var text = (response && typeof response.text === "string") ? response.text : "";
                callback(null, { text: text });
            } catch (e) {
                callback(i18n("Failed to parse STT response: %1", e.message || String(e)), null);
            }
            return;
        }
        var detail = "";
        try {
            var errObj = JSON.parse(xhr.responseText);
            if (errObj && errObj.error) {
                if (typeof errObj.error === "string")
                    detail = errObj.error;
                else if (errObj.error.message)
                    detail = errObj.error.message;
            } else if (errObj && errObj.message) {
                detail = errObj.message;
            }
        } catch (e2) {
            detail = (xhr.responseText || "").substring(0, 240);
        }
        if (detail)
            callback(i18n("STT failed (HTTP %1): %2", xhr.status, detail), null);
        else
            callback(i18n("STT failed (HTTP %1)", xhr.status), null);
    };

    try {
        xhr.send(JSON.stringify(body));
    } catch (sendErr) {
        callback(i18n("STT request failed: %1", sendErr.message || String(sendErr)), null);
    }
}

var BASE64_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
var _base64Lookup = null;

function base64Value(ch) {
    if (!_base64Lookup) {
        _base64Lookup = {};
        for (var i = 0; i < BASE64_CHARS.length; i++)
            _base64Lookup[BASE64_CHARS.charAt(i)] = i;
    }
    var v = _base64Lookup[ch];
    return v === undefined ? -1 : v;
}

function base64ToBytes(b64) {
    var s = String(b64 || "").replace(/[^A-Za-z0-9+/=]/g, "");
    if (!s.length)
        return new Uint8Array(0);
    var padding = 0;
    if (s.charAt(s.length - 1) === "=") padding++;
    if (s.charAt(s.length - 2) === "=") padding++;
    var outLen = Math.floor(s.length * 3 / 4) - padding;
    if (outLen < 0) outLen = 0;
    var out = new Uint8Array(outLen);
    var outIdx = 0;
    for (var i = 0; i < s.length; i += 4) {
        var c0 = base64Value(s.charAt(i));
        var c1 = base64Value(s.charAt(i + 1));
        var c2 = base64Value(s.charAt(i + 2));
        var c3 = base64Value(s.charAt(i + 3));
        if (c0 < 0 || c1 < 0) continue;
        if (c2 < 0) c2 = 0;
        if (c3 < 0) c3 = 0;
        var n = (c0 << 18) | (c1 << 12) | (c2 << 6) | c3;
        if (outIdx < outLen) out[outIdx++] = (n >> 16) & 255;
        if (outIdx < outLen) out[outIdx++] = (n >> 8) & 255;
        if (outIdx < outLen) out[outIdx++] = n & 255;
    }
    return out;
}

function asciiBytes(str) {
    var out = new Uint8Array(str.length);
    for (var i = 0; i < str.length; i++)
        out[i] = str.charCodeAt(i) & 255;
    return out;
}

function buildMultipartAudioBody(audioBytes, filename, mimeType, boundary) {
    var head = "--" + boundary + "\r\n"
        + "Content-Disposition: form-data; name=\"file\"; filename=\"" + filename + "\"\r\n"
        + "Content-Type: " + mimeType + "\r\n\r\n";
    var tail = "\r\n--" + boundary + "--\r\n";
    var headBytes = asciiBytes(head);
    var tailBytes = asciiBytes(tail);
    var body = new Uint8Array(headBytes.length + audioBytes.length + tailBytes.length);
    body.set(headBytes, 0);
    body.set(audioBytes, headBytes.length);
    body.set(tailBytes, headBytes.length + audioBytes.length);
    return body;
}

/**
 * DeepSeek speech-to-text (POST /v1/tools/asr).
 *
 * DeepSeek takes a multipart/form-data upload in a `file` field (16-bit PCM
 * WAV or Ogg Opus), has no model/language parameters, and returns
 * { request_id, text, duration_ms }. QML's XMLHttpRequest supports
 * ArrayBuffer bodies, so the request is assembled as raw multipart bytes.
 */
function transcribeDeepSeek(opts, endpoint, callback) {
    if (typeof Uint8Array === "undefined" || typeof ArrayBuffer === "undefined") {
        callback(i18n("This QML runtime cannot upload binary audio"), null);
        return;
    }

    var format = String(opts.format || "wav").toLowerCase();
    if (format === "wave") format = "wav";
    if (format === "mpeg" || format === "mpga") format = "mp3";
    var mimeType = "audio/wav";
    if (format === "ogg" || format === "opus") {
        format = "ogg";
        mimeType = "audio/ogg";
    } else if (format !== "wav") {
        mimeType = "audio/" + format;
    }

    var audioBytes;
    try {
        audioBytes = base64ToBytes(opts.audioBase64);
    } catch (decodeErr) {
        callback(i18n("Failed to decode audio: %1", decodeErr.message || String(decodeErr)), null);
        return;
    }
    if (!audioBytes || audioBytes.length === 0) {
        callback(i18n("No audio data to transcribe"), null);
        return;
    }

    var boundary = "----PlasmaLLMDeepSeek" + Date.now().toString(36)
        + Math.random().toString(36).substring(2, 10);
    var body = buildMultipartAudioBody(audioBytes, "audio." + format, mimeType, boundary);

    var xhr = new XMLHttpRequest();
    xhr.open("POST", deepSeekToolUrl(endpoint, "asr"));
    xhr.timeout = 300000;
    xhr.setRequestHeader("Content-Type", "multipart/form-data; boundary=" + boundary);
    if (opts.apiKey && String(opts.apiKey).length > 0)
        xhr.setRequestHeader("Authorization", "Bearer " + opts.apiKey);

    xhr.ontimeout = function() {
        callback(i18n("Speech-to-text request timed out"), null);
    };

    xhr.onreadystatechange = function() {
        if (xhr.readyState !== XMLHttpRequest.DONE)
            return;
        if (xhr.status >= 200 && xhr.status < 300) {
            try {
                var response = JSON.parse(xhr.responseText);
                var text = (response && typeof response.text === "string") ? response.text : "";
                callback(null, { text: text });
            } catch (e) {
                callback(i18n("Failed to parse STT response: %1", e.message || String(e)), null);
            }
            return;
        }
        var detail = "";
        try {
            var errObj = JSON.parse(xhr.responseText);
            if (errObj && errObj.error) {
                if (typeof errObj.error === "string")
                    detail = errObj.error;
                else if (errObj.error.message)
                    detail = errObj.error.message;
            } else if (errObj && errObj.message) {
                detail = errObj.message;
            }
        } catch (e2) {
            detail = (xhr.responseText || "").substring(0, 240);
        }
        if (detail)
            callback(i18n("STT failed (HTTP %1): %2", xhr.status, detail), null);
        else
            callback(i18n("STT failed (HTTP %1)", xhr.status), null);
    };

    try {
        xhr.send(body.buffer);
    } catch (sendErr) {
        callback(i18n("STT request failed: %1", sendErr.message || String(sendErr)), null);
    }
}
