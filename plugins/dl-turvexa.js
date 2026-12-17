import fetch from "node-fetch";
import * as cheerio from "cheerio";
import fs from "fs";
import os from "os";
import path from "path";
import { pipeline } from "stream/promises";
import { lookup, extension } from "mime-types";

const HEADERS = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
    "Referer": "https://turvexa.ir/"
};

const TIMEOUT_MS = 20000;
const DOWNLOAD_TIMEOUT_MS = 120000;
const IDLE_TIMEOUT_MS = 45000;
const MAX_SIZE = 1500 * 1024 * 1024;
const MAX_NAME_LENGTH = 120;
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

function sanitizeName(name) {
    return String(name || '')
        .replace(/[\\/:*?"<>|\x00-\x1f]/g, '_')
        .replace(/\s+/g, ' ')
        .trim();
}

function clampName(name) {
    if (name.length <= MAX_NAME_LENGTH) return name;
    const ext = path.extname(name);
    const base = name.slice(0, name.length - ext.length);
    return base.slice(0, MAX_NAME_LENGTH - ext.length) + ext;
}

function nameFromDisposition(header) {
    if (!header) return '';
    const star = header.match(/filename\*\s*=\s*(?:UTF-8|utf-8)?''([^;]+)/i);
    if (star) {
        try { return decodeURIComponent(star[1].trim()); } catch {}
    }
    const plain = header.match(/filename\s*=\s*"?([^";]+)"?/i);
    return plain ? plain[1].trim() : '';
}

function nameFromUrl(url) {
    try {
        return decodeURIComponent(new URL(url).pathname.split('/').pop() || '');
    } catch {
        return '';
    }
}

function hasExtension(name) {
    return /\.[a-z0-9]{1,8}$/i.test(name);
}

function resolveFileName(candidates, contentType) {
    const cleaned = candidates.map(sanitizeName).filter(Boolean);

    const withExt = cleaned.find(hasExtension);
    if (withExt) return clampName(withExt);

    const ct = (contentType || '').split(';')[0].trim().toLowerCase();
    const ext = ct && ct !== 'application/octet-stream' ? extension(ct) : false;
    const base = cleaned[0] || 'archivo_turvexa';

    return clampName(ext ? `${base}.${ext}` : base);
}

function resolveMime(fileName, contentType) {
    const byName = lookup(fileName);
    if (byName) return byName;

    const ct = (contentType || '').split(';')[0].trim().toLowerCase();
    if (ct && ct !== 'application/octet-stream' && ct !== 'binary/octet-stream') return ct;

    return 'application/octet-stream';
}

function formatBytes(bytes) {
    if (!bytes) return '0 B';
    const units = ['B', 'KB', 'MB', 'GB'];
    const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
    return `${(bytes / 1024 ** i).toFixed(i === 0 ? 0 : 2)} ${units[i]}`;
}

let handler = async (m, { conn, text, usedPrefix, command }) => {
    const chatId = m.key?.remoteJid || m.chat;
    const msgId = m.key?.id;
    const say = (t) => conn.sendMessage(chatId, { text: t }, { quoted: m });

    const linkMatch = (text || '').match(/https?:\/\/(?:www\.)?turvexa\.ir\/[^\s]+/i);
    if (!linkMatch) {
        return say(`_Ingresa un enlace válido de Turvexa._`);
    }

    if (processedMessages.has(msgId)) return;
    processedMessages.add(msgId);
    setTimeout(() => processedMessages.delete(msgId), 60000);

    let tmpPath = null;
    let idleTimer = null;

    try {
        await m.react('🕒');
        const pageUrl = linkMatch[0];

        const pageRes = await fetchWithRetry(pageUrl);
        if (!pageRes.ok) throw new Error(`No se pudo acceder a la página de descarga (código ${pageRes.status}).`);

        const pageType = (pageRes.headers.get('content-type') || '').toLowerCase();
        let fileRes = null;
        let pageTitles = [];

        if (!pageType.includes('text/html')) {
            fileRes = pageRes;
        } else {
            const html = await pageRes.text();
            const $ = cheerio.load(html);

            const href =
                $('a[href*="/download"]').first().attr('href') ||
                $('a[download]').first().attr('href') ||
                $('a.btn-secondary').first().attr('href') ||
                $('video source').first().attr('src') ||
                $('video').first().attr('src') ||
                $('video').first().attr('data-src');

            if (!href) {
                await m.react('✖️');
                return say('❌ No se pudo encontrar el enlace directo del archivo en esa página.');
            }

            let directUrl;
            try {
                directUrl = new URL(href, pageUrl).href;
            } catch {
                await m.react('✖️');
                return say('❌ El enlace de descarga encontrado no es válido.');
            }

            pageTitles = [
                $('video source').first().attr('title'),
                $('h1, h2').first().text().trim(),
                $('meta[property="og:title"]').attr('content')
            ];

            fileRes = await fetchWithRetry(directUrl, { headers: { Referer: pageUrl } }, DOWNLOAD_TIMEOUT_MS);
            pageTitles.push(nameFromUrl(directUrl));
        }

        if (!fileRes.ok) {
            await m.react('✖️');
            const msg = fileRes.status === 503
                ? '❌ El servidor de Turvexa está saturado en este momento (503). Ya reintenté varias veces, prueba de nuevo en unos minutos.'
                : `❌ No se pudo descargar el archivo (código ${fileRes.status}).`;
            return say(msg);
        }

        const contentType = fileRes.headers.get('content-type') || '';
        const dispositionName = nameFromDisposition(fileRes.headers.get('content-disposition'));
        const fileName = resolveFileName([dispositionName, ...pageTitles], contentType);

        if (contentType.toLowerCase().includes('text/html') && !/\.html?$/i.test(fileName)) {
            try { fileRes.body?.destroy?.(); } catch (e) {}
            await m.react('✖️');
            return say('❌ El servidor devolvió una página en vez del archivo (el link puede haber expirado).');
        }

        const declaredSize = parseInt(fileRes.headers.get('content-length') || '0', 10);
        if (declaredSize && declaredSize > MAX_SIZE) {
            try { fileRes.body?.destroy?.(); } catch (e) {}
            await m.react('✖️');
            return say(`❌ El archivo pesa ${formatBytes(declaredSize)}, supera el límite de ${formatBytes(MAX_SIZE)}.`);
        }

        if (!fileRes.body) {
            await m.react('✖️');
            return say('❌ No se pudo leer el flujo de descarga del archivo.');
        }

        await say(`⚡ Descargando: \`${fileName.replace('. ', '.')}\`${declaredSize ? ` (*${formatBytes(declaredSize)}*)` : ''}`);

        const safeExt = (path.extname(fileName) || '').replace(/[^.a-z0-9]/gi, '').slice(0, 10);
        tmpPath = path.join(os.tmpdir(), `tvx_${Date.now()}_${Math.random().toString(36).slice(2, 8)}${safeExt}`);

        const armIdle = () => {
            clearTimeout(idleTimer);
            idleTimer = setTimeout(() => {
                try { fileRes.body.destroy(new Error('IDLE')); } catch (e) {}
            }, IDLE_TIMEOUT_MS);
        };
        armIdle();

        let recibido = 0;
        await pipeline(
            fileRes.body,
            async function* (source) {
                for await (const chunk of source) {
                    armIdle();
                    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
                    recibido += buf.length;
                    if (recibido > MAX_SIZE) throw new Error('MAX_SIZE');
                    yield buf;
                }
            },
            fs.createWriteStream(tmpPath)
        );
        clearTimeout(idleTimer);

        const realSize = fs.existsSync(tmpPath) ? fs.statSync(tmpPath).size : recibido;

        if (realSize === 0) {
            await m.react('✖️');
            return say('❌ El archivo obtenido está vacío (0 KB).');
        }

        const wasEncoded = !!fileRes.headers.get('content-encoding');
        if (!wasEncoded && declaredSize && realSize < declaredSize) {
            await m.react('✖️');
            return say(`❌ La descarga quedó incompleta (${formatBytes(realSize)} de ${formatBytes(declaredSize)}). Intenta de nuevo.`);
        }

        await conn.sendMessage(chatId, {
            document: { url: tmpPath },
            mimetype: resolveMime(fileName, contentType),
            fileName
        }, { quoted: m });

        await m.react('✔️');

    } catch (err) {
        console.error(err);
        await m.react('✖️');
        if (err.message === 'MAX_SIZE') {
            return say(`❌ El archivo supera el límite de ${formatBytes(MAX_SIZE)}.`);
        }
        if (err.message === 'IDLE') {
            return say('❌ La descarga se detuvo: el servidor dejó de enviar datos. Intenta de nuevo.');
        }
        if (err.name === 'AbortError') {
            return say('❌ Tiempo de espera agotado al procesar el enlace.');
        }
        return say(`❌ Ocurrió un error al procesar el enlace:\n${err.message}`);
    } finally {
        clearTimeout(idleTimer);
        if (tmpPath) {
            fs.promises.unlink(tmpPath).catch(() => {});
        }
    }
};

handler.help = ['turvexa'];
handler.command = ['turvexa'];
handler.tags = ['downloader'];

export default handler;
