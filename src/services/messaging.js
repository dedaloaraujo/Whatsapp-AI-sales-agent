const WEEKDAY_START = Number(process.env.WEEKDAY_START_HOUR ?? 8);
const WEEKDAY_END = Number(process.env.WEEKDAY_END_HOUR ?? 18);
const SATURDAY_START = Number(process.env.SATURDAY_START_HOUR ?? 8);
const SATURDAY_END = Number(process.env.SATURDAY_END_HOUR ?? 14);

export const runtimeState = {
    sock: null,
    botPronto: false,
    loopDisparoAtivo: false,
    ultimoJidContactado: null,
    tempoUltimoContato: 0,
    disparandoAgoraPara: null,
    ultimoDisparoGlobal: 0,
    historicoEnvios: {},
    chatsPausados: new Set()
};

export const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function getSaudacao() {
    const hora = new Date().getHours();
    if (hora < 12) return 'Bom dia';
    if (hora < 18) return 'Boa tarde';
    return 'Boa noite';
}

export function gerarSlug(nome) {
    return nome
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/\s+/g, '-')
        .replace(/[^\w-]+/g, '');
}

export async function aguardarConexao(contexto = 'disparos') {
    while (!runtimeState.botPronto || !runtimeState.sock) {
        console.log(`⏳ WhatsApp desconectado. Pausando ${contexto} e aguardando reconexão...`);
        await delay(5000);
    }
    return runtimeState.sock;
}

export async function aguardarHorarioComercial(contexto = 'Disparos') {
    const nomesDias = ['Domingo', 'Segunda-feira', 'Terça-feira', 'Quarta-feira', 'Quinta-feira', 'Sexta-feira', 'Sábado'];

    while (true) {
        const agora = new Date();
        const hora = agora.getHours();
        const dia = agora.getDay(); // 0 = Domingo ... 6 = Sábado

        const foraDoHorario =
            dia === 0 ||
            (dia === 6 && (hora < SATURDAY_START || hora >= SATURDAY_END)) ||
            (dia >= 1 && dia <= 5 && (hora < WEEKDAY_START || hora >= WEEKDAY_END));

        if (!foraDoHorario) break;

        console.log(`⏰ Fora do horário comercial em ${contexto} (${nomesDias[dia]}, ${hora}h). Pausando por 1 hora...`);
        await delay(3600000);
    }
}

export async function enviarComDigitacao(sock, jid, texto, tempoMs) {
    await sock.sendPresenceUpdate('available', jid).catch(() => {});
    await sock.sendPresenceUpdate('composing', jid).catch(() => {});

    // Renova o status "digitando..." a cada 8s para não expirar em pausas longas
    const pulso = setInterval(() => {
        sock.sendPresenceUpdate('composing', jid).catch(() => {});
    }, 8000);

    try {
        await delay(tempoMs);
    } finally {
        clearInterval(pulso);
    }

    await sock.sendPresenceUpdate('paused', jid).catch(() => {});
    await sock.sendMessage(jid, { text: texto });

    const agora = Date.now();
    runtimeState.ultimoDisparoGlobal = agora;
    runtimeState.tempoUltimoContato = agora;
    runtimeState.historicoEnvios[jid] = agora;
}

export async function enviarRespostaFracionada(sock, remetente, jidParaBusca, respostaIA) {
    const mensagensSeparadas = respostaIA.split('\n').filter((linha) => linha.trim() !== '');

    if (mensagensSeparadas.length === 0) {
        console.log('⚠️ A IA retornou uma resposta vazia.');
        return;
    }

    for (const pedaco of mensagensSeparadas) {
        const tempoDigitando = Math.max(2000, Math.floor((pedaco.length / 25) * 1050) + 1500);
        await enviarComDigitacao(sock, remetente, pedaco.trim(), tempoDigitando);
        runtimeState.historicoEnvios[jidParaBusca] = Date.now();
    }
}
