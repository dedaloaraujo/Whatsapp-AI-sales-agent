# WhatsApp AI Sales Agent

Agente autônomo de atendimento, prospecção ativa e remarketing para WhatsApp construído em **Node.js**, integrando **Google Gemini AI**, **Baileys** e **SQLite**.

O projeto foi desenhado para operar um funil comercial ponta a ponta com comportamento humanizado, resiliência contra quedas de conexão, resolução de identidades mascaradas (`@lid`) e transição transparente para atendimento humano (*handover*).

> **Arquitetura desacoplada:** Este repositório consome o mesmo schema SQLite (`database/schema.sql`) alimentado pelo pipeline de coleta e enriquecimento de dados em Python (`b2b-lead-enrichment-pipeline`), permitindo evoluir e escalar a captação e o atendimento de forma independente.

---

## Principais funcionalidades e desafios de engenharia resolvidos

* **Atendimento com IA em modo duplo (Vendedor e Recepcionista):** Consulta o contato no SQLite em tempo real. Leads identificados na base recebem atendimento contextualizado com roteiro de vendas e link demonstrativo dinâmico; contatos externos são atendidos por uma recepcionista virtual.
* **Resiliência de LLM com fallback em cascata:** Percorre automaticamente uma lista configurável de modelos Gemini (`GEMINI_MODELS`) com timeout de 60 segundos, preservando integralmente o histórico da conversa em memória na troca de modelo.
* **Resolução de identidades `@lid` em 4 camadas (`lidResolver.js`):**
  1. Leitura direta dos metadados do protocolo do WhatsApp (`senderPn`, `remoteJidAlt`, `participantAlt`).
  2. Cache persistente na tabela `lid_map` do SQLite.
  3. Heurística biométrica por nome de perfil (`pushName` / `verifiedBizName`) com normalização de acentos e filtro de termos genéricos.
  4. Fallback temporal de 15 minutos para perfis sem nome comercial que respondem logo após um disparo.
* **Fila de consolidação (debounce) e trava anti-duplicidade:** Aguarda 9 segundos de silêncio para agrupar mensagens picadas do cliente em um único contexto antes de acionar a IA, evitando respostas duplicadas ou atropeladas.
* **Filtro anti-robô:** Identifica e ignora auto-respostas instantâneas de contas comerciais durante ou imediatamente após o disparo, mantendo a conversa aberta para quando um humano responder.
* **Cadência humanizada e controle de janela comercial:** Simula digitação com pulso periódico de 8 segundos (`composing`), fraciona as respostas da IA linha a linha e pausa automaticamente disparos fora do horário comercial (segunda a sexta das 8h às 18h, sábado das 8h às 14h e domingos fechado).
* **Esteira de remarketing em 3 etapas:** Cada execução avança os contatos elegíveis uma fase no funil (`Isca Enviada` -> `Link Enviado` -> `Preco Enviado` -> `Remarketing Concluido`).
* **Reconexão resiliente:** Busca dinamicamente a versão mais recente do protocolo WhatsApp Web (`fetchLatestBaileysVersion`) para evitar erros `405` e pausa loops de envio até o restabelecimento da sessão.

---

## Stack utilizada

| Camada | Tecnologia |
| :--- | :--- |
| Runtime | Node.js (ES Modules) |
| Protocolo WhatsApp | `@whiskeysockets/baileys` |
| Inteligência Artificial | `@google/generative-ai` (Gemini API) |
| Persistência | SQLite (`better-sqlite3`, `journal_mode = DELETE`) |
| Configuração e Logs | `dotenv`, `pino`, `qrcode-terminal` |

---

## Estrutura do projeto

```text
whatsapp-ai-sales-agent/
├── database/
│   ├── schema.sql               # Definição das tabelas leads e lid_map
│   └── seed.example.sql         # Dados fictícios para demonstração local
├── src/
│   ├── config/
│   │   ├── database.js          # Inicialização do SQLite e criação de tabelas
│   │   └── prompts.example.js   # Prompts genéricos (Vendedor e Recepcionista)
│   ├── services/
│   │   ├── gemini.js            # Integração Gemini com fallback em cascata
│   │   ├── lidResolver.js       # Resolução de @lid em 4 camadas
│   │   └── messaging.js         # Controle de horário, estado e digitação simulada
│   ├── workflows/
│   │   ├── outreach.js          # Loop de abordagem inicial
│   │   └── remarketing.js       # Esteira de remarketing em 3 etapas
│   └── index.js                 # Ponto de entrada, listeners e fila de mensagens
├── .env.example
├── .gitignore
├── package.json
└── README.md
```

---

## Ciclo de status no funil (SQLite)

| Status | Significado | Próxima transição automática |
| :--- | :--- | :--- |
| `Novo` | Lead pronto para abordagem inicial | `Isca Enviada` ou `Numero Invalido` |
| `Isca Enviada` | Abordagem inicial entregue | `Respondeu Isca` (ao responder) ou `Link Enviado` (Remarketing Etapa 1) |
| `Respondeu Isca` | Lead interagiu após a primeira abordagem | `Link Enviado` (via IA ou Remarketing Etapa 1) |
| `Link Enviado` | Link demonstrativo entregue ao contato | `Preco Enviado` (via IA ou Remarketing Etapa 2) |
| `Preco Enviado` | Proposta de valores apresentada | `Remarketing Concluido` (Remarketing Etapa 3) |
| `Remarketing Concluido` | Todas as etapas de repescagem concluídas | Encerrado para disparos; IA segue ativa se o lead responder |
| `Atendimento Manual` | Assumido por humano (`!a`) ou handover | IA silenciada e removido das filas automáticas |

---

## Como executar localmente

### Pré-requisitos
* Node.js 18 ou superior
* Uma chave de API do [Google AI Studio (Gemini)](https://aistudio.google.com/)
* SQLite3 instalado (opcional, para popular o banco com dados fictícios)

### Passo a passo

1. **Clone o repositório e instale as dependências:**
   ```bash
   git clone [https://github.com/SEU-USUARIO/whatsapp-ai-sales-agent.git](https://github.com/SEU-USUARIO/whatsapp-ai-sales-agent.git)
   cd whatsapp-ai-sales-agent
   npm install
   ```

2. **Configure as variáveis de ambiente:**
   ```bash
   cp .env.example .env
   ```
   Edite o arquivo `.env` e preencha sua `GEMINI_API_KEY` e os parâmetros da empresa de demonstração.

3. **Crie o banco de dados local com os registros fictícios (opcional):**
   ```bash
   sqlite3 database/leads.db < database/schema.sql
   sqlite3 database/leads.db < database/seed.example.sql
   ```

4. **Inicie o agente:**
   ```bash
   npm start
   ```
   Escaneie o QR Code exibido no terminal com o WhatsApp para autenticar a sessão local (salva em `auth_info_baileys/`, ignorada pelo Git).

---

## Variáveis de ambiente

| Variável | Descrição | Exemplo |
| :--- | :--- | :--- |
| `GEMINI_API_KEY` | Chave de autenticação da API Gemini | `sua_chave_gemini_aqui` |
| `GEMINI_MODELS` | Ordem dos modelos na cascata de fallback | `gemini-2.5-flash,gemini-2.5-flash-lite` |
| `TZ` | Fuso horário para validação de horário comercial | `America/Sao_Paulo` |
| `DB_PATH` | Caminho do arquivo SQLite | `./database/leads.db` |
| `COMPANY_NAME` | Nome da empresa usado nos prompts | `Agencia Exemplo Digital` |
| `PORTFOLIO_URL` | URL institucional informada pela recepcionista | `https://seusite-exemplo.com` |
| `DEMO_BASE_URL` | URL base para geração do slug demonstrativo | `https://demo.seusite-exemplo.com` |
| `HUMAN_AGENT_NAME` | Nome gatilho que aciona o handover humano | `Atendente` |
| `WEEKDAY_START_HOUR` / `WEEKDAY_END_HOUR` | Janela de disparos de segunda a sexta | `8` / `18` |
| `SATURDAY_START_HOUR` / `SATURDAY_END_HOUR` | Janela de disparos aos sábados | `8` / `14` |
| `DISPATCH_INTERVAL_MS` | Intervalo entre envios em milissegundos | `900000` (15 min) |

---

## Comandos administrativos (via WhatsApp)

Enviados pela própria conta conectada ao bot:

* `!iniciarvendas` — Inicia o loop de abordagem para leads com status `Novo`.
* `!remarketing` — Executa uma rodada da esteira de remarketing em 3 etapas.
* `!a` — Enviado dentro da conversa de um cliente para silenciar a IA e marcar o lead como `Atendimento Manual`.
* `!deletar <termo>` — Remove do banco registros cujo nome contenha o termo informado.

---

## Boas práticas de segurança e aviso de uso

* Nunca versione os arquivos `.env`, `*.db` ou a pasta `auth_info_baileys/`.
* Este projeto foi disponibilizado para fins educacionais e de demonstração de arquitetura de agentes com IA. Utilize automações de mensagens sempre em conformidade com os termos de serviço da plataforma e com a legislação aplicável (LGPD).
