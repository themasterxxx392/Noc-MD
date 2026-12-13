import axios from 'axios';
import fs from 'fs';
import path from 'path';

const UA = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Mobile Safari/537.36';
const MAX_SIZE_BYTES = 1024 * 1024 * 1024; // 1 GB por archivo
const BASE_URL = 'https://teraboxdownloaders.com';
const AJAX_URL = `${BASE_URL}/wp-admin/admin-ajax.php`;

const tmpDir = path.join(process.cwd(), 'tmp');

const MIMETYPES = {
    '.mp4': 'video/mp4',
    '.mkv': 'video/x-matroska',
    '.avi': 'video/x-msvideo',
    '.mov': 'video/quicktime',
    '.webm': 'video/webm',
    '.mp3': 'audio/mpeg',
    '.m4a': 'audio/mp4',
    '.zip': 'application/zip',
    '.rar': 'application/x-rar-compressed',
    '.7z': 'application/x-7z-compressed',
    '.tar': 'application/x-tar',
    '.gz': 'application/gzip',
    '.pdf': 'application/pdf',
    '.apk': 'application/vnd.android.package-archive'
};

function asegurarTmpDir() {
    fs.mkdirSync(tmpDir, { recursive: true });
}

asegurarTmpDir();

function esLinkTerabox(url) {
    return /^https?:\/\/(?:[\w-]+\.)?(?:terabox\.com|terabox\.app|1024tera\.com|1024terabox\.com|teraboxapp\.com|nephobox\.com|mirrobox\.com)\/[^\s]+/i.test(String(url || '').trim());
}

function extraerLinkTerabox(texto) {
    const match = String(texto || '').match(/https?:\/\/(?:[\w-]+\.)?(?:terabox\.com|terabox\.app|1024tera\.com|1024terabox\.com|teraboxapp\.com|nephobox\.com|mirrobox\.com)\/[^\s]+/i);
    return match ? match[0].trim() : '';
}

function obtenerTextoCitado(m) {
    return (
        m?.quoted?.text ||
        m?.quoted?.body ||
        m?.quoted?.msg?.extendedTextMessage?.text ||
        m?.quoted?.msg?.conversation ||
        ''
    );
}

function limpiarNombre(nombre) {
    return String(nombre || 'terabox_archivo')
        .split('/').pop()
        .replace(/[\\/:*?"<>|]/g, '')
        .replace(/\s+/g, ' ')
        .trim() || 'terabox_archivo';
}

function obtenerExtensionYMime(fileName, downloadUrl) {
    let ext = path.extname(String(fileName || '')).toLowerCase();

    if (!ext && downloadUrl) {
        try {
            const cleanPath = new URL(downloadUrl).pathname || '';
            const urlExt = path.extname(cleanPath).toLowerCase();
            if (/^\.[a-z0-9]{2,5}$/i.test(urlExt)) {
                ext = urlExt;
            }
        } catch {
            // ignorar URL inválida
        }
    }

    if (!ext) {
        ext = '.mp4';
    }

    const mime = MIMETYPES[ext] || 'application/octet-stream';
    return { ext, mime };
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

function esObjetoCarpeta(obj) {
    if (!obj || typeof obj !== 'object') return false;
    const flag = String(obj.isdir ?? obj.is_dir ?? obj.isFolder ?? obj.type ?? '').toLowerCase();
    if (['1', 'true', 'dir', 'folder'].includes(flag)) return true;
    if (!extraerUrlCandidata(obj) && (obj.dir || obj.path) && (obj.name || obj.title || obj.server_filename)) {
        return true;
    }
    return false;
}

function recolectarElementosEnObjeto(obj, outFiles = [], outFolders = [], depth = 0) {
    if (!obj || typeof obj !== 'object' || depth > 7) return { files: outFiles, folders: outFolders };

    if (Array.isArray(obj)) {
        for (const item of obj) {
            recolectarElementosEnObjeto(item, outFiles, outFolders, depth + 1);
        }
        return { files: outFiles, folders: outFolders };
    }

    const urlEncontrada = extraerUrlCandidata(obj);
    const posibleNombre = obj.file_name || obj.filename || obj.server_filename || obj.title || obj.name;

    if (urlEncontrada && !esObjetoCarpeta(obj)) {
        const yaExiste = outFiles.some(x => x.url === urlEncontrada);
        if (!yaExiste) {
            let fileName = limpiarNombre(posibleNombre || 'terabox_archivo');
            const { ext, mime } = obtenerExtensionYMime(fileName, urlEncontrada);
            if (!/\.[a-z0-9]{2,5}$/i.test(fileName)) {
                fileName = `${fileName}${ext}`;
            }
            outFiles.push({
                url: urlEncontrada,
                name: fileName,
                ext,
                mimetype: mime,
                sizeText: obj.file_size || obj.size ? String(obj.file_size || obj.size) : '',
                sizeBytes: Number(obj.file_size_bytes || obj.size_bytes || obj.size || 0) || 0
            });
        }
    } else if (esObjetoCarpeta(obj)) {
        const dirRuta = String(obj.dir || obj.path || obj.full_path || obj.name || '').trim();
        const nombreCarpeta = limpiarNombre(posibleNombre || dirRuta || 'Carpeta');
        if (dirRuta || nombreCarpeta) {
            const yaEsta = outFolders.some(f => f.name === nombreCarpeta && f.dir === dirRuta);
            if (!yaEsta) {
                outFolders.push({
                    name: nombreCarpeta,
                    dir: dirRuta || `/${nombreCarpeta}`
                });
            }
        }
    }

    for (const val of Object.values(obj)) {
        if (val && typeof val === 'object') {
            recolectarElementosEnObjeto(val, outFiles, outFolders, depth + 1);
        }
    }

    return { files: outFiles, folders: outFolders };
}

async function iniciarSesionAjax() {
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

    return { nonce, headersAjax, cookieHeader };
}

async function consultarRaizOEnlace(teraboxUrl, sesion) {
    const logParams = new URLSearchParams({
        action: 'terabox_log_input',
        nonce: sesion.nonce,
        text: teraboxUrl
    });
    await axios.post(AJAX_URL, logParams.toString(), {
        headers: sesion.headersAjax,
        timeout: 15000
    }).catch(() => {});

    const fetchParams = new URLSearchParams({
        action: 'terabox_fetch',
        nonce: sesion.nonce,
        url: teraboxUrl
    });

    const { data } = await axios.post(AJAX_URL, fetchParams.toString(), {
        headers: sesion.headersAjax,
        timeout: 60000
    });

    if (!data || data.success === false) {
        const errMsg = typeof data?.data === 'string'
            ? data.data
            : (data?.data?.message || data?.message || 'terabox_fetch devolvió error o bloqueo.');
        throw new Error(errMsg);
    }

    return recolectarElementosEnObjeto(data);
}

async function explorarCarpeta(teraboxUrl, dir, sesion, page = 1) {
    const browseParams = new URLSearchParams({
        action: 'terabox_browse',
        nonce: sesion.nonce,
        url: teraboxUrl,
        dir: dir,
        page: String(page)
    });

    const { data } = await axios.post(AJAX_URL, browseParams.toString(), {
        headers: sesion.headersAjax,
        timeout: 60000
    });

    if (!data || data.success === false) {
        const errMsg = typeof data?.data === 'string'
            ? data.data
            : (data?.data?.message || data?.message || 'terabox_browse devolvió error.');
        throw new Error(errMsg);
    }

    return recolectarElementosEnObjeto(data);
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
        throw new Error('El enlace devolvió HTML en lugar de un archivo (posible bloqueo o enlace expirado).');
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
    const ext = item.ext || '.mp4';
    const outFile = path.join(tmpDir, `tbdl_${Date.now()}_${Math.random().toString(36).slice(2, 8)}${ext}`);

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
            mimetype: item.mimetype || 'application/octet-stream'
        };
    } catch (err) {
        fs.promises.unlink(outFile).catch(() => {});
        throw err;
    }
}

function parsearEntradaUsuario(rawText, quotedText) {
    const partes = String(rawText || '').trim().split(/\s+/).filter(Boolean);
    let url = '';
    const numeros = [];

    for (const p of partes) {
        if (!url && esLinkTerabox(p)) {
            url = p;
        } else if (/^\d+$/.test(p)) {
            numeros.push(parseInt(p, 10));
        }
    }

    if (!url && quotedText) {
        url = extraerLinkTerabox(quotedText);
        const rutaMatch = String(quotedText).match(/\[ruta:([^\]]+)\]/i);
        if (rutaMatch?.[1]) {
            const rutaNumeros = rutaMatch[1]
                .split(',')
                .map(n => parseInt(n.trim(), 10))
                .filter(n => !Number.isNaN(n) && n > 0);
            return { url, numeros: [...rutaNumeros, ...numeros] };
        }
    }

    return { url, numeros };
}

let handler = async (m, { conn, text, usedPrefix, command }) => {
    const prefijo = usedPrefix || '.';
    const rawInput = String(text || '').trim();
    const quotedText = obtenerTextoCitado(m);

    if (!rawInput && !extraerLinkTerabox(quotedText)) {
        return m.reply(
            `📦 *Pega un enlace de TeraBox (archivo o carpeta).*\n` +
            `• Uso: *${prefijo}${command} <enlace>*\n` +
            `• Para elegir de una lista: *responde al mensaje con el número*`
        );
    }

    const { url, numeros } = parsearEntradaUsuario(rawInput, quotedText);
    if (!url) {
        return m.reply('⚠️ Ingresa o responde a un mensaje con un enlace válido de TeraBox.');
    }

    await m.react('🕒');
    let result = null;

    try {
        const sesion = await iniciarSesionAjax();
        let { files, folders } = await consultarRaizOEnlace(url, sesion);

        const rutaRecorrida = [];
        let numIdx = 0;

        while (folders.length > 0 && files.length === 0) {
            const idxCarpeta = numeros[numIdx];
            if (!idxCarpeta) {
                await m.react('📁');
                const listaCarpetas = folders
                    .map((f, i) => `*${i + 1}.* 📁 \`${f.name}\``)
                    .join('\n');

                const tagRuta = rutaRecorrida.length ? `\n[ruta:${rutaRecorrida.join(',')}]` : '';

                return m.reply(
                    `📁 *Carpetas encontradas (${folders.length}):*\n\n${listaCarpetas}\n\n` +
                    `Responde a este mensaje con el *número* de la carpeta que quieres abrir.${tagRuta}\n${url}`
                );
            }

            const carpetaElegida = folders[idxCarpeta - 1];
            if (!carpetaElegida) {
                await m.react('✖️');
                return m.reply(`⚠️ Número de carpeta fuera de rango. Hay *${folders.length}* carpeta(s).`);
            }

            rutaRecorrida.push(idxCarpeta);
            numIdx++;
            const sub = await explorarCarpeta(url, carpetaElegida.dir, sesion, 1);
            files = sub.files;
            folders = sub.folders;
        }

        if (!files.length) {
            throw new Error('No se encontraron archivos descargables en la carpeta.');
        }

        const idxArchivo = numeros[numIdx];
        if (files.length > 1 && !idxArchivo) {
            await m.react('📂');
            const listaArchivos = files
                .map((a, i) => `*${i + 1}.* \`${a.name}\`${a.sizeText ? ` _(${a.sizeText})_` : ''}`)
                .join('\n');

            const tagRuta = rutaRecorrida.length ? `\n[ruta:${rutaRecorrida.join(',')}]` : '';

            return m.reply(
                `📂 *Archivos disponibles (${files.length}):*\n\n${listaArchivos}\n\n` +
                `Responde a este mensaje con el *número* del archivo que quieres descargar.${tagRuta}\n${url}`
            );
        }

        const elegido = idxArchivo ? files[idxArchivo - 1] : files[0];
        if (!elegido) {
            await m.react('✖️');
            return m.reply(`⚠️ Número de archivo fuera de rango. Hay *${files.length}* archivo(s).`);
        }

        const displayName = elegido.name.replace(/\.[a-z0-9]{2,5}$/i, '');
        await conn.reply(
            m.chat,
            `📦 Descargando: \`${displayName}\`${elegido.sizeText ? ` (*${elegido.sizeText}*)` : ''}`,
            m
        );

        result = await descargarItemSeleccionado(elegido, sesion.cookieHeader);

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
handler.help = ['terabox'];
handler.exp = 0;

export default handler;
