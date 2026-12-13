import axios from 'axios';
import fs from 'fs';
import os from 'os';
import path from 'path';

const UA = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Mobile Safari/537.36';
const MAX_SIZE_BYTES = 1024 * 1024 * 1024; // 1 GB
const BASE_URL = 'https://teraboxdownloaders.com';
const AJAX_URL = `${BASE_URL}/wp-admin/admin-ajax.php`;

const tmpDir = path.join(process.cwd(), 'tmp');

function asegurarTmpDir() {
    if (!fs.existsSync(tmpDir)) {
        fs.mkdirSync(tmpDir, { recursive: true });
    }
}

asegurarTmpDir();

function esLinkTerabox(url) {
    return /^https?:\/\/(?:[\w-]+\.)?(?:terabox\.com|1024tera\.com|1024terabox\.com|teraboxapp\.com|nephobox\.com|mirrobox\.com)\//i.test(String(url || '').trim());
}

function limpiarNombre(nombre) {
    return String(nombre || 'terabox_video')
        .split('/').pop()
        .replace(/[\\/:*?"<>|]/g, '')
        .replace(/\s+/g, ' ')
        .trim() || 'terabox_video';
}

function extraerNonceYCookies(html, setCookieHeader) {
    const text = String(html || '');
    const patronesNonce = [
        /["']nonce["']\s*[:=]\s*["']([a-zA-Z0-9]+)["']/i,
        /terabox_nonce["']?\s*[:=]\s*["']([a-zA-Z0-9]+)["']/i,
        /data-nonce=["']([a-zA-Z0-9]+)["']/i,
        /name=["']nonce["'][^>]*value=["']([a-zA-Z0-9]+)["']/i
    ];

    let nonce = '';
    for (const rx of patronesNonce) {
        const m = text.match(rx);
        if (m?.[1]) {
            nonce = m[1];
            break;
        }
    }

    const cookieHeader = Array.isArray(setCookieHeader)
        ? setCookieHeader.map(c => String(c).split(';')[0].trim()).filter(Boolean).join('; ')
        : '';

    return { nonce, cookieHeader };
}

function buscarDatosVideoEnObjeto(obj, depth = 0) {
    if (!obj || typeof obj !== 'object' || depth > 5) return null;

    if (Array.isArray(obj)) {
        for (const item of obj) {
            const found = buscarDatosVideoEnObjeto(item, depth + 1);
            if (found?.url) return found;
        }
        return null;
    }

    const candidatosUrl = [
        obj.download_url,
        obj.direct_link,
        obj.dlink,
        obj.downloadLink,
        obj.stream_url,
        obj.video_url,
        obj.url,
        obj.link,
        obj.file_url
    ];

    const urlEncontrada = candidatosUrl.find(
        v => typeof v === 'string' && /^https?:\/\//i.test(v.trim()) && !v.includes('terabox.com/wap/share') && !v.includes('1024tera')
    );

    if (urlEncontrada) {
        return {
            url: urlEncontrada.trim(),
            name: obj.file_name || obj.filename || obj.name || obj.title || obj.server_filename || 'terabox_video.mp4',
            sizeText: obj.file_size || obj.size || '',
            sizeBytes: Number(obj.file_size_bytes || obj.size_bytes || obj.size || 0) || 0
        };
    }

    for (const val of Object.values(obj)) {
        if (val && typeof val === 'object') {
            const found = buscarDatosVideoEnObjeto(val, depth + 1);
            if (found?.url) return found;
        }
    }

    return null;
}

async function consultarTeraBoxDownloaders(teraboxUrl) {
    const pageRes = await axios.get(`${BASE_URL}/`, {
        headers: {
            'User-Agent': UA,
            'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
        },
        timeout: 20000
    });

    const { nonce, cookieHeader } = extraerNonceYCookies(pageRes.data, pageRes.headers['set-cookie']);
    if (!nonce) {
        throw new Error('No se pudo obtener el nonce desde teraboxdownloaders.com.');
    }

    const headersAjax = {
        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
        'Accept': '*/*',
        'X-Requested-With': 'XMLHttpRequest',
        'Origin': BASE_URL,
        'Referer': `${BASE_URL}/`,
        'User-Agent': UA,
        ...(cookieHeader ? { 'Cookie': cookieHeader } : {})
    };

    const logParams = new URLSearchParams({
        action: 'terabox_log_input',
        nonce,
        text: teraboxUrl
    });
    await axios.post(AJAX_URL, logParams.toString(), {
        headers: headersAjax,
        timeout: 15000
    }).catch(() => {});

    const fetchParams = new URLSearchParams({
        action: 'terabox_fetch',
        nonce,
        url: teraboxUrl
    });

    const { data } = await axios.post(AJAX_URL, fetchParams.toString(), {
        headers: headersAjax,
        timeout: 45000
    });

    if (!data || data.success === false) {
        const errMsg = typeof data?.data === 'string'
            ? data.data
            : (data?.data?.message || data?.message || 'terabox_fetch devolvió error o bloqueo.');
        throw new Error(errMsg);
    }

    const parsed = buscarDatosVideoEnObjeto(data);
    if (!parsed?.url) {
        const keysPreview = typeof data === 'object' ? Object.keys(data).join(', ') : String(data).slice(0, 120);
        throw new Error(`No se encontró enlace de descarga en la respuesta (claves: ${keysPreview}).`);
    }

    let fileName = limpiarNombre(parsed.name);
    if (!/\.[a-z0-9]{2,5}$/i.test(fileName)) {
        fileName = `${fileName}.mp4`;
    }

    return {
        downloadUrl: parsed.url,
        fileName,
        sizeText: parsed.sizeText ? String(parsed.sizeText) : '',
        sizeBytes: parsed.sizeBytes,
        cookieHeader
    };
}

async function descargarArchivoATmp(downloadUrl, outFile, cookieHeader) {
    asegurarTmpDir();

    const res = await axios.get(downloadUrl, {
        responseType: 'stream',
        headers: {
            'User-Agent': UA,
            'Referer': `${BASE_URL}/`,
            'Origin': BASE_URL,
            ...(cookieHeader ? { 'Cookie': cookieHeader } : {})
        },
        maxRedirects: 5,
        timeout: 300000
    });

    if (!res?.data) {
        throw new Error('El servidor no devolvió flujo de datos para descargar.');
    }

    const contentType = String(res.headers['content-type'] || '').toLowerCase();
    if (contentType.includes('text/html')) {
        throw new Error('El enlace devolvió HTML en lugar de un archivo de video (posible bloqueo o enlace expirado).');
    }

    const writer = fs.createWriteStream(outFile);
    await new Promise((resolve, reject) => {
        res.data.pipe(writer);
        writer.on('finish', resolve);
        writer.on('error', (err) => {
            writer.destroy();
            reject(err);
        });
        res.data.on('error', (err) => {
            writer.destroy();
            reject(err);
        });
    });

    if (!fs.existsSync(outFile)) {
        throw new Error('No se pudo crear el archivo temporal en disco.');
    }

    const st = fs.statSync(outFile);
    if (st.size < 100000) {
        throw new Error(`Archivo demasiado pequeño (${st.size} bytes), posible bloqueo o descarga incompleta.`);
    }
}

async function resolverYDescargarTerabox(teraboxUrl) {
    if (!esLinkTerabox(teraboxUrl)) {
        throw new Error('Ingresa un enlace válido de TeraBox (terabox.com, 1024tera.com, 1024terabox.com, etc.).');
    }

    asegurarTmpDir();
    const info = await consultarTeraBoxDownloaders(teraboxUrl);

    if (info.sizeBytes > 0 && info.sizeBytes >= MAX_SIZE_BYTES) {
        throw new Error(`El archivo supera el límite de 1024 MB${info.sizeText ? ` (${info.sizeText})` : ''}.`);
    }

    const outFile = path.join(tmpDir, `tbdl_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.mp4`);

    try {
        await descargarArchivoATmp(info.downloadUrl, outFile, info.cookieHeader);

        const stats = fs.statSync(outFile);
        if (stats.size >= MAX_SIZE_BYTES) {
            throw new Error('El archivo descargado supera el límite de 1024 MB.');
        }

        const osTmpCopy = path.join(os.tmpdir(), path.basename(outFile));
        fs.copyFileSync(outFile, osTmpCopy);

        return {
            filePath: osTmpCopy,
            fileName: info.fileName,
            sizeText: info.sizeText,
            mimetype: 'video/mp4'
        };
    } finally {
        fs.promises.unlink(outFile).catch(() => {});
    }
}

let handler = async (m, { conn, text, usedPrefix, command }) => {
    const prefijo = usedPrefix || '.';
    const url = (text || m.quoted?.text || '').trim();

    if (!url) {
        return m.reply(`📦 *Pega un enlace de TeraBox.*\nEjemplo: *${prefijo}${command} https://www.terabox.com/wap/share/filelist?surl=...*`);
    }

    await m.react('🕒');
    let result = null;

    try {
        result = await resolverYDescargarTerabox(url);
        const displayName = result.fileName.replace(/\.mp4$/i, '');

        await conn.reply(
            m.chat,
            `📦 Descargando: \`${displayName}\`${result.sizeText ? ` (*${result.sizeText}*)` : ''}`,
            m
        );

        await conn.sendMessage(m.chat, {
            document: { url: result.filePath },
            fileName: result.fileName,
            mimetype: result.mimetype
        }, { quoted: m });

        await m.react('✔️');
    } catch (err) {
        await m.react('✖️');
        return m.reply(`⚠️ Error al descargar de TeraBox:\n\n${err.message}`);
    } finally {
        if (result?.filePath) {
            fs.promises.unlink(result.filePath).catch(() => {});
        }
    }
};

handler.command = ['terabox', 'tb'];
handler.tags = ['downloader'];
handler.help = ['terabox <url>'];
handler.exp = 0;

export default handler;
