import axios from 'axios';
import { execFile } from 'child_process';
import { promisify } from 'util';
import fs from 'fs';
import os from 'os';
import path from 'path';

const run = promisify(execFile);
const UA = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Mobile Safari/537.36';
const MAX_SIZE_BYTES = 1024 * 1024 * 1024; // 1 GB

const tmpDir = path.join(process.cwd(), 'tmp');
if (!fs.existsSync(tmpDir)) {
    fs.mkdirSync(tmpDir, { recursive: true });
}

function esLinkTerabox(url) {
    return /^https?:\/\/(?:[\w-]+\.)?(?:terabox\.com|1024tera\.com|teraboxapp\.com|nephobox\.com|mirrobox\.com)\//i.test(String(url || '').trim());
}

function formatearNombreArchivo(item) {
    const rawName = String(item?.file_name || 'terabox_video')
        .replace(/[\\/:*?"<>|]/g, '')
        .replace(/\s+/g, ' ')
        .trim();
    const ext = item?.extension && String(item.extension).startsWith('.')
        ? String(item.extension).trim()
        : '.mp4';
    return rawName.toLowerCase().endsWith(ext.toLowerCase()) ? rawName : `${rawName}${ext}`;
}

function extraerCookiesYToken(setCookieHeader, html) {
    const cookies = [];
    let xsrfToken = '';

    if (Array.isArray(setCookieHeader)) {
        for (const rawCookie of setCookieHeader) {
            const firstPart = String(rawCookie).split(';')[0].trim();
            if (!firstPart) continue;
            cookies.push(firstPart);

            const eqIdx = firstPart.indexOf('=');
            if (eqIdx > 0) {
                const name = firstPart.slice(0, eqIdx).trim();
                const val = firstPart.slice(eqIdx + 1).trim();
                if (name === 'XSRF-TOKEN') {
                    try {
                        xsrfToken = decodeURIComponent(val);
                    } catch {
                        xsrfToken = val;
                    }
                }
            }
        }
    }

    const csrfMatch = String(html || '').match(/name="csrf-token"\s+content="([^"]+)"/i);
    const csrfToken = csrfMatch?.[1] || xsrfToken || '';

    return {
        cookieHeader: cookies.join('; '),
        csrfToken,
        xsrfToken
    };
}

async function consultarFlowTerabox(teraboxUrl) {
    let csrfToken = '';
    let xsrfToken = '';
    let cookieHeader = '';

    try {
        const pageRes = await axios.get('https://flowvideoplayer.com/terabox-video-downloader-without-login', {
            headers: {
                'User-Agent': UA,
                'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
                'Accept-Language': 'es-PE,es;q=0.9,en;q=0.8'
            },
            timeout: 15000
        });

        const html = String(pageRes.data || '');
        const parsed = extraerCookiesYToken(pageRes.headers['set-cookie'], html);
        csrfToken = parsed.csrfToken;
        xsrfToken = parsed.xsrfToken;
        cookieHeader = parsed.cookieHeader;
    } catch (pageErr) {
        const status = pageErr?.response?.status;
        throw new Error(`[GET página] ${status ? `HTTP ${status} - ` : ''}${pageErr.message}`);
    }

    let data;
    try {
        const res = await axios.post(
            'https://flowvideoplayer.com/search/video',
            { url: teraboxUrl },
            {
                headers: {
                    'Content-Type': 'application/json',
                    'Accept': 'application/json, text/plain, */*',
                    'X-Requested-With': 'XMLHttpRequest',
                    'Origin': 'https://flowvideoplayer.com',
                    'Referer': 'https://flowvideoplayer.com/terabox-video-downloader-without-login',
                    ...(csrfToken ? { 'X-CSRF-TOKEN': csrfToken } : {}),
                    ...(xsrfToken ? { 'X-XSRF-TOKEN': xsrfToken } : {}),
                    ...(cookieHeader ? { 'Cookie': cookieHeader } : {}),
                    'User-Agent': UA
                },
                timeout: 25000
            }
        );
        data = res.data;
    } catch (postErr) {
        const status = postErr?.response?.status;
        const bodyText = typeof postErr?.response?.data === 'string'
            ? postErr.response.data.slice(0, 140)
            : JSON.stringify(postErr?.response?.data || '').slice(0, 140);
        throw new Error(`[POST /search/video] ${status ? `HTTP ${status} - ` : ''}${postErr.message}${bodyText ? ` | ${bodyText}` : ''}`);
    }

    if (typeof data === 'string') {
        throw new Error(`[Respuesta texto] ${data.replace(/\s+/g, ' ').trim().slice(0, 140)}`);
    }

    const item = Array.isArray(data?.response) ? data.response[0] : null;
    if (!data?.status || !item) {
        const msg = data?.message || data?.error || JSON.stringify(data || {}).slice(0, 140);
        throw new Error(`[Bloqueo / sin datos] ${msg}`);
    }

    return { item, cookieHeader };
}

async function descargarDirectoAArchivo(downloadUrl, outFile, cookieHeader) {
    const res = await axios.get(downloadUrl, {
        responseType: 'stream',
        headers: {
            'User-Agent': UA,
            'Origin': 'https://flowvideoplayer.com',
            'Referer': 'https://flowvideoplayer.com/terabox-video-downloader-without-login',
            ...(cookieHeader ? { 'Cookie': cookieHeader } : {})
        },
        maxRedirects: 5,
        timeout: 300000
    });

    const writer = fs.createWriteStream(outFile);
    await new Promise((resolve, reject) => {
        res.data.pipe(writer);
        writer.on('finish', resolve);
        writer.on('error', reject);
        res.data.on('error', reject);
    });

    const st = fs.statSync(outFile);
    if (st.size < 100000) {
        const preview = fs.readFileSync(outFile, 'utf8').replace(/\s+/g, ' ').trim().slice(0, 140);
        throw new Error(`Respuesta muy pequeña (${st.size} bytes): ${preview || 'vacía'}`);
    }
}

async function descargarM3u8AArchivo(m3u8Url, outFile) {
    const headersArg = `User-Agent: ${UA}\r\nReferer: https://flowvideoplayer.com/\r\nOrigin: https://flowvideoplayer.com\r\n`;

    try {
        await run('ffmpeg', [
            '-y',
            '-nostdin',
            '-headers', headersArg,
            '-i', m3u8Url,
            '-c', 'copy',
            '-bsf:a', 'aac_adtstoasc',
            outFile
        ], { timeout: 240000 });
    } catch (err) {
        const stderr = String(err?.stderr || '').trim();
        const ultimaLinea = stderr.split('\n').filter(Boolean).slice(-2).join(' | ');
        throw new Error(ultimaLinea || err?.message || 'Error al descargar el stream HLS con ffmpeg.');
    }

    const st = fs.statSync(outFile);
    if (st.size < 100000) {
        throw new Error(`Salida de ffmpeg demasiado pequeña (${st.size} bytes).`);
    }
}

async function resolverYDescargarTerabox(teraboxUrl) {
    if (!esLinkTerabox(teraboxUrl)) {
        throw new Error('Ingresa un enlace válido de TeraBox (terabox.com, 1024tera.com, etc.).');
    }

    const { item, cookieHeader } = await consultarFlowTerabox(teraboxUrl);
    const fileName = formatearNombreArchivo(item);
    const knownBytes = Number(item.file_size_bytes || 0);

    if (knownBytes > 0 && knownBytes >= MAX_SIZE_BYTES) {
        throw new Error(`El archivo supera el límite permitido de 1024 MB (${item.file_size || ''}).`);
    }

    const outFile = path.join(tmpDir, `tb_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.mp4`);
    let ok = false;
    const errores = [];

    try {
        if (item.fast_stream_url) {
            try {
                await descargarM3u8AArchivo(item.fast_stream_url, outFile);
                ok = true;
            } catch (e) {
                errores.push(`[HLS/ffmpeg] ${e.message}`);
                ok = false;
            }
        } else {
            errores.push('[HLS/ffmpeg] fast_stream_url vacío');
        }

        if (!ok && item.download_url) {
            try {
                await descargarDirectoAArchivo(item.download_url, outFile, cookieHeader);
                ok = true;
            } catch (e) {
                errores.push(`[Direct] ${e.message}`);
                ok = false;
            }
        } else if (!ok) {
            errores.push('[Direct] download_url vacío');
        }

        if (!ok) {
            throw new Error(errores.join('\n') || 'No se pudo descargar el archivo desde Flow Video Player.');
        }

        const stats = fs.statSync(outFile);
        if (stats.size >= MAX_SIZE_BYTES) {
            throw new Error('El archivo descargado supera el límite de 1024 MB.');
        }

        const tempCopy = path.join(os.tmpdir(), path.basename(outFile));
        fs.copyFileSync(outFile, tempCopy);

        return {
            filePath: tempCopy,
            fileName,
            title: item.file_name || fileName,
            sizeText: item.file_size || '',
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
