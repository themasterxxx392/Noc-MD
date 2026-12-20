import axios from 'axios';

let handler = async (m, { conn, args, usedPrefix, command }) => {
    // Verificar que el usuario envíe texto para el prompt
    let text = args.join(' ').trim();
    
    // Obtener imagen citada o del mensaje actual
    let q = m.quoted ? m.quoted : m;
    let mime = (q.msg || q).mimetype || '';
    let hasMedia = /image\/(png|jpe?g|webp)/.test(mime);

    if (!text) {
        await m.react?.('✖️');
        return m.reply(`Usa el comando así:\n${usedPrefix}${command} <tu prompt>\n\nEjemplo:\n${usedPrefix}${command} Convierte el gatito en un estilo 3D tierno tipo animación Pixar\n*(Opcional: Responde a una imagen para editarla)*`);
    }

    await m.react?.('🕒');

    try {
        const base = global.info?.evogb;
        const key = global.info?.evogbkey;

        if (!base || !key) {
            await m.react?.('✖️');
            return m.reply('Falta configurar global.info.evogb o global.info.evogbkey.');
        }

        let params = {
            key,
            prompt: text
        };

        // Si hay una imagen (Img2Img), descargarla y subirla/enviarla por URL o Base64 según requiera tu API
        if (hasMedia) {
            let media = await q.download?.();
            if (media) {
                // Si la API acepta method=url con imagen alojada, puedes usar un host temporal o enviarla base64.
                // Para endpoint tipo Img2Img con URL (si ya tienes un uploader en tu bot, ej: uploadImage):
                try {
                    let uploadImage = global.uploadImage || (async (buf) => {
                        // fallback básico si tienes uploader, o puedes pasar base64 / FormData
                        return ''; 
                    });
                    let imgUrl = await uploadImage(media);
                    if (imgUrl) {
                        params.method = 'url';
                        params.url = imgUrl;
                    }
                } catch {
                    // Si falla subida, continúa solo con prompt o intenta método directo
                }
            }
        }

        const { data } = await axios.get(`${base}/ai/nanobanana`, {
            params,
            headers: { 'User-Agent': 'Mozilla/5.0' },
            timeout: 35000 // Mayor timeout porque la IA de generación puede tardar más
        });

        if (!data || !data.status) {
            await m.react?.('✖️');
            return m.reply('Hubo un error con la API al procesar la imagen.');
        }

        const resultUrl = data.data?.url || data.url || data.result?.url;

        if (!resultUrl) {
            await m.react?.('✖️');
            return m.reply('No se recibió la URL de la imagen generada.');
        }

        await conn.sendMessage(m.chat, {
            image: { url: resultUrl }
        }, { quoted: m });

        await m.react?.('✔️');

    } catch (error) {
        console.error('Error en nanobanana:', error.message);
        await m.react?.('✖️');
        await m.reply(`Error al generar la imagen: ${error.message}`);
    }
};

handler.help = ['nanobanana'];
handler.tags = ['tools'];
handler.command = ['nb', 'nanobanana'];

export default handler;
