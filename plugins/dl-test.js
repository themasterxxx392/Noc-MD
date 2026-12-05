import axios from 'axios';
import os from 'os';
import path from 'path';
import fs from 'fs';
import https from 'https';
import { pipeline } from 'stream/promises';

// Redirección de directorio temporal
const customTmpDir = path.join(process.cwd(), 'tmp');
if (!fs.existsSync(customTmpDir)) {
    fs.mkdirSync(customTmpDir, { recursive: true });
}
process.env.TMPDIR = customTmpDir;
os.tmpdir = () => customTmpDir;

// Configuración de concurrencia a 7 y agente KeepAlive para velocidad óptima
const CONCURRENCY = 7;
const keepAliveAgent = new https.Agent({
    keepAlive: true,
    maxSockets: CONCURRENCY + 2,
    keepAliveMsecs: 10000
});

function unpackJS(packed) {
    try {
        const regex = /eval\(function\(p,a,c,k,e,d\).+?\}\('(.+?)',(\d+),(\d+),'(.+?)'\.split\('\|'\)/s;
        const match = packed.match(regex);
        if (!match) return packed;
        let [_, p, a, c, k] = match;
        a = parseInt(a, 10);
        c = parseInt(c, 10);
        k = k.split('|');
        function e(c) {
            return (c < a ? '' : e(Math.floor(c / a))) + ((c = c % a) > 35 ? String.fromCharCode(c + 29) : c.toString(36));
        }
        while (c--) {
            if (k[c]) {
                p = p.replace(new RegExp('\\b' + e(c) + '\\b', 'g'), k[c]);
            }
        }
        return p;
    } catch {
        return packed;
    }
}

function extractDirectVideoUrl(sourceText, baseUrl) {
    if (!sourceText) return null;

    const candidates = [
        sourceText.match(/src:\s*["'](https?:\/\/[^"'\s]+\.mp4[^"'\s]*)["']/i)?.[1],
        sourceText.match(/file:\s*["'](https?:\/\/[^"'\s]+\.mp4[^"'\s]*)["']/i)?.[1],
        sourceText.match(/(https?:\/\/[a-z0-9.-]*mp4upload\.com[^\s"'<>]*\.mp4[^\s"'<>]*)/i)?.[1],
        sourceText.match(/(https?:\/\/[^\s"'<>]+\.mp4(?:\?[^\s"'<>]*)?)/i)?.[1]
    ].filter(Boolean);

    for (let raw of candidates) {
        raw = raw.replace(/&amp;/g, '&').trim();
        try {
            const parsed = new URL(raw, baseUrl);
            if (!/^https?:$/i.test(parsed.protocol)) continue;
            if (!parsed.hostname || !parsed.hostname.includes('.')) continue;
            if (!/mp4upload\.com$/i.test(parsed.hostname)) continue;
            return parsed.toString();
        } catch {
            continue;
        }
    }

    return null;
}

// Función de descarga segmentada en paralelo hacia archivo en disco
async function segmentedDownloadToFile(url, baseHeaders, totalSize, tmpPath, concurrency = CONCURRENCY) {
    const chunkSize = Math.ceil(totalSize / concurrency);
    const partPaths = [];
    const tasks = [];

    for (let i = 0; i < concurrency; i++) {
        const start = i * chunkSize;
        const end = Math.min(start + chunkSize - 1, totalSize - 1);
        if (start > end) continue;

        const partPath = `${tmpPath}.part${i}`;
        partPaths.push(partPath);

        tasks.push(
            axios.get(url, {
                responseType: 'stream',
                headers: { ...baseHeaders, Range: `bytes=${start}-${end}` },
                timeout: 300000,
                maxRedirects: 5,
                httpsAgent: keepAliveAgent
            }).then(async r => {
                await pipeline(r.data, fs.createWriteStream(partPath));
                return { index: i, partPath };
            })
        );
    }

    try {
        const results = await Promise.all(tasks);
        results.sort((a, b) => a.index - b.index);

        const writeStream = fs.createWriteStream(tmpPath);
        for (const item of results) {
            await pipeline(fs.createReadStream(item.partPath), writeStream, { end: false });
        }
        await new Promise((resolve, reject) => {
            writeStream.end(err => (err ? reject(err) : resolve()));
        });
    } finally {
        for (const p of partPaths) {
            fs.promises.unlink(p).catch(() => {});
        }
    }
}

let handler = async (m, { conn, args }) => {
    if (!args[0]) return m.reply('❌ Ingresa un enlace válido de Mp4upload.');

    const match = args[0].match(/mp4upload\.com\/(?:embed-)?([a-zA-Z0-9]+)/i);
    if (!match) return m.reply('❌ Enlace de Mp4upload no válido.');
    const fileId = match[1];

    await m.reply('⏳ Extrayendo video de Mp4upload...');

    let tmpPath = null;

    try {
        const embedUrl = `https://www.mp4upload.com/embed-${fileId}.html`;
        const headers = {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
            'Referer': 'https://www.mp4upload.com/'
        };

        const { data: html } = await axios.get(embedUrl, { headers, timeout: 30000 });
        const unpacked = unpackJS(html);

        const directVideoUrl = extractDirectVideoUrl(unpacked, embedUrl) || extractDirectVideoUrl(html, embedUrl);

        if (!directVideoUrl) {
            return m.reply('❌ No se pudo extraer una URL válida del video.');
        }

        let sizeMB = 0;
        let contentLength = 0;
        let acceptRanges = false;

        try {
            const headRes = await axios.head(directVideoUrl, {
                headers: { ...headers, Referer: embedUrl },
                timeout: 15000,
                httpsAgent: keepAliveAgent
            });
            contentLength = parseInt(headRes.headers['content-length'] || '0', 10);
            acceptRanges = (headRes.headers['accept-ranges'] || '').includes('bytes');
            if (contentLength) {
                sizeMB = (contentLength / (1024 * 1024)).toFixed(2);
            }
        } catch (e) {
            console.log('No se pudo verificar el peso preliminar:', e.message);
        }

        if (Number(sizeMB) > 2000) {
            return m.reply(`⚠️ El video pesa ${sizeMB} MB y excede el límite de envío.\n\n🔗 Descárgalo aquí:\n${directVideoUrl}`);
        }

        await m.reply(`🚀 Descargando (${sizeMB ? sizeMB + ' MB' : 'procesando'})...`);

        tmpPath = path.join(customTmpDir, `mp4_${fileId}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.mp4`);

        if (acceptRanges && contentLength > 1024 * 1024) {
            await segmentedDownloadToFile(directVideoUrl, { ...headers, Referer: embedUrl }, contentLength, tmpPath, CONCURRENCY);
        } else {
            const videoResponse = await axios.get(directVideoUrl, {
                responseType: 'stream',
                headers: { ...headers, Referer: embedUrl },
                timeout: 300000,
                maxContentLength: Infinity,
                maxBodyLength: Infinity,
                httpsAgent: keepAliveAgent
            });
            await pipeline(videoResponse.data, fs.createWriteStream(tmpPath));
        }

        const finalBytes = fs.existsSync(tmpPath) ? fs.statSync(tmpPath).size : 0;
        if (!finalBytes || finalBytes < 1000) {
            return m.reply('❌ El archivo descargado llegó vacío o inválido.');
        }

        const finalSizeMB = (finalBytes / (1024 * 1024)).toFixed(2);

        await m.reply('📤 Enviando documento a WhatsApp...');

        return await conn.sendMessage(m.chat, {
            document: { url: tmpPath },
            mimetype: 'video/mp4',
            fileName: `Mp4upload_${fileId}.mp4`,
            caption: `📂 *Documento MP4 descargado de Mp4upload*\n⚖️ *Tamaño:* ${finalSizeMB} MB`
        }, { quoted: m });

    } catch (error) {
        console.error(error);
        m.reply(`❌ Ocurrió un error al procesar el archivo: ${error.message}`);
    } finally {
        if (tmpPath) {
            fs.promises.unlink(tmpPath).catch(() => {});
        }
    }
};

handler.command = ['mp4dl', 'mp4upload'];
export default handler;
