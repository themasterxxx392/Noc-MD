import fs from 'fs';
import path from 'path';
import '../config.js';

const UPLOAD_URL = 'https://evogb.win/api/upload';
const CHUNK_THRESHOLD_BYTES = 15 * 1024 * 1024;
const CHUNK_SIZE_BYTES = 10 * 1024 * 1024;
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
    formData.append('file', new Blob([chunkBuf], { type: mime || 'application/octet-stream' }), fileName);
    formData.append('chunkIndex', String(chunkIndex));
    formData.append('totalChunks', String(totalChunks));
    formData.append('uploadId', uploadId);
    formData.append('author', String(author).slice(0, 50));

    const res = await fetch(UPLOAD_URL, { method: 'POST', body: formData });
    const raw = await res.text();
    if (res.status === 413) throw new Error(`Fragmento ${chunkIndex + 1}/${totalChunks} rechazado (413).`);

    let data;
    try {
      data = JSON.parse(raw);
    } catch {
      throw new Error(`Respuesta no JSON en fragmento ${chunkIndex + 1}/${totalChunks} (${res.status}).`);
    }

    if (!res.ok || data?.success === false || data?.status === false) {
      throw new Error(data?.message || data?.error || `Error en fragmento ${chunkIndex + 1}/${totalChunks}`);
    }
    ultimaRespuesta = data;
  }

  return ultimaRespuesta;
}

async function subirDirecto(filePath, mime, fileName, author) {
  const bytes = await fs.promises.readFile(filePath);
  const formData = new FormData();
  formData.append('file', new Blob([bytes], { type: mime || 'application/octet-stream' }), fileName);
  formData.append('author', String(author).slice(0, 50));

  const res = await fetch(UPLOAD_URL, { method: 'POST', body: formData });
  const raw = await res.text();
  if (res.status === 413) throw new Error('Archivo rechazado por peso excesivo (413).');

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

async function subirAEvogb(mediaBuffer, mime, nombreOriginal, author) {
  const ext = detectarExtension(mime, nombreOriginal);
  const filePath = path.join(tmpDir, `nbimg_${Date.now()}_${Math.random().toString(36).slice(2, 7)}.${ext}`);

  try {
    await fs.promises.writeFile(filePath, mediaBuffer);
    const { size } = await fs.promises.stat(filePath);
    const fileName = nombreOriginal || `imagen_${Date.now()}.${ext}`;

    const data = size > CHUNK_THRESHOLD_BYTES
      ? await subirEnPartes(filePath, size, mime, fileName, author)
      : await subirDirecto(filePath, mime, fileName, author);

    if (!data?.url) throw new Error('No vino "url" en la respuesta de evogb.win');
    return data.url;
  } finally {
    fs.promises.unlink(filePath).catch(() => {});
  }
}

function resolverImagenObjetivo(m) {
  const candidates = [m.quoted, m].filter(Boolean);
  for (const target of candidates) {
    const msgObj = target.message?.imageMessage || target.msg || target;
    const mime = msgObj?.mimetype || (target.mtype === 'imageMessage' ? 'image/jpeg' : '');
    if (/image\/(png|jpe?g|webp)/i.test(mime)) {
      return { target, mime, fileName: msgObj?.fileName || '' };
    }
  }
  return null;
}

function extraerUrlYPrompt(rawText = '') {
  const match = rawText.match(/https?:\/\/\S+/i);
  if (!match) {
    return { urlInput: '', prompt: rawText.trim() };
  }
  const urlInput = match[0].replace(/[)>.,]+$/, '');
  const prompt = rawText.replace(match[0], ' ').replace(/\s+/g, ' ').trim();
  return { urlInput, prompt };
}

const handler = async (m, { conn, args, usedPrefix, command }) => {
  const rawInput = args.join(' ').trim();
  const { urlInput, prompt } = extraerUrlYPrompt(rawInput);

  if (!prompt) {
    await m.react?.('✖️');
    return m.reply(
      `Responde a una imagen o pasa un enlace:\n${usedPrefix}${command} <prompt>\n${usedPrefix}${command} <url_imagen> <prompt>`
    );
  }

  const base = global.info?.evogb?.replace(/\/+$/, '');
  const key = global.info?.evogbkey;
  if (!base || !key) {
    await m.react?.('✖️');
    return m.reply('Falta configurar global.info.evogb o global.info.evogbkey.');
  }

  const imgSource = resolverImagenObjetivo(m);
  let targetUrl = urlInput;

  if (!imgSource && !targetUrl) {
    await m.react?.('✖️');
    return m.reply(`Este comando es solo para editar: responde a una imagen o incluye una URL con *${usedPrefix}${command}*.`);
  }

  await m.react?.('🕒');

  try {
    if (imgSource) {
      const media = await imgSource.target.download?.();
      if (!media?.length) throw new Error('No se pudo descargar la imagen citada.');

      const author = global.author ?? global.info?.author ?? 'Platano67';
      targetUrl = await subirAEvogb(media, imgSource.mime, imgSource.fileName, author);
    }

    const query = new URLSearchParams({
      method: 'url',
      url: targetUrl,
      prompt,
    });

    const res = await fetch(`${base}/ai/nanobanana?${query}`, {
      method: 'GET',
      headers: {
        'x-api-key': key,
        'Accept': 'application/json',
        'User-Agent': 'Mozilla/5.0',
      },
      signal: AbortSignal.timeout(45000),
    });

    if (!res.ok) {
      throw new Error(`HTTP ${res.status}: ${res.statusText}`);
    }

    const data = await res.json();
    const resultUrl = data?.data?.url || data?.url || data?.result?.url;
    if (!resultUrl) {
      throw new Error('La API no devolvió URL de imagen.');
    }

    const imgRes = await fetch(resultUrl, { signal: AbortSignal.timeout(25000) });
    if (!imgRes.ok) {
      throw new Error(`Error al descargar resultado: HTTP ${imgRes.status}`);
    }
    const resultBuffer = Buffer.from(await imgRes.arrayBuffer());

    await conn.sendMessage(m.chat, { image: resultBuffer }, { quoted: m });
    await m.react?.('✔️');
  } catch (err) {
    console.error('Error en nbimg:', err);
    await m.react?.('✖️');
    await m.reply(`Error: ${err.message}`);
  }
};

handler.help = ['nbedit <prompt>'];
handler.tags = ['ai'];
handler.command = ['nbedit', 'nbimg', 'img2img'];

export default handler;
