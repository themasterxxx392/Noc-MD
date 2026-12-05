import fetch from "node-fetch";
import * as cheerio from "cheerio";
import fs from "fs";
import os from "os";
import path from "path";
import { pipeline } from "stream/promises";

const HEADERS = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
    "Referer": "https://turvexa.ir/"
};

const TIMEOUT_MS = 20000;
const DOWNLOAD_TIMEOUT_MS = 120000;
const MAX_SIZE = 1024 * 1024 * 1024;
const RETRY_STATUS = new Set([429, 502, 503, 504]);
const MAX_RETRIES = 4;

const processedMessages = new Set();
const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

function fetchWithTimeout(url, options = {}, timeoutMs = TIMEOUT_MS) {
    const controller = new AbortController();
    const id = setTimeout(() => controller.abort(), timeoutMs);
    return fetch(url, {
        ...options,
        headers: { ...HEADERS, ...(options.headers || {}) },
        signal: controller.signal
    }).finally(() => clearTimeout(id));
}

async function fetchWithRetry(url, options = {}, timeoutMs = TIMEOUT_MS) {
    for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
        try {
            const res = await fetchWithTimeout(url, options, timeoutMs);
            if (!RETRY_STATUS.has(res.status) || attempt === MAX_RETRIES) return res;

            try { res.body?.destroy?.(); } catch (e) {}

            const retryAfter = parseInt(res.headers.get('retry-after') || '0', 10);
            const wait = retryAfter > 0 ? Math.min(retryAfter, 15) * 1000 : Math.min(2000 * 2 ** attempt, 15000);
            await sleep(wait);
        } catch (err) {
            if (attempt === MAX_RETRIES) throw err;
            await sleep(Math.min(2000 * 2 ** attempt, 15000));
        }
    }
}

function buildMp4FileName(rawName, directUrl) {
    const clean = String(rawName || '').trim().replace(/[\\/:*?"<>|]/g, '_');
    if (clean) {
        return clean.replace(/\.[a-z0-9]{1,8}$/i, '') + '.mp4';
    }
    try {
        const fromUrl = decodeURIComponent(directUrl.split('?')[0].split('/').pop() || '').replace(/[\\/:*?"<>|]/g, '_');
        if (fromUrl) {
            return fromUrl.replace(/\.[a-z0-9]{1,8}$/i, '') + '.mp4';
        }
    } catch {}
    return 'video_turvexa.mp4';
}

let handler = async (m, { conn, text, usedPrefix, command }) => {
    const chatId = m.key?.remoteJid || m.chat;
    const msgId = m.key?.id;

    if (!text || !text.includes('turvexa.ir')) {
        return conn.sendMessage(chatId, { text: `⚠️ *Ingresa un enlace válido de Turvexa.*\n\n*Ejemplo:* ${usedPrefix + command} https://turvexa.ir/dl/` }, { quoted: m });
    }

    if (processedMessages.has(msgId)) return;
    processedMessages.add(msgId);
    setTimeout(() => processedMessages.delete(msgId), 60000);

    let tmpPath = null;

    try {
        await m.react('🕒');
        const url = text.trim();

        const response = await fetchWithRetry(url);
        if (!response.ok) throw new Error(`No se pudo acceder a la página de descarga (código ${response.status}).`);

        const html = await response.text();
        const $ = cheerio.load(html);

        let directVideoUrl = null;

        const downloadBtnHref = $('a.btn-secondary, a[href*="/download"]').attr('href');
        if (downloadBtnHref) {
            directVideoUrl = downloadBtnHref;
        }

        if (!directVideoUrl) {
            $('video').each((_, el) => {
                const src = $(el).attr('src') || $(el).attr('data-src');
                if (src) directVideoUrl = src;
            });
        }

        if (!directVideoUrl) {
            await m.react('✖️');
            return conn.sendMessage(chatId, { text: '❌ No se pudo encontrar el enlace directo del video en esa página.' }, { quoted: m });
        }

        if (directVideoUrl.startsWith('/')) {
            const urlObj = new URL(url);
            directVideoUrl = `${urlObj.protocol}//${urlObj.host}${directVideoUrl}`;
        }

        const titleAttr = $('video source').attr('title') || $('h1, h2').first().text().trim();
        const originalName = buildMp4FileName(titleAttr, directVideoUrl);

        await conn.sendMessage(chatId, { text: '⚡ Descargando...' }, { quoted: m });

        const videoRes = await fetchWithRetry(directVideoUrl, {}, DOWNLOAD_TIMEOUT_MS);

        if (!videoRes.ok) {
            await m.react('✖️');
            const msg = videoRes.status === 503
                ? '❌ El servidor de Turvexa está saturado en este momento (503). Ya reintenté varias veces, prueba de nuevo en unos minutos.'
                : `❌ No se pudo descargar el video (código ${videoRes.status}).`;
            return conn.sendMessage(chatId, { text: msg }, { quoted: m });
        }

        const contentType = videoRes.headers.get('content-type') || '';
        if (contentType.includes('text/html')) {
            try { videoRes.body?.destroy?.(); } catch (e) {}
            await m.react('✖️');
            return conn.sendMessage(chatId, { text: '❌ El servidor devolvió una página en vez del video (el link puede haber expirado).' }, { quoted: m });
        }

        const declaredSize = parseInt(videoRes.headers.get('content-length') || '0', 10);
        if (declaredSize && declaredSize > MAX_SIZE) {
            try { videoRes.body?.destroy?.(); } catch (e) {}
            await m.react('✖️');
            return conn.sendMessage(chatId, { text: `❌ El video pesa ${(declaredSize / 1024 / 1024).toFixed(1)}MB, supera el límite de ${MAX_SIZE / 1024 / 1024}MB.` }, { quoted: m });
        }

        if (!videoRes.body) {
            await m.react('✖️');
            return conn.sendMessage(chatId, { text: '❌ No se pudo leer el flujo de descarga del video.' }, { quoted: m });
        }

        tmpPath = path.join(os.tmpdir(), `tvx_${Date.now()}_${Math.random().toString(36).slice(2, 8)}_${originalName}`);

        let recibido = 0;
        await pipeline(
            videoRes.body,
            async function* (source) {
                for await (const chunk of source) {
                    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
                    recibido += buf.length;
                    if (recibido > MAX_SIZE) {
                        throw new Error('MAX_SIZE');
                    }
                    yield buf;
                }
            },
            fs.createWriteStream(tmpPath)
        );

        const realSize = fs.existsSync(tmpPath) ? fs.statSync(tmpPath).size : recibido;

        if (realSize < 5000) {
            await m.react('✖️');
            return conn.sendMessage(chatId, { text: '❌ El archivo obtenido está vacío o es inválido (0 KB).' }, { quoted: m });
        }

        if (realSize > MAX_SIZE) {
            await m.react('✖️');
            return conn.sendMessage(chatId, { text: `❌ El video supera el límite de ${MAX_SIZE / 1024 / 1024}MB.` }, { quoted: m });
        }

        await conn.sendMessage(chatId, {
            document: { url: tmpPath },
            mimetype: 'video/mp4',
            fileName: originalName
        }, { quoted: m });

        await m.react('✔️');

    } catch (err) {
        console.error(err);
        await m.react('✖️');
        if (err.message === 'MAX_SIZE') {
            return conn.sendMessage(chatId, { text: `❌ El video supera el límite de ${MAX_SIZE / 1024 / 1024}MB.` }, { quoted: m });
        }
        if (err.name === 'AbortError') {
            return conn.sendMessage(chatId, { text: '❌ Tiempo de espera agotado al procesar el enlace.' }, { quoted: m });
        }
        return conn.sendMessage(chatId, { text: `❌ Ocurrió un error al procesar el enlace:\n${err.message}` }, { quoted: m });
    } finally {
        if (tmpPath) {
            fs.promises.unlink(tmpPath).catch(() => {});
        }
    }
};

handler.help = ['turvexa'];
handler.command = ['turvexa'];
handler.tags = ['downloader'];

export default handler;
                 
