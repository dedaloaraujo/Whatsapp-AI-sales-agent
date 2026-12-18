import { GoogleGenerativeAI } from '@google/generative-ai';

const apiKey = process.env.GEMINI_API_KEY;
if (!apiKey) {
    console.warn('⚠️ GEMINI_API_KEY não configurada no arquivo .env.');
}

const genAI = new GoogleGenerativeAI(apiKey || '');

const MODEL_CASCADE = (process.env.GEMINI_MODELS || 'gemini-2.5-flash,gemini-2.5-flash-lite')
    .split(',')
    .map((m) => m.trim())
    .filter(Boolean);

const sessoesAtivas = {};
const historicoConversas = {};

function enviarComTimeout(chat, mensagem, ms = 60000) {
    return Promise.race([
        chat.sendMessage(mensagem),
        new Promise((_, reject) => setTimeout(() => reject(new Error(`Timeout de ${ms / 1000}s atingido`)), ms))
    ]);
}

export async function gerarRespostaIA({ remetente, textoConsolidado, instrucaoIA }) {
    if (!historicoConversas[remetente]) {
        historicoConversas[remetente] = [];
    }

    let resultado = null;
    let ultimoErro = null;

    // Tenta primeiro a sessão ativa em memória; em caso de falha, percorre a cascata preservando o histórico
    if (sessoesAtivas[remetente]) {
        try {
            resultado = await enviarComTimeout(sessoesAtivas[remetente], textoConsolidado, 60000);
        } catch (erro) {
            ultimoErro = erro;
            console.warn(`⚠️ Falha na sessão ativa (${erro.message}). Iniciando fallback em cascata...`);
            delete sessoesAtivas[remetente];
        }
    }

    if (!resultado) {
        for (const modelName of MODEL_CASCADE) {
            try {
                const modelo = genAI.getGenerativeModel({
                    model: modelName,
                    systemInstruction: instrucaoIA
                });

                const chat = modelo.startChat({ history: [...historicoConversas[remetente]] });
                resultado = await enviarComTimeout(chat, textoConsolidado, 60000);
                sessoesAtivas[remetente] = chat;
                break;
            } catch (erro) {
                ultimoErro = erro;
                console.warn(`⚠️ Modelo ${modelName} falhou (${erro.message}). Tentando próximo da cascata...`);
            }
        }
    }

    if (!resultado) {
        throw ultimoErro || new Error('Todos os modelos da cascata Gemini falharam.');
    }

    const respostaLimpa = resultado.response.text().replace(/\*/g, '');

    historicoConversas[remetente].push(
        { role: 'user', parts: [{ text: textoConsolidado }] },
        { role: 'model', parts: [{ text: respostaLimpa }] }
    );

    return respostaLimpa;
}
