import axios from 'axios';
import os from 'os';
import path from 'path';
import fs from 'fs';
import https from 'https';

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
        a = parseInt(a);
        c = parseInt(c);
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

// Función de descarga segmentada en paralelo
async function segmentedDownload(url, baseHeaders, totalSize, concurrency = CONCURRENCY) {
    const chunkSize = Math.ceil(totalSize / concurrency);
    const tasks = [];

    for (let i = 0; i < concurrency; i++) {
        const start = i * chunkSize;
        const end = Math.min(start + chunkSize - 1, totalSize - 1);
        if (start > end) continue;

        tasks.push(
            axios.get(url, {
                responseType: 'arraybuffer',
                headers: { ...baseHeaders, Range: `bytes=${start}-${end}` },
                timeout: 300000,
                maxRedirects: 5,
                httpsAgent: keepAliveAgent
            }).then(r => ({ index: i, data: Buffer.from(r.data) }))
        );
    }

    const results = await Promise.all(tasks);
    results.sort((a, b) => a.index - b.index);
    return Buffer.concat(results.map(r => r.data));
}

let handler = async (m, { conn, args }) => {
    if (!args[0]) return m.reply('❌ Ingresa un enlace válido de Mp4upload.');

    const match = args[0].match(/mp4upload\.com\/(?:embed-)?([a-zA-Z0-9]+)/);
    if (!match) return m.reply('❌ Enlace de Mp4upload no válido.');
    const fileId = match[1];

    await m.reply('⏳ Extrayendo video de Mp4upload...');

    try {
        const embedUrl = `https://www.mp4upload.com/embed-${fileId}.html`;
        const headers = {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
            'Referer': 'https://www.mp4upload.com/'
        };

        const { data: html } = await axios.get(embedUrl, { headers, timeout: 30000 });
        const unpacked = unpackJS(html);

        const videoMatch = unpacked.match(/src:\s*["'](https?:\/\/[^"']+\.mp4[^"']*)["']/i) || 
                           unpacked.match(/(https?:\/\/[^"']+\.mp4)/i);

        if (!videoMatch) {
            return m.reply('❌ No se pudo extraer la URL del video.');
        }

        const directVideoUrl = videoMatch[1];

        let sizeMB = 0;
        let contentLength = 0;
        let acceptRanges = false;

        try {
            const headRes = await axios.head(directVideoUrl, { headers, timeout: 15000, httpsAgent: keepAliveAgent });
            contentLength = parseInt(headRes.headers['content-length'] || 0, 10);
            acceptRanges = (headRes.headers['accept-ranges'] || '').includes('bytes');
            if (contentLength) {
                sizeMB = (contentLength / (1024 * 1024)).toFixed(2);
            }
        } catch (e) {
            console.log('No se pudo verificar el peso preliminar:', e.message);
        }

        if (sizeMB > 2000) {
            return m.reply(`⚠️ El video pesa ${sizeMB} MB y excede el límite de envío.\n\n🔗 Descárgalo aquí:\n${directVideoUrl}`);
        }

        await m.reply(`🚀 Descargando en paralelo con 7 hilos (${sizeMB ? sizeMB + ' MB' : 'procesando'})...`);

        let videoBuffer;

        if (acceptRanges && contentLength > 1024 * 1024) {
            const bufferChunks = await segmentedDownload(directVideoUrl, headers, contentLength, CONCURRENCY);
            videoBuffer = bufferChunks;
        } else {
            const videoResponse = await axios.get(directVideoUrl, {
                responseType: 'arraybuffer',
                headers,
                timeout: 300000,
                maxContentLength: Infinity,
                maxBodyLength: Infinity,
                httpsAgent: keepAliveAgent
            });
            videoBuffer = Buffer.from(videoResponse.data);
        }

        await m.reply('📤 Enviando documento a WhatsApp...');

        return await conn.sendMessage(m.chat, {
            document: videoBuffer,
            mimetype: 'video/mp4',
            fileName: `Mp4upload_${fileId}.mp4`,
            caption: `📂 *Documento MP4 descargado de Mp4upload*${sizeMB ? `\n⚖️ *Tamaño:* ${sizeMB} MB` : ''}`
        }, { quoted: m });

    } catch (error) {
        console.error(error);
        m.reply(`❌ Ocurrió un error al procesar el archivo: ${error.message}`);
    }
};

handler.command = ['mp4dl', 'mp4upload'];
export default handler;
