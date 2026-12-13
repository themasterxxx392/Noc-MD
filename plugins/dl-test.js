import axios from 'axios';
import fs from 'fs';
import path from 'path';

const UA = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Mobile Safari/537.36';
const MAX_SIZE_BYTES = 1024 * 1024 * 1024; // 1 GB por archivo
const BASE_URL = 'https://teraboxdownloaders.com';
const AJAX_URL = `${BASE_URL}/wp-admin/admin-ajax.php`;

const tmpDir = path.join(process.cwd(), 'tmp');

function asegurarTmpDir() {
    fs.mkdirSync(tmpDir, { recursive: true });
}

asegurarTmpDir();

function esLinkTerabox(url) {
    return /^https?:\/\/(?:[\w-]+\.)?(?:terabox\.com|terabox\.app|1024tera\.com|1024terabox\.com|teraboxapp\.com|nephobox\.com|mirrobox\.com)\//i.test(String(url || '').trim());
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

function extraerUrlCandidata(obj) {
    if (!obj || typeof obj !== 'object') return '';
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

    const found = candidatosUrl.find(
        v => typeof v === 'string' &&
            /^https?:\/\//i.test(v.trim()) &&
            !/terabox\.(?:com|app)\/wap\/share/i.test(v) &&
            !/1024terabox\.com\/s\//i.test(v)
    );

    return found ? found.trim() : '';
}

function recolectarArchivosEnObjeto(obj, out = [], depth = 0) {
    if (!obj || typeof obj !== 'object' || depth > 6) return out;

    if (Array.isArray(obj)) {
        for (const item of obj) {
            recolectarArchivosEnObjeto(item, out, depth + 1);
        }
        return out;
    }

    const urlEncontrada = extraerUrlCandidata(obj);
    const posibleNombre = obj.file_name || obj.filename || obj.server_filename || obj.title || obj.name;
    const esCarpeta = String(obj.isdir || obj.is_dir || '').toLowerCase() === '1' ||
        String(obj.isdir || obj.is_dir || '').toLowerCase() === 'true';

    if (urlEncontrada && !esCarpeta) {
        const yaExiste = out.some(x => x.url === urlEncontrada);
        if (!yaExiste) {
            let fileName = limpiarNombre(posibleNombre || 'terabox_video.mp4');
            if (!/\.[a-z0-9]{2,5}$/i.test(fileName)) {
                fileName = `${fileName}.mp4`;
            }
            out.push({
                url: urlEncontrada,
                name: fileName,
                sizeText: obj.file_size || obj.size ? String(obj.file_size || obj.size) : '',
                sizeBytes: Number(obj.file_size_bytes || obj.size_bytes || obj.size || 0) || 0
            });
        }
    }

    for (const val of Object.values(obj)) {
        if (val && typeof val === 'object') {
            recolectarArchivosEnObjeto(val, out, depth + 1);
        }
    }

    return out;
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
        timeout: 60000
    });

    if (!data || data.success === false) {
        const errMsg = typeof data?.data === 'string'
            ? data.data
            : (data?.data?.message || data?.message || 'terabox_fetch devolvió error o bloqueo.');
        throw new Error(errMsg);
    }

    const archivos = recolectarArchivosEnObjeto(data);
    if (!archivos.length) {
        const keysPreview = typeof data === 'object' ? Object.keys(data).join(', ') : String(data).slice(0, 120);
        throw new Error(`No se encontraron archivos descargables en la respuesta (claves: ${keysPreview}).`);
    }

    return {
        archivos,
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

async function descargarItemSeleccionado(item, cookieHeader) {
    if (item.sizeBytes > 0 && item.sizeBytes >= MAX_SIZE_BYTES) {
        throw new Error(`El archivo supera el límite de 1024 MB${item.sizeText ? ` (${item.sizeText})` : ''}.`);
    }

    asegurarTmpDir();
    const outFile = path.join(tmpDir, `tbdl_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.mp4`);

    try {
        await descargarArchivoATmp(item.url, outFile, cookieHeader);

        if (!fs.existsSync(outFile)) {
            throw new Error('El archivo temporal desapareció antes de leer su tamaño.');
        }

        const stats = fs.statSync(outFile);
        if (stats.size >= MAX_SIZE_BYTES) {
            throw new Error('El archivo descargado supera el límite de 1024 MB.');
        }

        return {
            filePath: outFile,
            fileName: item.name,
            sizeText: item.sizeText,
            mimetype: 'video/mp4'
        };
    } catch (err) {
        fs.promises.unlink(outFile).catch(() => {});
        throw err;
    }
}

function parsearEntradaUsuario(rawText) {
    const partes = String(rawText || '').trim().split(/\s+/).filter(Boolean);
    let url = '';
    let indice = null;

    for (const p of partes) {
        if (!url && esLinkTerabox(p)) {
            url = p;
        } else if (/^\d+$/.test(p) && indice === null) {
            indice = parseInt(p, 10);
        }
    }

    return { url, indice };
}

let handler = async (m, { conn, text, usedPrefix, command }) => {
    const prefijo = usedPrefix || '.';
    const rawInput = (text || m.quoted?.text || '').trim();

    if (!rawInput) {
        return m.reply(
            `📦 *Pega un enlace de TeraBox (archivo o carpeta).*\n` +
            `• Archivo/carpeta: *${prefijo}${command} <url>*\n` +
            `• Elegir archivo de carpeta: *${prefijo}${command} <url> <número>*`
        );
    }

    const { url, indice } = parsearEntradaUsuario(rawInput);
    if (!url) {
        return m.reply('⚠️ Ingresa un enlace válido de TeraBox (`terabox.com`, `terabox.app`, `1024tera.com`, etc.).');
    }

    await m.react('🕒');
    let result = null;

    try {
        const { archivos, cookieHeader } = await consultarTeraBoxDownloaders(url);

        if (archivos.length > 1 && !indice) {
            await m.react('📂');
            const lista = archivos
                .map((a, i) => `*${i + 1}.* \`${a.name}\`${a.sizeText ? ` _(${a.sizeText})_` : ''}`)
                .join('\n');

            return m.reply(
                `📂 *Carpeta detectada (${archivos.length} archivos):*\n\n${lista}\n\n` +
                `Responde o escribe:\n*${prefijo}${command} ${url} 1*`
            );
        }

        const elegido = indice ? archivos[indice - 1] : archivos[0];
        if (!elegido) {
            await m.react('✖️');
            return m.reply(`⚠️ Número fuera de rango. La carpeta tiene *${archivos.length}* archivo(s).`);
        }

        result = await descargarItemSeleccionado(elegido, cookieHeader);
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
handler.help = ['terabox <url> [nº]'];
handler.exp = 0;

export default handler;
