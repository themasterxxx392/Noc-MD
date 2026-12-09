import fs from 'fs';
import path from 'path';
import '../config.js';

const UPLOAD_URL = 'https://evogb.win/api/upload';
const CHUNK_THRESHOLD_BYTES = 15 * 1024 * 1024; // A partir de 15 MB usa chunks
const CHUNK_SIZE_BYTES = 10 * 1024 * 1024; // 10 MB por fragmento
const tmpDir = path.join(process.cwd(), 'tmp');
fs.mkdirSync(tmpDir, { recursive: true });

function detectarExtension(mime = '', nombre = '') {
  const extArchivo = path.extname(nombre).replace('.', '').toLowerCase();
  if (extArchivo) return extArchivo;
  const m = mime.toLowerCase();
  if (m.includes('jpeg') || m.includes('jpg')) return 'jpg';
  if (m.includes('png')) return 'png';
  if (m.includes('webp')) return 'webp';
  if (m.includes('gif')) return 'gif';
  if (m.includes('mp4')) return 'mp4';
  if (m.includes('ogg') || m.includes('opus')) return 'ogg';
  if (m.includes('mpeg') || m.includes('mp3')) return 'mp3';
  if (m.includes('pdf')) return 'pdf';
  return 'bin';
}

function leerFragmento(filePath, start, length) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    const stream = fs.createReadStream(filePath, { start, end: start + length - 1 });
    stream.on('data', (d) => chunks.push(d));
    stream.on('error', reject);
    stream.on('end', () => resolve(Buffer.concat(chunks)));
  });
}

async function subirEnPartes(filePath, totalSize, mime, fileName, author) {
  const totalChunks = Math.ceil(totalSize / CHUNK_SIZE_BYTES);
  const uploadId = `up_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  let ultimaRespuesta = null;

  for (let chunkIndex = 0; chunkIndex < totalChunks; chunkIndex++) {
    const start = chunkIndex * CHUNK_SIZE_BYTES;
    const length = Math.min(CHUNK_SIZE_BYTES, totalSize - start);
    const chunkBuf = await leerFragmento(filePath, start, length);

    const formData = new FormData();
    formData.append(
      'file',
      new Blob([chunkBuf], { type: mime || 'application/octet-stream' }),
      fileName
    );
    formData.append('chunkIndex', String(chunkIndex));
    formData.append('totalChunks', String(totalChunks));
    formData.append('uploadId', uploadId);
    formData.append('author', String(author).slice(0, 50));

    const res = await fetch(UPLOAD_URL, {
      method: 'POST',
      body: formData
    });

    const raw = await res.text();
    if (res.status === 413) {
      throw new Error(`Fragmento ${chunkIndex + 1}/${totalChunks} rechazado (413 Payload Too Large).`);
    }

    let data;
    try {
      data = JSON.parse(raw);
    } catch {
      throw new Error(`Respuesta no JSON en fragmento ${chunkIndex + 1}/${totalChunks} (${res.status}): ${raw.slice(0, 120)}`);
    }

    if (!res.ok || data?.success === false || data?.status === false) {
      throw new Error(data?.message || data?.error || `Error en fragmento ${chunkIndex + 1}/${totalChunks} (HTTP ${res.status})`);
    }

    ultimaRespuesta = data;
  }

  return ultimaRespuesta;
}

async function subirDirecto(filePath, mime, fileName, author) {
  const bytes = await fs.promises.readFile(filePath);
  const formData = new FormData();
  formData.append(
    'file',
    new Blob([bytes], { type: mime || 'application/octet-stream' }),
    fileName
  );
  formData.append('author', String(author).slice(0, 50));

  const res = await fetch(UPLOAD_URL, {
    method: 'POST',
    body: formData
  });

  const raw = await res.text();
  if (res.status === 413) {
    throw new Error('El servidor rechazó el archivo por peso excesivo (413 Payload Too Large).');
  }

  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new Error(`Respuesta no JSON (${res.status}): ${raw.slice(0, 120)}`);
  }

  if (!res.ok || data?.success === false || data?.status === false) {
    throw new Error(data?.message || data?.error || `Error HTTP ${res.status}`);
  }

  return data;
}

let handler = async (m, { conn, usedPrefix, command }) => {
  const q = m.quoted ? m.quoted : m;
  const mime = (q.msg || q).mimetype || q.mediaType || '';

  if (!mime && typeof q.download !== 'function') {
    return conn.reply(
      m.chat,
      `❖ Responde a una imagen, video, audio, sticker o documento con *${usedPrefix + command}*.`,
      m
    );
  }

  const nombreOriginal = (q.msg || q).fileName || '';
  const ext = detectarExtension(mime, nombreOriginal);
  const filePath = path.join(tmpDir, `evogb_${Date.now()}_${Math.random().toString(36).slice(2, 7)}.${ext}`);

  try {
    await m.react('🕒');

    const media = await q.download?.();
    if (!media?.length) {
      await m.react('✖️');
      return conn.reply(m.chat, '❏ No pude descargar el archivo.', m);
    }

    await fs.promises.writeFile(filePath, media);
    const { size } = await fs.promises.stat(filePath);
    const fileName = nombreOriginal || `archivo_${Date.now()}.${ext}`;
    const author = global.author ?? global.info?.author ?? 'Platano67';

    const data = size > CHUNK_THRESHOLD_BYTES
      ? await subirEnPartes(filePath, size, mime, fileName, author)
      : await subirDirecto(filePath, mime, fileName, author);

    const link = data?.url;
    if (!link) {
      throw new Error(`No vino "url" en la respuesta: ${JSON.stringify(data).slice(0, 140)}`);
    }

    const pesoTexto = data?.size || `${(size / (1024 * 1024)).toFixed(2)} MB`;
    const duplicadoTexto = data?.is_duplicate ? '\n• *Duplicado:* Sí (enlace existente)' : '';

    await m.react('✔️');
    return conn.reply(
      m.chat,
      `❖ *Subido a evogb.win*\n\n• *Archivo:* ${data?.name || fileName}\n• *Peso:* ${pesoTexto}\n• *Enlace:* ${link}${duplicadoTexto}`,
      m
    );
  } catch (err) {
    console.error('Error en uploader evogb.win:', err);
    await m.react('✖️');
    return conn.reply(
      m.chat,
      `⚠︎ Error al subir el archivo.\n> Usa *${usedPrefix}report* para informarlo.\n\n${err.message}`,
      m
    );
  } finally {
    fs.promises.unlink(filePath).catch(() => {});
  }
};

handler.help = ['upload', 'tourl', 'subir'];
handler.tags = ['tools'];
handler.command = ['upload', 'tourl', 'subir'];

export default handler;
