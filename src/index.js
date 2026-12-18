import 'dotenv/config';
import { makeWASocket, useMultiFileAuthState, fetchLatestBaileysVersion, Browsers } from '@whiskeysockets/baileys';
import pino from 'pino';
import qrcode from 'qrcode-terminal';

import db from './config/database.js';
import { buildSalesPrompt, buildReceptionistPrompt } from './config/prompts.example.js';
import { gerarRespostaIA } from './services/gemini.js';
import { resolverLidParaJid, salvarMapeamentoLid } from './services/lidResolver.js';
import { runtimeState, gerarSlug, enviarRespostaFracionada } from './services/messaging.js';
import { dispararIscas } from './workflows/outreach.js';
import { dispararRemarketing } from './workflows/remarketing.js';

process.env.TZ = process.env.TZ || 'America/Sao_Paulo';

const DEMO_BASE_URL = (process.env.DEMO_BASE_URL || 'https://demo.seusite-exemplo.com').replace(/\/$/, '');
const HUMAN_AGENT_NAME = process.env.HUMAN_AGENT_NAME || 'Atendente';

const filaMensagens = {};
const timerMensagens = {};
const processandoChat = {};

function buscarLeadPorJid(jidParaBusca) {
    if (!db || !jidParaBusca || jidParaBusca.endsWith('@lid')) return null;

    const numeroBruto = jidParaBusca.split('@')[0].split(':')[0].replace(/\D/g, '');
    const ultimos8 = numeroBruto.slice(-8);
    if (ultimos8.length !== 8) return null;

    const parte1 = ultimos8.slice(0, 4);
    const parte2 = ultimos8.slice(4, 8);
    return db.prepare(`SELECT * FROM leads WHERE whatsapp LIKE ?`).get(`%${parte1}%${parte2}%`);
}

function ehAutoResposta(remetente, jidParaBusca) {
    const tempoAtual = Date.now();
    const ultimoEnvioContato = Math.max(
        runtimeState.historicoEnvios[remetente] || 0,
        runtimeState.historicoEnvios[jidParaBusca] || 0
    );

    if (
        runtimeState.disparandoAgoraPara &&
        (runtimeState.disparandoAgoraPara === remetente || runtimeState.disparandoAgoraPara === jidParaBusca)
    ) {
        return true;
    }

    if (ultimoEnvioContato > 0 && tempoAtual - ultimoEnvioContato < 4000) {
        return true;
    }

    if (jidParaBusca.endsWith('@lid') && tempoAtual - runtimeState.ultimoDisparoGlobal < 15000) {
        return true;
    }

    return false;
}

async function iniciarBot() {
    const { state, saveCreds } = await useMultiFileAuthState('auth_info_baileys');
    const { version } = await fetchLatestBaileysVersion();

    const sock = makeWASocket({
        version,
        auth: state,
        browser: Browsers.ubuntu('Chrome'),
        logger: pino({ level: 'silent' })
    });

    runtimeState.sock = sock;

    sock.ev.on('creds.update', saveCreds);

    const sincronizarContatos = (contatos) => {
        for (const c of contatos) {
            if (c.id && c.lid) salvarMapeamentoLid(c.lid, c.id);
        }
    };

    sock.ev.on('contacts.upsert', sincronizarContatos);
    sock.ev.on('contacts.update', sincronizarContatos);

    sock.ev.on('connection.update', ({ connection, lastDisconnect, qr }) => {
        if (qr) qrcode.generate(qr, { small: true });

        if (connection === 'close') {
            runtimeState.botPronto = false;
            const erroCode = lastDisconnect?.error?.output?.statusCode;

            if (erroCode !== 401) {
                console.log(`⚠️ Conexão encerrada (código ${erroCode}). Reconectando em 5 segundos...`);
                setTimeout(iniciarBot, 5000);
            } else {
                console.log('❌ Sessão desconectada (401). Remova a pasta auth_info_baileys e escaneie novo QR Code.');
            }
        }

        if (connection === 'open') {
            runtimeState.botPronto = true;
            console.log('✅ Bot conectado e pronto para operação!');
        }
    });

    sock.ev.on('messages.upsert', async (m) => {
        const msg = m.messages[0];
        if (!msg.message) return;

        let remetente = msg.key.remoteJid;
        if (!remetente) return;

        if (msg.key.fromMe) {
            runtimeState.historicoEnvios[remetente] = Date.now();
            runtimeState.ultimoDisparoGlobal = Date.now();
        }

        const texto = msg.message.conversation || msg.message.extendedTextMessage?.text;
        if (!texto) return;

        if (!msg.key.fromMe) {
            await sock.readMessages([msg.key]).catch(() => {});
        }

        // Comandos administrativos enviados pela própria conta
        if (msg.key.fromMe) {
            const comando = texto.trim();

            if (comando === '!iniciarvendas') {
                if (runtimeState.loopDisparoAtivo) {
                    await sock.sendMessage(remetente, { text: '⚠️ Já existe um loop de disparos em andamento.' });
                    return;
                }
                await sock.sendMessage(remetente, { text: '⏳ Abordagem inicial iniciada.' });
                dispararIscas();
                return;
            }

            if (comando === '!remarketing') {
                if (runtimeState.loopDisparoAtivo) {
                    await sock.sendMessage(remetente, { text: '⚠️ Já existe um loop de disparos em andamento.' });
                    return;
                }
                await sock.sendMessage(remetente, { text: '🔄 Esteira de remarketing iniciada.' });
                dispararRemarketing();
                return;
            }

            if (comando.toLowerCase().startsWith('!deletar ')) {
                const termo = comando.slice(9).trim();
                if (db && termo) {
                    const info = db.prepare(`DELETE FROM leads WHERE nome LIKE ?`).run(`%${termo}%`);
                    await sock.sendMessage(remetente, { text: `🗑️ ${info.changes} registro(s) com "${termo}" removidos.` });
                }
                return;
            }
        }

        // Ignora mensagens de grupo
        if (remetente.endsWith('@g.us')) return;

        // Tradução de @lid para JID real
        const jidParaBusca = resolverLidParaJid(msg, remetente);

        // Comando de handover manual (!a)
        if (msg.key.fromMe && texto.trim() === '!a') {
            runtimeState.chatsPausados.add(remetente);
            runtimeState.chatsPausados.add(jidParaBusca);
            const leadAtual = buscarLeadPorJid(jidParaBusca);
            if (leadAtual && db) {
                db.prepare(`UPDATE leads SET status = 'Atendimento Manual' WHERE id = ?`).run(leadAtual.id);
            }
            console.log(`⏸️ Atendimento manual assumido para ${jidParaBusca}.`);
            return;
        }

        if (msg.key.fromMe) return;
        if (runtimeState.chatsPausados.has(remetente) || runtimeState.chatsPausados.has(jidParaBusca)) return;

        // Filtro anti-robô (ignora respostas automáticas instantâneas)
        if (ehAutoResposta(remetente, jidParaBusca)) {
            console.log(`🛑 Auto-resposta detectada de ${remetente}. Aguardando interação humana.`);
            return;
        }

        // Fila de consolidação (debounce de 9s + trava anti-atropelamento)
        if (!filaMensagens[remetente]) filaMensagens[remetente] = [];
        filaMensagens[remetente].push(texto);

        if (processandoChat[remetente]) {
            console.log(`⏳ Mensagem enfileirada enquanto a resposta anterior é enviada.`);
            return;
        }

        if (timerMensagens[remetente]) clearTimeout(timerMensagens[remetente]);

        const processarFila = async () => {
            delete timerMensagens[remetente];
            if (!filaMensagens[remetente] || filaMensagens[remetente].length === 0) return;

            processandoChat[remetente] = true;
            const textoConsolidado = filaMensagens[remetente].join('\n');
            filaMensagens[remetente] = [];

            const sockAtivo = runtimeState.sock || sock;
            const lead = buscarLeadPorJid(jidParaBusca);
            let linkDoSite = '';
            let instrucaoIA = '';

            if (lead) {
                console.log(`🎯 Modo Vendedor: ${lead.nome}`);
                linkDoSite = `${DEMO_BASE_URL}/${gerarSlug(lead.nome)}`;
                instrucaoIA = buildSalesPrompt({
                    leadName: lead.nome,
                    rating: lead.nota,
                    demoUrl: linkDoSite
                });

                if (lead.status === 'Isca Enviada' && db) {
                    db.prepare(`UPDATE leads SET status = 'Respondeu Isca' WHERE id = ?`).run(lead.id);
                }
            } else {
                console.log(`👋 Modo Recepcionista: atendimento geral.`);
                instrucaoIA = buildReceptionistPrompt();
            }

            try {
                await sockAtivo.sendPresenceUpdate('composing', remetente).catch(() => {});

                let respostaIA = await gerarRespostaIA({
                    remetente,
                    textoConsolidado,
                    instrucaoIA
                });

                // Substituição literal segura (sem regex)
                if (linkDoSite) {
                    respostaIA = respostaIA
                        .replaceAll('[LINK DO SITE]', linkDoSite)
                        .replaceAll('[link do site]', linkDoSite);
                }

                await enviarRespostaFracionada(sockAtivo, remetente, jidParaBusca, respostaIA);

                // Atualização automática do funil no SQLite
                if (lead && db) {
                    if (linkDoSite && respostaIA.includes(linkDoSite)) {
                        db.prepare(`UPDATE leads SET status = 'Link Enviado' WHERE id = ?`).run(lead.id);
                        filaMensagens[remetente] = [];
                    } else if (respostaIA.includes('179') && respostaIA.toLowerCase().includes('oficializarmos')) {
                        db.prepare(`UPDATE leads SET status = 'Preco Enviado' WHERE id = ?`).run(lead.id);
                    }
                }

                // Handover automático quando a IA aciona o especialista humano
                if (respostaIA.includes(HUMAN_AGENT_NAME)) {
                    console.log(`🚨 Handover acionado para ${remetente}. IA silenciada.`);
                    runtimeState.chatsPausados.add(remetente);
                    runtimeState.chatsPausados.add(jidParaBusca);
                    filaMensagens[remetente] = [];
                }
            } catch (erro) {
                console.error(`❌ Erro ao processar resposta da IA: ${erro.message}`);
                await sockAtivo.sendPresenceUpdate('paused', remetente).catch(() => {});
            } finally {
                processandoChat[remetente] = false;

                if (
                    filaMensagens[remetente] &&
                    filaMensagens[remetente].length > 0 &&
                    !runtimeState.chatsPausados.has(remetente)
                ) {
                    timerMensagens[remetente] = setTimeout(processarFila, 3000);
                }
            }
        };

        timerMensagens[remetente] = setTimeout(processarFila, 9000);
    });
}

iniciarBot();

