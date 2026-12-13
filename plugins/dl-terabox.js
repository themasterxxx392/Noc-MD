import axios from 'axios';
import fs from 'fs';
import path from 'path';

const UA = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Mobile Safari/537.36';
const MAX_SIZE_BYTES = 1024 * 1024 * 1024; // 1 GB por archivo
const BASE_URL = 'https://teraboxdownloaders.com';
const AJAX_URL = `${BASE_URL}/wp-admin/admin-ajax.php`;

const SESION_TTL_MS = 10 * 60 * 1000; // 10 minutos
const MAX_SESIONES = 200;
const sesionesTerabox = globalThis.__teraboxSessionsMap = globalThis.__teraboxSessionsMap || new Map();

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

function limpiarSesionesExpiradas() {
    const ahora = Date.now();
    for (const [id, sesion] of sesionesTerabox.entries()) {
        if (!sesion || ahora - sesion.creadoEn > SESION_TTL_MS) {
            sesionesTerabox.delete(id);
        }
    }
    while (sesionesTerabox.size > MAX_SESIONES) {
        const primeraClave = sesionesTerabox.keys().next().value;
        if (!primeraClave) break;
        sesionesTerabox.delete(primeraClave);
    }
}

function guardarSesion(mensajeEnviado, datos) {
    limpiarSesionesExpiradas();
    const msgId =
        mensajeEnviado?.key?.id ||
        mensajeEnviado?.id ||
        mensajeEnviado?.stanzaId ||
        `sesion_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

    const entrada = {
        ...datos,
        msgId,
        creadoEn: Date.now()
    };
    sesionesTerabox.set(msgId, entrada);
    return entrada;
}

function obtenerStanzaIdCitado(m) {
    return (
        m?.quoted?.key?.id ||
        m?.quoted?.id ||
        m?.quoted?.stanzaId ||
        m?.msg?.contextInfo?.stanzaId ||
        m?.message?.extendedTextMessage?.contextInfo?.stanzaId ||
        null
    );
}

function buscarSesion(m, tipoEsperado = null) {
    limpiarSesionesExpiradas();
    const stanzaId = obtenerStanzaIdCitado(m);

    if (stanzaId && sesionesTerabox.has(stanzaId)) {
        const sesion = sesionesTerabox.get(stanzaId);
        if (!tipoEsperado || sesion.tipo === tipoEsperado) {
            return sesion;
        }
    }

    let candidata = null;
    for (const sesion of sesionesTerabox.values()) {
        if (sesion.chat !== m.chat) continue;
        if (m.sender && sesion.usuario && sesion.usuario !== m.sender) continue;
        if (tipoEsperado && sesion.tipo !== tipoEsperado) continue;
        if (!candidata || sesion.creadoEn > candidata.creadoEn) {
            candidata = sesion;
        }
    }

    return candidata;
}

function esLinkTerabox(url) {
    return /^https?:\/\/(?:[\w-]+\.)?(?:terabox\.com|terabox\.app|1024tera\.com|1024terabox\.com|teraboxapp\.com|nephobox\.com|mirrobox\.com)\/[^\s]+/i.test(String(url || '').trim());
}

function extraerLinkTerabox(texto) {
    const match = String(texto || '').match(/https?:\/\/(?:[\w-]+\.)?(?:terabox\.com|terabox\.app|1024tera\.com|1024terabox\.com|teraboxapp\.com|nephobox\.com|mirrobox\.com)\/[^\s]+/i);
    return match ? match[0].trim() : '';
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

async function enviarListaCarpetas(m, conn, { url, folders, sesion }) {
    await m.react('📁');
    const listaCarpetas = folders
        .map((f, i) => `*${i + 1}.* 📁 \`${f.name}\``)
        .join('\n');

    const enviado = await conn.reply(
        m.chat,
        `📁 *Carpetas encontradas (${folders.length}):*\n\n${listaCarpetas}\n\n` +
        `Responde a este mensaje con el *número* de la carpeta que quieres abrir.`,
        m
    );

    guardarSesion(enviado, {
        tipo: 'carpetas',
        chat: m.chat,
        usuario: m.sender,
        url,
        folders,
        sesion
    });
}

async function enviarListaArchivos(m, conn, { url, files, sesion }) {
    await m.react('📂');
    const listaArchivos = files
        .map((a, i) => `*${i + 1}.* \`${a.name}\`${a.sizeText ? ` _(${a.sizeText})_` : ''}`)
        .join('\n');

    const enviado = await conn.reply(
        m.chat,
        `📂 *Archivos disponibles (${files.length}):*\n\n${listaArchivos}\n\n` +
        `Responde a este mensaje con el *número* del archivo que quieres descargar.`,
        m
    );

    guardarSesion(enviado, {
        tipo: 'archivos',
        chat: m.chat,
        usuario: m.sender,
        url,
        files,
        sesion
    });
}

async function procesarExploracion(m, conn, { url, files, folders, sesion }) {
    if (folders.length > 0 && files.length === 0) {
        await enviarListaCarpetas(m, conn, { url, folders, sesion });
        return;
    }

    if (!files.length) {
        throw new Error('No se encontraron archivos descargables en la carpeta.');
    }

    if (files.length > 1) {
        await enviarListaArchivos(m, conn, { url, files, sesion });
        return;
    }

    await ejecutarDescargaArchivo(m, conn, { item: files[0], cookieHeader: sesion.cookieHeader });
}

async function ejecutarDescargaArchivo(m, conn, { item, cookieHeader }) {
    let result = null;
    try {
        const displayName = item.name.replace(/\.[a-z0-9]{2,5}$/i, '');
        await conn.reply(
            m.chat,
            `📦 Descargando: \`${displayName}\`${item.sizeText ? ` (*${item.sizeText}*)` : ''}`,
            m
        );

        result = await descargarItemSeleccionado(item, cookieHeader);

        await conn.sendMessage(m.chat, {
            document: { url: result.filePath },
            fileName: result.fileName,
            mimetype: result.mimetype
        }, { quoted: m });

        await m.react('✔️');
    } finally {
        if (result?.filePath) {
            fs.promises.unlink(result.filePath).catch(() => {});
        }
    }
}

let handler = async (m, { conn, text, usedPrefix, command }) => {
    const prefijo = usedPrefix || '.';
    const rawText = String(text || m.text || m.body || '').trim();
    const url = extraerLinkTerabox(rawText);
    const esNumeroCorto = /^\d{1,4}$/.test(rawText) && !url;

    if (esNumeroCorto) {
        const sesionSeleccion = buscarSesion(m);
        if (sesionSeleccion) {
            if (sesionSeleccion.usuario && m.sender && sesionSeleccion.usuario !== m.sender) {
                return m.reply('⚠️ Solo el usuario que inició esta búsqueda puede elegir una opción.');
            }

            const numero = parseInt(rawText, 10);
            await m.react('🕒');

            try {
                if (sesionSeleccion.tipo === 'carpetas') {
                    const carpetaElegida = sesionSeleccion.folders?.[numero - 1];
                    if (!carpetaElegida) {
                        await m.react('✖️');
                        return m.reply(`⚠️ Número fuera de rango. Elige entre *1* y *${sesionSeleccion.folders.length}*.`);
                    }

                    const sesionAjax = sesionSeleccion.sesion || await iniciarSesionAjax();
                    const sub = await explorarCarpeta(sesionSeleccion.url, carpetaElegida.dir, sesionAjax, 1);
                    await procesarExploracion(m, conn, {
                        url: sesionSeleccion.url,
                        files: sub.files,
                        folders: sub.folders,
                        sesion: sesionAjax
                    });
                    return;
                }

                if (sesionSeleccion.tipo === 'archivos') {
                    const archivoElegido = sesionSeleccion.files?.[numero - 1];
                    if (!archivoElegido) {
                        await m.react('✖️');
                        return m.reply(`⚠️ Número fuera de rango. Elige entre *1* y *${sesionSeleccion.files.length}*.`);
                    }

                    await ejecutarDescargaArchivo(m, conn, {
                        item: archivoElegido,
                        cookieHeader: sesionSeleccion.sesion?.cookieHeader || ''
                    });
                    return;
                }
            } catch (err) {
                await m.react('✖️');
                return m.reply(`⚠️ Error al descargar de TeraBox:\n\n${err.message}`);
            }
            return;
        }
        return;
    }

    const comandoReal = /^\d{1,4}$/.test(String(command || '')) ? 'tb' : (command || 'tb');
    if (!url) {
        return m.reply(
            `📦 *Pega un enlace de TeraBox (archivo o carpeta).*\n` +
            `• Uso: *${prefijo}${comandoReal} <enlace>*\n` +
            `• Para elegir de una lista: *responde al mensaje con el número*`
        );
    }

    if (!esLinkTerabox(url)) {
        return m.reply('⚠️ Ingresa un enlace válido de TeraBox (`terabox.com`, `terabox.app`, `1024tera.com`, etc.).');
    }

    await m.react('🕒');

    try {
        const sesionAjax = await iniciarSesionAjax();
        const raiz = await consultarRaizOEnlace(url, sesionAjax);
        await procesarExploracion(m, conn, {
            url,
            files: raiz.files,
            folders: raiz.folders,
            sesion: sesionAjax
        });
    } catch (err) {
        await m.react('✖️');
        return m.reply(`⚠️ Error al descargar de TeraBox:\n\n${err.message}`);
    }
};

handler.command = ['terabox', 'tb'];
handler.customPrefix = /^\d{1,4}$/;
handler.tags = ['downloader'];
handler.help = ['terabox <enlace>'];
handler.exp = 0;

export default handler;
