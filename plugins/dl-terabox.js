import axios from 'axios';
import fs from 'fs';
import path from 'path';
import { pipeline } from 'stream/promises';
import { lookup, extension } from 'mime-types';

const UA = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Mobile Safari/537.36';
const MAX_SIZE_BYTES = 1024 * 1024 * 1024; // 1 GB por archivo
const BASE_URL = 'https://teraboxdownloaders.com';
const AJAX_URL = `${BASE_URL}/wp-admin/admin-ajax.php`;

const POR_PAGINA = 40;
const SESION_TTL_MS = 15 * 60 * 1000;
const MAX_SESIONES = 100;
const MARCA = 'Responde a este mensaje con el número que quieras.';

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

const SESIONES = (globalThis.__teraboxSesiones = globalThis.__teraboxSesiones || new Map());
const descargasActivas = new Set();

function asegurarTmpDir() {
    fs.mkdirSync(tmpDir, { recursive: true });
}

asegurarTmpDir();

function esLinkTerabox(url) {
    return /^https?:\/\/(?:[\w-]+\.)?(?:terabox\.com|terabox\.app|1024tera\.com|1024terabox\.com|teraboxapp\.com|nephobox\.com|mirrobox\.com)\//i.test(String(url || '').trim());
}

function limpiarNombre(nombre) {
    return String(nombre || 'terabox_archivo')
        .split('/').pop()
        .replace(/[\\/:*?"<>|]/g, '')
        .replace(/\s+/g, ' ')
        .trim() || 'terabox_archivo';
}

function extensionDe(nombre) {
    const ext = path.extname(String(nombre || '')).toLowerCase();
    return /^\.[a-z0-9]{1,6}$/.test(ext) ? ext : '';
}

function extensionDeUrl(url) {
    try {
        return extensionDe(new URL(url).pathname || '');
    } catch {
        return '';
    }
}

function extensionPorMime(contentType) {
    const ext = extension(String(contentType || ''));
    return ext && ext !== 'bin' ? `.${ext}` : '';
}

function tipoMime(nombre, contentType) {
    const limpio = String(contentType || '').split(';')[0].trim().toLowerCase();
    return MIMETYPES[extensionDe(nombre)]
        || lookup(nombre)
        || (limpio && limpio !== 'application/octet-stream' ? limpio : '')
        || 'application/octet-stream';
}

function formatoTamano(sizeBytes, sizeText) {
    const b = Number(sizeBytes) || 0;
    if (b > 0) {
        if (b >= 1073741824) return `${(b / 1073741824).toFixed(2)} GB`;
        if (b >= 1048576) return `${(b / 1048576).toFixed(1)} MB`;
        return `${Math.max(1, Math.round(b / 1024))} KB`;
    }
    return /[a-z]/i.test(String(sizeText || '')) ? String(sizeText) : '';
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
            if (!extensionDe(fileName)) {
                fileName += extensionDeUrl(urlEncontrada);
            }
            outFiles.push({
                url: urlEncontrada,
                name: fileName,
                sizeText: obj.file_size || obj.size ? String(obj.file_size || obj.size) : '',
                sizeBytes: Number(obj.file_size_bytes || obj.size_bytes || obj.size || 0) || 0
            });
        }
        } else if (esObjetoCarpeta(obj)) {
        const dirRuta = String(obj.dir || obj.path || obj.full_path || obj.name || '').trim();
        const nombreCarpeta = limpiarNombre(posibleNombre || dirRuta || 'Carpeta');
        if (!/^terabox\s*download$/i.test(nombreCarpeta) && (dirRuta || nombreCarpeta)) {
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

async function consultarPaginasExtra(teraboxUrl, dirInicial, sesion, acumuladoFiles, acumuladoFolders) {
    let page = 2;
    const dirsAProbar = dirInicial ? [dirInicial] : ['', '/'];

    while (page <= 10) {
        let encontroNuevos = false;

        for (const dirCandidato of dirsAProbar) {
            try {
                const browseParams = new URLSearchParams({
                    action: 'terabox_browse',
                    nonce: sesion.nonce,
                    url: teraboxUrl,
                    dir: dirCandidato,
                    page: String(page)
                });

                const { data } = await axios.post(AJAX_URL, browseParams.toString(), {
                    headers: sesion.headersAjax,
                    timeout: 30000
                });

                if (!data || data.success === false) continue;

                const extra = recolectarElementosEnObjeto(data);
                const antes = acumuladoFiles.length + acumuladoFolders.length;

                for (const f of extra.files) {
                    if (!acumuladoFiles.some(x => x.url === f.url || x.name === f.name)) {
                        acumuladoFiles.push(f);
                    }
                }
                for (const d of extra.folders) {
                    if (!acumuladoFolders.some(x => x.name === d.name && x.dir === d.dir)) {
                        acumuladoFolders.push(d);
                    }
                }

                if (acumuladoFiles.length + acumuladoFolders.length > antes) {
                    encontroNuevos = true;
                    break;
                }
            } catch {
                // ignorar fallo en página extra y seguir con lo que ya se obtuvo
            }
        }

        if (!encontroNuevos) break;
        page++;
    }

    return { files: acumuladoFiles, folders: acumuladoFolders };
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

    const res = recolectarElementosEnObjeto(data);
    if (res.files.length >= 20 || data?.data?.has_more || data?.has_more) {
        return consultarPaginasExtra(teraboxUrl, '', sesion, res.files, res.folders);
    }
    return res;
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

    const res = recolectarElementosEnObjeto(data);
    if (page === 1 && (res.files.length >= 20 || data?.data?.has_more || data?.has_more)) {
        return consultarPaginasExtra(teraboxUrl, dir, sesion, res.files, res.folders);
    }
    return res;
            }

async function descargarArchivoATmp(downloadUrl, outFile, cookieHeader, bytesEsperados) {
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
        res.data.destroy();
        throw new Error('El enlace devolvió HTML en lugar de un archivo (posible bloqueo o enlace expirado).');
    }

    if (Number(res.headers['content-length']) >= MAX_SIZE_BYTES) {
        res.data.destroy();
        throw new Error('MAX_SIZE');
    }

    let recibido = 0;
    res.data.on('data', chunk => {
        recibido += chunk.length;
        if (recibido >= MAX_SIZE_BYTES) res.data.destroy(new Error('MAX_SIZE'));
    });

    await pipeline(res.data, fs.createWriteStream(outFile));

    const tamano = fs.existsSync(outFile) ? fs.statSync(outFile).size : 0;
    if (tamano < 1) {
        throw new Error('El archivo descargado está vacío.');
    }
    if (bytesEsperados > 0 && tamano < bytesEsperados * 0.9) {
        throw new Error('La descarga quedó incompleta (posible bloqueo o enlace expirado).');
    }

    return { contentType: contentType.split(';')[0].trim() };
}

async function descargarItem(item) {
    if (item.sizeBytes > 0 && item.sizeBytes >= MAX_SIZE_BYTES) {
        throw new Error(`El archivo supera el límite de 1024 MB${item.tamano ? ` (${item.tamano})` : ''}.`);
    }

    asegurarTmpDir();
    const outFile = path.join(tmpDir, `tbdl_${Date.now()}_${Math.random().toString(36).slice(2, 8)}${extensionDe(item.name) || '.bin'}`);

    try {
        const info = await descargarArchivoATmp(item.url, outFile, item.cookieHeader, item.sizeBytes);

        let fileName = item.name;
        if (!extensionDe(fileName)) {
            fileName += extensionPorMime(info.contentType);
        }

        return {
            filePath: outFile,
            fileName,
            mimetype: tipoMime(fileName, info.contentType)
        };
    } catch (err) {
        fs.promises.unlink(outFile).catch(() => {});
        if (err.message === 'MAX_SIZE') {
            throw new Error('El archivo supera el límite de 1024 MB.');
        }
        throw err;
    }
}

function compararNombresNatural(a, b) {
    return String(a || '').localeCompare(String(b || ''), undefined, {
        numeric: true,
        sensitivity: 'base'
    });
    }

function construirItems(files, folders) {
    const carpetasOrdenadas = [...folders].sort((a, b) => compararNombresNatural(a.name, b.name));
    const archivosOrdenados = [...files].sort((a, b) => compararNombresNatural(a.name, b.name));

    return [
        ...carpetasOrdenadas.map(f => ({ tipo: 'carpeta', name: f.name, dir: f.dir })),
        ...archivosOrdenados.map(f => ({ tipo: 'archivo', ...f, tamano: formatoTamano(f.sizeBytes, f.sizeText) }))
    ];
}

function limpiarSesiones() {
    const ahora = Date.now();
    for (const [id, s] of SESIONES) {
        if (s.expira < ahora) SESIONES.delete(id);
    }
    while (SESIONES.size > MAX_SESIONES) {
        SESIONES.delete(SESIONES.keys().next().value);
    }
}

function guardarSesion(mensaje, estado) {
    const id = mensaje?.key?.id;
    if (!id) return;
    limpiarSesiones();
    SESIONES.set(id, { ...estado, expira: Date.now() + SESION_TTL_MS });
}

function buscarSesion(m) {
    const q = m.quoted;
    if (!q) return null;
    limpiarSesiones();

    const citadoId = q.id || q.key?.id || m.message?.extendedTextMessage?.contextInfo?.stanzaId;
    const directa = citadoId ? SESIONES.get(citadoId) : null;
    if (directa) return directa;

    const texto = [q.text, q.caption, q.msg?.caption].find(t => typeof t === 'string' && t) || '';
    if (!texto.includes(MARCA)) return null;

    return [...SESIONES.values()].reverse()
        .find(s => s.chat === m.chat && s.usuario === m.sender) || null;
}

function textoLista(est) {
    const total = est.items.length;
    const paginas = Math.max(1, Math.ceil(total / POR_PAGINA));
    const inicio = est.pagina * POR_PAGINA;
    const carpetas = est.items.filter(i => i.tipo === 'carpeta').length;

    let txt = `📦 *TERABOX*\n`;
    if (est.ruta.length) txt += `📂 ${est.ruta.join(' › ')}\n`;
    txt += `${carpetas} carpeta(s) · ${total - carpetas} archivo(s)\n\n`;

    est.items.slice(inicio, inicio + POR_PAGINA).forEach((it, i) => {
        const n = inicio + i + 1;
        txt += it.tipo === 'carpeta'
            ? `*${n}.* 📁 ${it.name}\n`
            : `*${n}.* 📄 ${it.name}${it.tamano ? ` _(${it.tamano})_` : ''}\n`;
    });

    if (paginas > 1) txt += `\n_Página ${est.pagina + 1} de ${paginas}_ (responde *+* o *-* para cambiar de página)\n`;
    txt += `\n> _${MARCA}_`;
    if (est.pila.length) txt += `\n> _Responde *0* para volver al nivel anterior._`;
    return txt;
}

async function mostrarLista(m, conn, estado) {
    const enviado = await conn.sendMessage(m.chat, { text: textoLista(estado) }, { quoted: m });
    guardarSesion(enviado, estado);
}

async function explorarConReintento(est, dir) {
    try {
        return await explorarCarpeta(est.url, dir, est.sesion, 1);
    } catch {
        est.sesion = await iniciarSesionAjax();
        return await explorarCarpeta(est.url, dir, est.sesion, 1);
    }
}

async function descargarYEnviar(m, conn, est, item) {
    const clave = `${m.chat}:${item.url}`;
    if (descargasActivas.has(clave)) return;
    descargasActivas.add(clave);

    let resultado = null;

    try {
        await m.react('🕒');
        await conn.reply(m.chat, `📦 Descargando: \`${item.name}\`${item.tamano ? ` (*${item.tamano}*)` : ''}`, m);

        try {
            resultado = await descargarItem({ ...item, cookieHeader: est.sesion.cookieHeader });
        } catch (primero) {
            if (/límite/.test(primero.message)) throw primero;

            const nueva = await iniciarSesionAjax();
            const listado = est.dir
                ? await explorarCarpeta(est.url, est.dir, nueva, 1)
                : await consultarRaizOEnlace(est.url, nueva);
            const fresco = listado.files.find(f => f.name === item.name);
            if (!fresco) throw primero;

            est.sesion = nueva;
            resultado = await descargarItem({ ...fresco, tamano: item.tamano, cookieHeader: nueva.cookieHeader });
        }

        await conn.sendMessage(m.chat, {
            document: { url: resultado.filePath },
            fileName: resultado.fileName,
            mimetype: resultado.mimetype
        }, { quoted: m });

        await m.react('✔️');
    } catch (err) {
        await m.react('✖️');
        return m.reply(`⚠️ Error al descargar de TeraBox:\n\n${err.message}`);
    } finally {
        descargasActivas.delete(clave);
        if (resultado?.filePath) {
            fs.promises.unlink(resultado.filePath).catch(() => {});
        }
    }
}

async function responderLista(m, conn) {
    const entrada = (m.originalText || '').trim();
    if (!/^(\d{1,4}|[+-])$/.test(entrada)) return;

    const est = buscarSesion(m);
    if (!est || est.usuario !== m.sender) return;

    if (entrada === '+' || entrada === '-') {
        const paginas = Math.ceil(est.items.length / POR_PAGINA);
        const nueva = est.pagina + (entrada === '+' ? 1 : -1);
        if (nueva < 0 || nueva >= paginas) {
            return m.reply(entrada === '+' ? 'ꕥ Ya estás en la última página.' : 'ꕥ Ya estás en la primera página.');
        }
        return mostrarLista(m, conn, { ...est, pagina: nueva });
    }

    if (entrada === '0') {
        if (!est.pila.length) {
            return m.reply('ꕥ Ya estás en el inicio, no hay un nivel anterior.');
        }
        const anterior = est.pila[est.pila.length - 1];
        return mostrarLista(m, conn, { ...est, ...anterior, pila: est.pila.slice(0, -1) });
    }

    const item = est.items[Number(entrada) - 1];
    if (!item) {
        return m.reply(`⚠️ Elige un número entre *1* y *${est.items.length}*.`);
    }

    if (item.tipo === 'carpeta') {
        await m.react('🕒');
        try {
            const sub = await explorarConReintento(est, item.dir);
            const items = construirItems(sub.files, sub.folders);

            if (!items.length) {
                await m.react('✖️');
                return m.reply('📭 Esa carpeta está vacía.');
            }

            await mostrarLista(m, conn, {
                ...est,
                dir: item.dir,
                items,
                pagina: 0,
                ruta: [...est.ruta, item.name],
                pila: [...est.pila, { items: est.items, dir: est.dir, ruta: est.ruta, pagina: est.pagina }]
            });
            await m.react('✔️');
        } catch (err) {
            await m.react('✖️');
            return m.reply(`⚠️ No se pudo abrir la carpeta:\n\n${err.message}`);
        }
        return;
    }

    return descargarYEnviar(m, conn, est, item);
}

let handler = async (m, { conn, text, usedPrefix, command }) => {
    const cmd = String(command || '').toLowerCase();

    if (cmd !== 'terabox' && cmd !== 'tb') {
        return responderLista(m, conn);
    }

    const prefijo = usedPrefix || '.';
    const rawInput = (text || m.quoted?.text || '').trim();

    if (!rawInput) {
        return m.reply(
            `📦 *Pega un enlace de TeraBox (archivo o carpeta).*\n` +
            `• Ejemplo: *${prefijo}${command} <enlace>*\n` +
            `• Si es una carpeta, te muestro la lista y respondes con el número.`
        );
    }

    const url = rawInput.split(/\s+/).find(esLinkTerabox);
    if (!url) {
        return m.reply('⚠️ Ingresa un enlace válido de TeraBox (`terabox.com`, `terabox.app`, `1024tera.com`, etc.).');
    }

    await m.react('🕒');

    try {
        const sesion = await iniciarSesionAjax();
        const { files, folders } = await consultarRaizOEnlace(url, sesion);

        if (!files.length && !folders.length) {
            throw new Error('No se encontraron archivos ni carpetas en ese enlace.');
        }

        const items = construirItems(files, folders);

        if (items.length === 1 && items[0].tipo === 'archivo') {
            return await descargarYEnviar(m, conn, { url, dir: '', sesion }, items[0]);
        }

        await mostrarLista(m, conn, {
            chat: m.chat,
            usuario: m.sender,
            url,
            dir: '',
            sesion,
            items,
            pagina: 0,
            ruta: [],
            pila: []
        });
        await m.react('📂');
    } catch (err) {
        await m.react('✖️');
        return m.reply(`⚠️ Error al consultar TeraBox:\n\n${err.message}`);
    }
};

handler.command = ['terabox', 'tb'];
handler.customPrefix = /^(\d{1,4}|[+-])$/;
handler.tags = ['downloader'];
handler.help = ['terabox'];
handler.exp = 0;

export default handler;
